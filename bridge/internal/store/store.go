// Package store persists items (SQLite, pure Go) and screenshot blobs on disk.
package store

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/elsoran/fastmark/bridge/internal/item"
	_ "modernc.org/sqlite"
)

var (
	ErrNotFound   = errors.New("store: not found")
	ErrTransition = errors.New("store: status change not allowed")
	ErrBadBlob    = errors.New("store: bad blob")
)

// MaxBlob caps one screenshot. Screenshots are PNG, long edge ≤ 1600px.
const MaxBlob = 16 << 20

var pngMagic = []byte("\x89PNG\r\n\x1a\n")

type Store struct {
	mu   sync.Mutex
	db   *sql.DB
	dir  string
	blob string
}

// Open opens (creating if needed) the data directory.
func Open(dir string) (*Store, error) {
	blobs := filepath.Join(dir, "blobs")
	if err := os.MkdirAll(blobs, 0o700); err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", "file:"+filepath.Join(dir, "fastmark.db")+"?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(`
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  site TEXT NOT NULL,
  status TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS items_site ON items(site);
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);`); err != nil {
		db.Close()
		return nil, err
	}
	return &Store{db: db, dir: dir, blob: blobs}, nil
}

func (s *Store) Close() error { return s.db.Close() }

func (s *Store) Dir() string { return s.dir }

func (s *Store) get(id string) (*item.Item, error) {
	var data string
	err := s.db.QueryRow(`SELECT data FROM items WHERE id = ?`, id).Scan(&data)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	var it item.Item
	if err := json.Unmarshal([]byte(data), &it); err != nil {
		return nil, err
	}
	return &it, nil
}

func (s *Store) put(it *item.Item) error {
	b, err := json.Marshal(it)
	if err != nil {
		return err
	}
	_, err = s.db.Exec(`INSERT INTO items(id, site, status, updated_at, data) VALUES(?,?,?,?,?)
ON CONFLICT(id) DO UPDATE SET site=excluded.site, status=excluded.status, updated_at=excluded.updated_at, data=excluded.data`,
		it.ID, it.Site, string(it.Status), it.UpdatedAt, string(b))
	return err
}

// Get returns one item.
func (s *Store) Get(id string) (*item.Item, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.get(id)
}

// Update loads an item, applies fn, stamps UpdatedAt and saves it atomically.
func (s *Store) Update(id string, fn func(*item.Item) error) (*item.Item, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	it, err := s.get(id)
	if err != nil {
		return nil, err
	}
	if err := fn(it); err != nil {
		return nil, err
	}
	it.UpdatedAt = item.Now()
	return it, s.put(it)
}

// reviewerStatus lists status changes the extension may make: from → allowed targets.
var reviewerStatus = map[item.Status][]item.Status{
	item.Draft:      {item.Draft, item.Sent},
	item.Sent:       {item.Sent, item.Draft},
	item.Claimed:    {item.Claimed},
	item.NeedsInput: {item.NeedsInput},
	item.Resolved:   {item.Resolved, item.Accepted, item.Reopened},
	item.Reopened:   {item.Reopened},
	item.Accepted:   {item.Accepted, item.Reopened},
}

// Upsert stores an item from the extension. The bridge owns thread and
// resolution; the reviewer may only make the status changes in reviewerStatus.
func (s *Store) Upsert(in *item.Item) (*item.Item, error) {
	if err := in.Validate(); err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	cur, err := s.get(in.ID)
	now := item.Now()
	switch {
	case errors.Is(err, ErrNotFound):
		if in.Status != item.Draft && in.Status != item.Sent {
			return nil, ErrTransition
		}
		in.Thread = nil
		in.Resolution = nil
		if in.CreatedAt == "" {
			in.CreatedAt = now
		}
	case err != nil:
		return nil, err
	default:
		if !allowed(reviewerStatus[cur.Status], in.Status) {
			return nil, fmt.Errorf("%w: %s → %s", ErrTransition, cur.Status, in.Status)
		}
		in.Thread = cur.Thread
		in.Resolution = cur.Resolution
		in.CreatedAt = cur.CreatedAt
	}
	if in.Thread == nil {
		in.Thread = []item.Message{}
	}
	if in.Screenshots == nil {
		in.Screenshots = []item.Screenshot{}
	}
	if in.Errors == nil {
		in.Errors = []item.Error{}
	}
	if in.Targets == nil {
		in.Targets = []item.ElementContext{}
	}
	in.UpdatedAt = now
	return in, s.put(in)
}

func allowed(list []item.Status, s item.Status) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

// Filter selects items for List.
type Filter struct {
	Site     string        // empty: all sites
	Statuses []item.Status // empty: all
}

// List returns matching items, oldest first.
func (s *Store) List(f Filter) ([]*item.Item, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	q := `SELECT data FROM items WHERE 1=1`
	var args []any
	if f.Site != "" {
		q += ` AND site = ?`
		args = append(args, f.Site)
	}
	if len(f.Statuses) > 0 {
		q += ` AND status IN (?` + string(bytes.Repeat([]byte(",?"), len(f.Statuses)-1)) + `)`
		for _, st := range f.Statuses {
			args = append(args, string(st))
		}
	}
	q += ` ORDER BY id`
	rows, err := s.db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*item.Item
	for rows.Next() {
		var data string
		if err := rows.Scan(&data); err != nil {
			return nil, err
		}
		var it item.Item
		if err := json.Unmarshal([]byte(data), &it); err != nil {
			return nil, err
		}
		out = append(out, &it)
	}
	return out, rows.Err()
}

// OpenStatuses are the statuses agents work on.
var OpenStatuses = []item.Status{item.Sent, item.Claimed, item.NeedsInput, item.Reopened}

// PutBlob stores a PNG screenshot under a validated name.
func (s *Store) PutBlob(name string, data []byte) error {
	if !item.ValidBlob(name) || len(data) > MaxBlob || !bytes.HasPrefix(data, pngMagic) {
		return ErrBadBlob
	}
	tmp := filepath.Join(s.blob, name+".tmp")
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, filepath.Join(s.blob, name))
}

// BlobPath returns the path of a stored blob, or ErrNotFound.
func (s *Store) BlobPath(name string) (string, error) {
	if !item.ValidBlob(name) {
		return "", ErrNotFound
	}
	p := filepath.Join(s.blob, name)
	if _, err := os.Stat(p); err != nil {
		return "", ErrNotFound
	}
	return p, nil
}

// Purge deletes resolved/accepted items older than retention, and their blobs.
func (s *Store) Purge(retention time.Duration) (int, error) {
	cutoff := time.Now().Add(-retention).UTC().Format("2006-01-02T15:04:05.000Z")
	s.mu.Lock()
	defer s.mu.Unlock()
	rows, err := s.db.Query(`SELECT id, data FROM items WHERE status IN ('resolved','accepted') AND updated_at < ?`, cutoff)
	if err != nil {
		return 0, err
	}
	var ids []string
	var blobs []string
	for rows.Next() {
		var id, data string
		if err := rows.Scan(&id, &data); err != nil {
			rows.Close()
			return 0, err
		}
		var it item.Item
		_ = json.Unmarshal([]byte(data), &it)
		for _, sc := range it.Screenshots {
			blobs = append(blobs, sc.Blob)
		}
		ids = append(ids, id)
	}
	rows.Close()
	for _, id := range ids {
		if _, err := s.db.Exec(`DELETE FROM items WHERE id = ?`, id); err != nil {
			return 0, err
		}
	}
	for _, b := range blobs {
		if item.ValidBlob(b) {
			_ = os.Remove(filepath.Join(s.blob, b))
		}
	}
	return len(ids), nil
}

// GetKV / SetKV hold small persistent values (settings).
func (s *Store) GetKV(k string) (string, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var v string
	if err := s.db.QueryRow(`SELECT v FROM kv WHERE k = ?`, k).Scan(&v); err != nil {
		return "", false
	}
	return v, true
}

func (s *Store) SetKV(k, v string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(`INSERT INTO kv(k, v) VALUES(?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`, k, v)
	return err
}
