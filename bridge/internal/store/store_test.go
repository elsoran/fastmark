package store

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/elsoran/fastmark/bridge/internal/item"
)

const id1 = "01JF8Q7Z3K4M5N6P7Q8R9S0T1V"

func open(t *testing.T) *Store {
	t.Helper()
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	return s
}

func TestUpsertKeepsBridgeOwnedFields(t *testing.T) {
	s := open(t)
	if _, err := s.Upsert(&item.Item{ID: id1, Kind: "comment", Status: item.Sent, Comment: "x", Site: "http://a"}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Update(id1, func(it *item.Item) error {
		it.Status = item.Claimed
		it.Thread = append(it.Thread, item.Message{Author: "agent", Body: "q"})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	// The extension cannot wipe the thread or move a claimed item back to draft.
	_, err := s.Upsert(&item.Item{ID: id1, Kind: "comment", Status: item.Draft, Comment: "x", Site: "http://a"})
	if !errors.Is(err, ErrTransition) {
		t.Fatalf("want ErrTransition, got %v", err)
	}
	got, err := s.Upsert(&item.Item{ID: id1, Kind: "comment", Status: item.Claimed, Site: "http://a", Comment: "edited"})
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Thread) != 1 || got.Comment != "edited" {
		t.Fatalf("got %+v", got)
	}
}

func TestNewItemMustBeDraftOrSent(t *testing.T) {
	s := open(t)
	_, err := s.Upsert(&item.Item{ID: id1, Kind: "comment", Status: item.Resolved, Comment: "x"})
	if !errors.Is(err, ErrTransition) {
		t.Fatalf("want ErrTransition, got %v", err)
	}
}

func TestListFilter(t *testing.T) {
	s := open(t)
	s.Upsert(&item.Item{ID: id1, Kind: "comment", Status: item.Sent, Comment: "x", Site: "http://a"})
	s.Upsert(&item.Item{ID: "01JF8Q7Z3K4M5N6P7Q8R9S0T1W", Kind: "pick", Status: item.Draft, Comment: "x", Site: "http://a"})
	s.Upsert(&item.Item{ID: "01JF8Q7Z3K4M5N6P7Q8R9S0T1X", Kind: "pick", Status: item.Sent, Comment: "x", Site: "http://b"})
	open, _ := s.List(Filter{Statuses: OpenStatuses})
	if len(open) != 2 {
		t.Fatalf("open = %d", len(open))
	}
	a, _ := s.List(Filter{Site: "http://a"})
	if len(a) != 2 {
		t.Fatalf("site a = %d", len(a))
	}
}

func TestBlobs(t *testing.T) {
	s := open(t)
	name := id1 + "-crop.png"
	if err := s.PutBlob(name, []byte("not a png")); !errors.Is(err, ErrBadBlob) {
		t.Fatalf("want ErrBadBlob for non-PNG, got %v", err)
	}
	if err := s.PutBlob("../evil.png", append(pngMagic, 1)); !errors.Is(err, ErrBadBlob) {
		t.Fatalf("want ErrBadBlob for path, got %v", err)
	}
	if err := s.PutBlob(name, append(pngMagic, 1, 2, 3)); err != nil {
		t.Fatal(err)
	}
	if _, err := s.BlobPath(name); err != nil {
		t.Fatal(err)
	}
	if _, err := s.BlobPath("../fastmark.db"); !errors.Is(err, ErrNotFound) {
		t.Fatal("want not found for traversal")
	}
}

func TestPurge(t *testing.T) {
	s := open(t)
	name := id1 + "-crop.png"
	s.PutBlob(name, append(pngMagic, 1))
	s.Upsert(&item.Item{ID: id1, Kind: "comment", Status: item.Sent, Comment: "x", Screenshots: []item.Screenshot{{Role: "crop", Blob: name}}})
	s.Update(id1, func(it *item.Item) error { it.Status = item.Resolved; return nil })
	// Backdate.
	s.db.Exec(`UPDATE items SET updated_at = '2000-01-01T00:00:00.000Z'`)
	n, err := s.Purge(30 * 24 * time.Hour)
	if err != nil || n != 1 {
		t.Fatalf("purged %d, %v", n, err)
	}
	if _, err := os.Stat(filepath.Join(s.Dir(), "blobs", name)); !os.IsNotExist(err) {
		t.Fatal("blob not removed")
	}
}
