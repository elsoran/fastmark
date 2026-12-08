package tunnel

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"testing"
	"time"
)

// The test binary doubles as a fake cloudflared when FAKE_CLOUDFLARED is set.
func TestMain(m *testing.M) {
	switch os.Getenv("FAKE_CLOUDFLARED") {
	case "":
		os.Exit(m.Run())
	case "ok":
		fmt.Fprintln(os.Stderr, "INF |  https://quiet-river-1234.trycloudflare.com  |")
		time.Sleep(time.Hour)
	case "drop":
		n := os.Getenv("FAKE_N")
		fmt.Fprintf(os.Stderr, "INF |  https://drop-%s.trycloudflare.com  |\n", n)
		time.Sleep(200 * time.Millisecond)
		os.Exit(1)
	case "silent":
		time.Sleep(time.Hour)
	}
}

func fake(t *testing.T, mode string) string {
	t.Setenv("FAKE_CLOUDFLARED", mode)
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	return exe
}

type recorder struct {
	mu     sync.Mutex
	states []State
	ch     chan State
}

func (r *recorder) on(s State) {
	r.mu.Lock()
	r.states = append(r.states, s)
	r.mu.Unlock()
	select {
	case r.ch <- s:
	default:
	}
}

func TestReportsURLAndStops(t *testing.T) {
	rec := &recorder{ch: make(chan State, 16)}
	m := &Manager{Binary: fake(t, "ok"), Target: "http://127.0.0.1:1", OnChange: rec.on}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { m.Run(ctx); close(done) }()
	s := waitFor(t, rec.ch, func(s State) bool { return s.Up })
	if s.URL != "https://quiet-river-1234.trycloudflare.com" {
		t.Fatalf("url %q", s.URL)
	}
	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("Run did not stop")
	}
	if st := m.State(); st.Up || st.URL != "" {
		t.Fatalf("state after stop %+v", st)
	}
}

func TestRestartsAfterDrop(t *testing.T) {
	rec := &recorder{ch: make(chan State, 16)}
	m := &Manager{Binary: fake(t, "drop"), Target: "http://127.0.0.1:1", OnChange: rec.on, MinBackoff: 10 * time.Millisecond}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go m.Run(ctx)
	waitFor(t, rec.ch, func(s State) bool { return s.Up })
	waitFor(t, rec.ch, func(s State) bool { return !s.Up && strings.Contains(s.Err, "exited") })
	waitFor(t, rec.ch, func(s State) bool { return s.Up })
}

func TestNoURLTimesOut(t *testing.T) {
	rec := &recorder{ch: make(chan State, 16)}
	m := &Manager{Binary: fake(t, "silent"), Target: "http://127.0.0.1:1", OnChange: rec.on, StartTimeout: 300 * time.Millisecond}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go m.Run(ctx)
	s := waitFor(t, rec.ch, func(s State) bool { return s.Err != "" })
	if !strings.Contains(s.Err, "no URL") {
		t.Fatalf("err %q", s.Err)
	}
}

func TestProbeGatesUp(t *testing.T) {
	rec := &recorder{ch: make(chan State, 16)}
	var calls int
	var mu sync.Mutex
	m := &Manager{Binary: fake(t, "ok"), Target: "http://127.0.0.1:1", OnChange: rec.on,
		Probe: func(ctx context.Context, url string) error {
			mu.Lock()
			defer mu.Unlock()
			calls++
			if calls < 2 {
				return errors.New("dns not ready")
			}
			return nil
		}}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go m.Run(ctx)
	waitFor(t, rec.ch, func(s State) bool { return s.Up })
	mu.Lock()
	defer mu.Unlock()
	if calls != 2 {
		t.Fatalf("probe calls %d", calls)
	}
}

func TestGivesUpAfterRepeatedFailures(t *testing.T) {
	rec := &recorder{ch: make(chan State, 64)}
	m := &Manager{Binary: "/nonexistent/cloudflared", Target: "http://127.0.0.1:1", OnChange: rec.on,
		MinBackoff: 10 * time.Millisecond, MaxBackoff: 40 * time.Millisecond, MaxFailures: 4}
	done := make(chan struct{})
	go func() { m.Run(context.Background()); close(done) }()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("Run kept retrying")
	}
	if st := m.State(); st.Up || !strings.Contains(st.Err, "gave up after 4 tries") {
		t.Fatalf("state %+v", st)
	}
}

func TestMissingBinary(t *testing.T) {
	rec := &recorder{ch: make(chan State, 16)}
	m := &Manager{Binary: "/nonexistent/cloudflared", Target: "http://127.0.0.1:1", OnChange: rec.on}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go m.Run(ctx)
	s := waitFor(t, rec.ch, func(s State) bool { return s.Err != "" })
	if !strings.Contains(s.Err, "start cloudflared") {
		t.Fatalf("err %q", s.Err)
	}
}

func waitFor(t *testing.T, ch <-chan State, ok func(State) bool) State {
	t.Helper()
	deadline := time.After(10 * time.Second)
	for {
		select {
		case s := <-ch:
			if ok(s) {
				return s
			}
		case <-deadline:
			t.Fatal("timed out waiting for state")
		}
	}
}
