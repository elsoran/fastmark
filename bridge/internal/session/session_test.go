package session

import (
	"errors"
	"testing"
	"time"

	"github.com/elsoran/fastmark/bridge/internal/item"
	"github.com/elsoran/fastmark/bridge/internal/store"
)

const id1 = "01JF8Q7Z3K4M5N6P7Q8R9S0T1V"

func newSession(t *testing.T) *Session {
	t.Helper()
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	return New(st, NewSecret())
}

func TestSecretIs32Bytes(t *testing.T) {
	s := NewSecret()
	if len(s) != 43 || s == NewSecret() {
		t.Fatalf("secret %q", s)
	}
}

func TestWaitReturnsSentItemsAndReplies(t *testing.T) {
	s := newSession(t)
	s.MarkIndexRead()
	got := make(chan []Event, 1)
	go func() { got <- s.Wait(5*time.Second, nil) }()
	time.Sleep(50 * time.Millisecond)
	if _, err := s.Upsert(&item.Item{ID: id1, Kind: "comment", Status: item.Draft, Comment: "x"}); err != nil {
		t.Fatal(err)
	}
	select {
	case <-got:
		t.Fatal("draft must not wake wait")
	case <-time.After(100 * time.Millisecond):
	}
	s.Send([]string{id1})
	ev := <-got
	if len(ev) != 1 || ev[0].Kind != "item" || ev[0].Item != id1 {
		t.Fatalf("events %+v", ev)
	}
	// Ask, then the reviewer's reply wakes wait and returns the item to claimed.
	if _, err := s.Ask(id1, "Which color?", []string{"red", "blue"}, ""); err != nil {
		t.Fatal(err)
	}
	it, _ := s.Store.Get(id1)
	if it.Status != item.NeedsInput {
		t.Fatalf("status %s", it.Status)
	}
	s.Reply(id1, "blue")
	ev = s.Wait(time.Second, nil)
	if len(ev) != 1 || ev[0].Kind != "reply" || ev[0].Body != "blue" {
		t.Fatalf("events %+v", ev)
	}
	it, _ = s.Store.Get(id1)
	if it.Status != item.Claimed || len(it.Thread) != 2 {
		t.Fatalf("item %+v", it)
	}
	if ev := s.Wait(50*time.Millisecond, nil); ev != nil {
		t.Fatalf("cursor not advanced: %+v", ev)
	}
}

func TestIndexReadAdvancesCursor(t *testing.T) {
	s := newSession(t)
	var connected int
	s.AgentConnected = func() { connected++ }
	s.Upsert(&item.Item{ID: id1, Kind: "comment", Status: item.Sent, Comment: "x"})
	s.MarkIndexRead()
	s.MarkIndexRead()
	if connected != 1 {
		t.Fatalf("connected callback %d times", connected)
	}
	if ev := s.Wait(50*time.Millisecond, nil); ev != nil {
		t.Fatalf("index already listed it: %+v", ev)
	}
}

func TestAgentRules(t *testing.T) {
	s := newSession(t)
	s.Upsert(&item.Item{ID: id1, Kind: "comment", Status: item.Draft, Comment: "x"})
	if _, err := s.Claim(id1); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("agents must not see drafts: %v", err)
	}
	s.Send([]string{id1})
	if _, err := s.Resolve(id1, "", nil, ""); !errors.Is(err, ErrInvalid) {
		t.Fatalf("empty summary: %v", err)
	}
	if _, err := s.Ask(id1, "q", []string{"1", "2", "3", "4", "5"}, ""); !errors.Is(err, ErrInvalid) {
		t.Fatalf("too many choices: %v", err)
	}
	set := s.Settings()
	set.AllowQuestions = false
	s.SetSettings(set)
	if _, err := s.Ask(id1, "q", nil, ""); !errors.Is(err, ErrNoQuestions) {
		t.Fatalf("questions off: %v", err)
	}
	if _, err := s.Resolve(id1, "Done.", []string{"a.ts"}, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Claim(id1); !errors.Is(err, ErrClosed) {
		t.Fatalf("claim resolved: %v", err)
	}
}

func TestIdleTimer(t *testing.T) {
	s := newSession(t)
	s.SetSettings(Settings{IdleMinutes: 10})
	now := time.Now()
	if s.IdleExpired(now.Add(9 * time.Minute)) {
		t.Fatal("expired early")
	}
	if !s.IdleExpired(now.Add(11 * time.Minute)) {
		t.Fatal("not expired")
	}
	// A claimed item pauses the timer, capped at two hours.
	s.Activity()
	s.Upsert(&item.Item{ID: id1, Kind: "comment", Status: item.Sent, Comment: "x"})
	s.Claim(id1)
	now = time.Now()
	if s.IdleExpired(now.Add(time.Hour)) {
		t.Fatal("expired while claimed")
	}
	if !s.IdleExpired(now.Add(MaxPauseIdle + 11*time.Minute)) {
		t.Fatal("pause not capped")
	}
	// Once resolved, the countdown restarts.
	s.Activity()
	s.Resolve(id1, "Done.", nil, "")
	now = time.Now()
	s.IdleExpired(now.Add(time.Hour))
	if s.IdleExpired(now.Add(time.Hour + 5*time.Minute)) {
		t.Fatal("countdown did not restart")
	}
}

func TestClamp(t *testing.T) {
	if got := (Settings{IdleMinutes: 1}).Clamp().IdleMinutes; got != 2 {
		t.Fatal(got)
	}
	if got := (Settings{IdleMinutes: 500}).Clamp().IdleMinutes; got != 120 {
		t.Fatal(got)
	}
}
