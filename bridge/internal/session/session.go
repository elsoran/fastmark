// Package session holds one review session: its secret, settings, the agent
// event feed used by wait, and the idle timer.
package session

import (
	"crypto/rand"
	"encoding/base64"
	"errors"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/elsoran/fastmark/bridge/internal/item"
	"github.com/elsoran/fastmark/bridge/internal/store"
)

// Settings the extension syncs to the bridge (ARCHITECTURE.md: Settings).
type Settings struct {
	IdleMinutes    int  `json:"idleMinutes"`
	AllowQuestions bool `json:"allowQuestions"`
	LocalOnly      bool `json:"localOnly"`
	RetentionDays  int  `json:"retentionDays"`
}

func DefaultSettings() Settings {
	return Settings{IdleMinutes: 10, AllowQuestions: true, RetentionDays: 30}
}

// Clamp keeps settings in their allowed ranges.
func (s Settings) Clamp() Settings {
	if s.IdleMinutes < 2 {
		s.IdleMinutes = 2
	}
	if s.IdleMinutes > 120 {
		s.IdleMinutes = 120
	}
	if s.RetentionDays < 1 {
		s.RetentionDays = 30
	}
	return s
}

// Event is something new for a waiting agent.
type Event struct {
	Seq  int64
	Kind string // "item" or "reply"
	Item string
	Body string
}

var (
	ErrClosed      = errors.New("item is not open")
	ErrNoQuestions = errors.New("the reviewer turned questions off")
	ErrInvalid     = errors.New("invalid request")
)

// MaxPauseIdle caps how long claimed/needs_input items pause the idle timer.
const MaxPauseIdle = 2 * time.Hour

type Session struct {
	Store  *store.Store
	Secret string

	// Notify is called after any item change that the extension should see.
	Notify func(*item.Item)
	// AgentConnected is called the first time the link's index is read.
	AgentConnected func()

	mu           sync.Mutex
	settings     Settings
	events       []Event
	seq          int64
	cursor       int64 // events already shown to the agent
	wake         chan struct{}
	connected    bool
	lastActivity time.Time
	wasBusy      bool
}

// NewSecret returns 32 random bytes, base64url without padding.
func NewSecret() string {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return base64.RawURLEncoding.EncodeToString(b)
}

func New(st *store.Store, secret string) *Session {
	return &Session{Store: st, Secret: secret, settings: DefaultSettings(), wake: make(chan struct{}), lastActivity: time.Now()}
}

func (s *Session) Settings() Settings {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.settings
}

func (s *Session) SetSettings(v Settings) {
	s.mu.Lock()
	s.settings = v.Clamp()
	s.mu.Unlock()
}

// Activity records reviewer activity for the idle timer.
func (s *Session) Activity() {
	s.mu.Lock()
	s.lastActivity = time.Now()
	s.mu.Unlock()
}

// IdleExpired reports whether the session has been idle too long. While any
// item is claimed or needs input the timer pauses, for at most MaxPauseIdle:
// the limit becomes idle minutes + 2 hours since the last reviewer activity.
// When the items stop being busy, the idle countdown restarts from then.
func (s *Session) IdleExpired(now time.Time) bool {
	busy := false
	if items, err := s.Store.List(store.Filter{Statuses: []item.Status{item.Claimed, item.NeedsInput}}); err == nil && len(items) > 0 {
		busy = true
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	limit := time.Duration(s.settings.IdleMinutes) * time.Minute
	if busy {
		s.wasBusy = true
		return now.Sub(s.lastActivity) >= limit+MaxPauseIdle
	}
	if s.wasBusy {
		s.wasBusy = false
		if now.Sub(s.lastActivity) < limit+MaxPauseIdle {
			s.lastActivity = now
		}
	}
	return now.Sub(s.lastActivity) >= limit
}

func (s *Session) publish(kind, id, body string) {
	s.mu.Lock()
	s.seq++
	s.events = append(s.events, Event{Seq: s.seq, Kind: kind, Item: id, Body: body})
	close(s.wake)
	s.wake = make(chan struct{})
	s.mu.Unlock()
}

// MarkIndexRead records that the agent read the index, which lists every open
// item, so wait only reports what arrives afterwards.
func (s *Session) MarkIndexRead() {
	s.mu.Lock()
	s.cursor = s.seq
	first := !s.connected
	s.connected = true
	s.mu.Unlock()
	if first && s.AgentConnected != nil {
		s.AgentConnected()
	}
}

func (s *Session) Connected() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.connected
}

// Wait blocks until there are events past the agent's cursor or the timeout
// passes, then returns them and advances the cursor.
func (s *Session) Wait(timeout time.Duration, done <-chan struct{}) []Event {
	evs, _ := s.WaitSince(timeout, done, -1)
	return evs
}

// WaitSince is Wait from a cursor the agent kept (a previous result's), so
// updates missed between calls can be fetched again; since < 0 uses the
// session's own cursor. It returns the events and the cursor to pass next.
func (s *Session) WaitSince(timeout time.Duration, done <-chan struct{}, since int64) ([]Event, int64) {
	deadline := time.NewTimer(timeout)
	defer deadline.Stop()
	for {
		s.mu.Lock()
		from := since
		if from < 0 {
			from = s.cursor
		}
		var out []Event
		for _, e := range s.events {
			if e.Seq > from {
				out = append(out, e)
			}
		}
		wake := s.wake
		seq := s.seq
		if len(out) > 0 {
			if seq > s.cursor {
				s.cursor = seq
			}
			s.mu.Unlock()
			return out, seq
		}
		s.mu.Unlock()
		select {
		case <-wake:
		case <-deadline.C:
			return nil, seq
		case <-done:
			return nil, seq
		}
	}
}

// --- reviewer side (from the extension) ---

// Sent marks drafts as sent and tells waiting agents.
func (s *Session) Send(ids []string) ([]*item.Item, error) {
	var out []*item.Item
	for _, id := range ids {
		it, err := s.Store.Update(id, func(it *item.Item) error {
			if it.Status != item.Draft && it.Status != item.Sent {
				return ErrClosed
			}
			it.Status = item.Sent
			return nil
		})
		if errors.Is(err, ErrClosed) {
			continue
		}
		if err != nil {
			return out, err
		}
		out = append(out, it)
		s.publish("item", id, "")
	}
	return out, nil
}

// Upsert stores an item from the extension; a newly sent or reopened item is
// announced to waiting agents.
func (s *Session) Upsert(in *item.Item) (*item.Item, error) {
	prev, _ := s.Store.Get(in.ID)
	it, err := s.Store.Upsert(in)
	if err != nil {
		return nil, err
	}
	changed := prev == nil || prev.Status != it.Status
	if changed && (it.Status == item.Sent || it.Status == item.Reopened) {
		s.publish("item", it.ID, "")
	}
	return it, nil
}

// Reply appends the reviewer's answer or note to an item's thread.
func (s *Session) Reply(id, body string) (*item.Item, error) {
	body = clean(body, 4000)
	if body == "" {
		return nil, ErrInvalid
	}
	it, err := s.Store.Update(id, func(it *item.Item) error {
		it.Thread = append(it.Thread, item.Message{Author: "reviewer", Body: body, At: item.Now()})
		if it.Status == item.NeedsInput {
			it.Status = item.Claimed
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	s.publish("reply", id, body)
	return it, nil
}

// --- agent side ---

func (s *Session) agentUpdate(id string, fn func(*item.Item) error) (*item.Item, error) {
	it, err := s.Store.Update(id, func(it *item.Item) error {
		if !it.Status.Visible() {
			return store.ErrNotFound
		}
		return fn(it)
	})
	if err == nil && s.Notify != nil {
		s.Notify(it)
	}
	return it, err
}

func (s *Session) Claim(id string) (*item.Item, error) {
	return s.agentUpdate(id, func(it *item.Item) error {
		if !it.Status.Open() {
			return ErrClosed
		}
		if it.Status != item.NeedsInput {
			it.Status = item.Claimed
		}
		return nil
	})
}

func (s *Session) Ask(id, question string, choices []string, agent string) (*item.Item, error) {
	if !s.Settings().AllowQuestions {
		return nil, ErrNoQuestions
	}
	question = clean(question, 2000)
	if question == "" || len(choices) > 4 {
		return nil, ErrInvalid
	}
	var cs []string
	for _, c := range choices {
		if c = clean(c, 200); c != "" {
			cs = append(cs, c)
		}
	}
	return s.agentUpdate(id, func(it *item.Item) error {
		if !it.Status.Open() {
			return ErrClosed
		}
		it.Thread = append(it.Thread, item.Message{Author: "agent", Agent: clean(agent, 60), Body: question, Kind: "question", Choices: cs, At: item.Now()})
		it.Status = item.NeedsInput
		return nil
	})
}

func (s *Session) Resolve(id, summary string, files []string, commit string) (*item.Item, error) {
	summary = clean(summary, 1000)
	if summary == "" || len(files) > 50 {
		return nil, ErrInvalid
	}
	var fs []string
	for _, f := range files {
		if f = clean(f, 300); f != "" {
			fs = append(fs, f)
		}
	}
	return s.agentUpdate(id, func(it *item.Item) error {
		if !it.Status.Open() {
			return ErrClosed
		}
		it.Status = item.Resolved
		it.Resolution = &item.Resolution{Summary: summary, Files: fs, Commit: clean(commit, 64), At: item.Now()}
		return nil
	})
}

// clean trims, drops control characters except newlines, and caps length.
func clean(s string, max int) string {
	s = strings.TrimSpace(s)
	if !utf8.ValidString(s) {
		s = strings.ToValidUTF8(s, "")
	}
	s = strings.Map(func(r rune) rune {
		if r == '\n' || r == '\t' {
			return r
		}
		if r < 0x20 || r == 0x7f {
			return -1
		}
		return r
	}, s)
	if len(s) > max {
		cut := max
		for cut > 0 && !utf8.RuneStart(s[cut]) {
			cut--
		}
		s = s[:cut]
	}
	return s
}
