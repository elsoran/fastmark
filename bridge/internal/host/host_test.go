package host

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/elsoran/fastmark/bridge/internal/nm"
	"github.com/elsoran/fastmark/bridge/internal/tunnel"
	"github.com/elsoran/fastmark/bridge/internal/update"
)

const origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop/"
const id1 = "01JF8Q7Z3K4M5N6P7Q8R9S0T1V"

// The test binary doubles as a fake cloudflared that forwards to the target.
func TestMain(m *testing.M) {
	if os.Getenv("FAKE_CLOUDFLARED") == "" {
		os.Exit(m.Run())
	}
	var target string
	for i, a := range os.Args {
		if a == "--url" && i+1 < len(os.Args) {
			target = os.Args[i+1]
		}
	}
	// Print the target itself as the "public" URL: the stub pattern accepts loopback.
	fmt.Fprintf(os.Stderr, "INF |  %s  |\n", target)
	time.Sleep(time.Hour)
}

type harness struct {
	t      *testing.T
	toHost *io.PipeWriter
	r      *nm.Reader
	w      *nm.Writer
	done   chan string
	home   string
	msgs   chan nm.Envelope
}

func start(t *testing.T, settings map[string]any, tweak func(*Config)) *harness {
	t.Helper()
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	h := &harness{t: t, toHost: inW, r: nm.NewReader(outR), w: nm.NewWriter(inW), done: make(chan string, 1), home: t.TempDir(), msgs: make(chan nm.Envelope, 100)}
	cfg := Config{Home: h.home, AllowedOrigins: []string{origin}, Origin: origin, In: inR, Out: outW,
		Log: slog.New(slog.NewTextHandler(io.Discard, nil)), Version: "test", IdleTick: 20 * time.Millisecond}
	if tweak != nil {
		tweak(&cfg)
	}
	go func() {
		reason, err := Run(context.Background(), cfg)
		if err != nil {
			reason = "error: " + err.Error()
		}
		h.done <- reason
		outW.Close()
	}()
	go func() {
		for {
			e, err := h.r.Read()
			if err != nil {
				close(h.msgs)
				return
			}
			h.msgs <- e
		}
	}()
	h.w.Send("hello", "h1", map[string]any{"version": "test", "settings": settings})
	return h
}

func (h *harness) next(typ string, ok func(json.RawMessage) bool) json.RawMessage {
	h.t.Helper()
	deadline := time.After(10 * time.Second)
	for {
		select {
		case e, open := <-h.msgs:
			if !open {
				h.t.Fatalf("host closed while waiting for %s", typ)
			}
			if e.Type == typ && (ok == nil || ok(e.Payload)) {
				return e.Payload
			}
		case <-deadline:
			h.t.Fatalf("timed out waiting for %s", typ)
		}
	}
}

func stateWith(f func(State) bool) func(json.RawMessage) bool {
	return func(p json.RawMessage) bool {
		var s State
		json.Unmarshal(p, &s)
		return f(s)
	}
}

func (h *harness) state(f func(State) bool) State {
	var s State
	json.Unmarshal(h.next("session.state", stateWith(f)), &s)
	return s
}

func localOnly() map[string]any {
	return map[string]any{"idleMinutes": 10, "allowQuestions": true, "localOnly": true, "retentionDays": 30}
}

func TestRejectsWrongExtensionOrigin(t *testing.T) {
	_, err := Run(context.Background(), Config{Origin: "chrome-extension://pppppppppppppppppppppppppppppppp/", AllowedOrigins: []string{origin}})
	if !errors.Is(err, ErrOrigin) {
		t.Fatalf("want ErrOrigin, got %v", err)
	}
	_, err = Run(context.Background(), Config{Origin: "", AllowedOrigins: []string{origin}})
	if !errors.Is(err, ErrOrigin) {
		t.Fatalf("empty origin: %v", err)
	}
}

func TestLocalSessionLifecycle(t *testing.T) {
	h := start(t, localOnly(), nil)
	s := h.state(func(s State) bool { return s.Link != "" })
	if !s.LocalOnly || s.Tunnel != "off" || !strings.HasPrefix(s.Link, "http://127.0.0.1:") || !strings.Contains(s.Prompt, s.Link) {
		t.Fatalf("state %+v", s)
	}
	// Reviewer saves and sends an item.
	h.w.Send("item.upsert", "u1", map[string]any{"id": id1, "kind": "comment", "status": "draft", "comment": "Make it blue", "site": "http://localhost:3000", "url": "http://localhost:3000/a"})
	h.next("item.upsert", nil)
	h.w.Send("item.send", "s1", map[string]any{"ids": []string{id1}})
	h.next("item.send", nil)

	resp, err := http.Get(s.Link)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if !strings.Contains(string(body), id1+" · comment · /a · Make it blue") {
		t.Fatalf("index:\n%s", body)
	}
	h.state(func(s State) bool { return s.AgentConnected })

	resp, _ = http.Post(s.Link+"items/"+id1+"/claim", "application/json", nil)
	resp.Body.Close()
	h.next("item.update", func(p json.RawMessage) bool { return strings.Contains(string(p), `"status":"claimed"`) })

	// Quit through the control endpoint, as `fastmark quit` does.
	raw, err := os.ReadFile(RuntimePath(h.home))
	if err != nil {
		t.Fatal(err)
	}
	var rt Runtime
	json.Unmarshal(raw, &rt)
	req, _ := http.NewRequest("POST", fmt.Sprintf("http://127.0.0.1:%d/quit", rt.ControlPort), nil)
	if resp, _ := http.DefaultClient.Do(req); resp.StatusCode != 404 {
		t.Fatalf("quit without token: %d", resp.StatusCode)
	}
	req, _ = http.NewRequest("POST", fmt.Sprintf("http://127.0.0.1:%d/quit", rt.ControlPort), nil)
	req.Header.Set("Authorization", "Bearer "+rt.Token)
	req.Header.Set("Origin", "https://evil.example")
	if resp, _ := http.DefaultClient.Do(req); resp.StatusCode != 404 {
		t.Fatalf("quit with Origin: %d", resp.StatusCode)
	}
	req.Header.Del("Origin")
	if _, err := http.DefaultClient.Do(req); err != nil {
		t.Fatal(err)
	}
	ended := h.state(func(s State) bool { return s.Ended })
	if ended.Reason != "quit" || len(ended.DeadLinks) != 1 {
		t.Fatalf("ended %+v", ended)
	}
	if r := <-h.done; r != "quit" {
		t.Fatalf("reason %q", r)
	}
	// The link is dead and the runtime file is gone.
	if _, err := http.Get(s.Link); err == nil {
		t.Fatal("link still answers after quit")
	}
	if _, err := os.Stat(RuntimePath(h.home)); !os.IsNotExist(err) {
		t.Fatal("runtime file left behind")
	}
}

func TestExitsOnStdinEOF(t *testing.T) {
	h := start(t, localOnly(), nil)
	s := h.state(func(s State) bool { return s.Link != "" })
	h.toHost.Close()
	select {
	case r := <-h.done:
		if r != "browser closed" {
			t.Fatalf("reason %q", r)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("did not exit on EOF")
	}
	if _, err := http.Get(s.Link); err == nil {
		t.Fatal("link alive after EOF")
	}
}

func TestIdleEndsSession(t *testing.T) {
	var offset atomic.Int64
	h := start(t, localOnly(), func(c *Config) {
		c.Now = func() time.Time { return time.Now().Add(time.Duration(offset.Load())) }
	})
	h.state(func(s State) bool { return s.Link != "" })
	// Agent polling and inactive keepalives don't count as activity.
	h.w.Send("keepalive", "k", map[string]any{"active": false})
	h.next("keepalive", nil)
	offset.Store(int64(9 * time.Minute))
	select {
	case r := <-h.done:
		t.Fatalf("ended early: %s", r)
	case <-time.After(100 * time.Millisecond):
	}
	offset.Store(int64(11 * time.Minute))
	s := h.state(func(s State) bool { return s.Ended })
	if s.Reason != "idle" {
		t.Fatalf("reason %q", s.Reason)
	}
	if r := <-h.done; r != "idle" {
		t.Fatalf("reason %q", r)
	}
}

func TestTunnelStubLifecycle(t *testing.T) {
	exe, _ := os.Executable()
	t.Setenv("FAKE_CLOUDFLARED", "1")
	h := start(t, map[string]any{"idleMinutes": 10, "allowQuestions": true}, func(c *Config) {
		c.Cloudflared = exe
		c.TunnelPattern = tunnel.StubURL
		c.Probe = func(ctx context.Context, url string) error { return nil }
	})
	h.state(func(s State) bool { return s.Tunnel == "starting" })
	s := h.state(func(s State) bool { return s.Tunnel == "up" })
	if !strings.HasPrefix(s.Link, "http://127.0.0.1:") || !strings.HasSuffix(s.Link, "/") {
		t.Fatalf("link %q", s.Link)
	}
	resp, err := http.Get(s.Link)
	if err != nil || resp.StatusCode != 200 {
		t.Fatalf("tunnel link: %v", err)
	}
	h.toHost.Close()
	if r := <-h.done; r != "browser closed" {
		t.Fatalf("reason %q", r)
	}
}

func TestRejectsUnknownAndBadMessages(t *testing.T) {
	h := start(t, localOnly(), nil)
	h.state(func(s State) bool { return s.Link != "" })
	h.w.Send("item.delete", "x1", map[string]any{"id": id1})
	if p := h.next("item.delete", nil); !strings.Contains(string(p), "unknown message type") {
		t.Fatalf("got %s", p)
	}
	h.w.Send("blob.put", "b1", map[string]any{"name": "../../etc/passwd", "data": "AAAA"})
	if p := h.next("blob.put", nil); !strings.Contains(string(p), "error") {
		t.Fatalf("got %s", p)
	}
	h.w.Send("item.upsert", "u1", map[string]any{"id": id1, "kind": "comment", "status": "resolved"})
	if p := h.next("item.upsert", nil); !strings.Contains(string(p), "error") {
		t.Fatalf("got %s", p)
	}
	h.toHost.Close()
	<-h.done
}

func TestCheckHelloRepliesWithoutSession(t *testing.T) {
	inR, inW := io.Pipe()
	var out bytes.Buffer
	home := t.TempDir()
	go nm.NewWriter(inW).Send("hello", "c1", map[string]any{"version": "test", "check": true})
	reason, err := Run(context.Background(), Config{Home: home, AllowedOrigins: []string{origin}, Origin: origin, In: inR, Out: &out,
		Log: slog.New(slog.NewTextHandler(io.Discard, nil)), Version: "test"})
	if err != nil || reason != "check" {
		t.Fatalf("reason %q, err %v", reason, err)
	}
	e, err := nm.NewReader(&out).Read()
	if err != nil || e.Type != "hello" || e.ID != "c1" || !strings.Contains(string(e.Payload), `"ok":true`) {
		t.Fatalf("reply %+v %v", e, err)
	}
	if _, err := os.Stat(RuntimePath(home)); !os.IsNotExist(err) {
		t.Fatalf("a check must not start a session (control file: %v)", err)
	}
}

func TestStateCarriesUpdate(t *testing.T) {
	rel := &update.Release{Version: "9.0.0", URL: "https://example.com/releases/v9.0.0"}
	h := start(t, localOnly(), func(c *Config) {
		c.CheckUpdate = func(context.Context) *update.Release { return rel }
	})
	s := h.state(func(s State) bool { return s.Update != nil })
	if *s.Update != *rel || s.Link == "" {
		t.Fatalf("state %+v", s)
	}
	// Later state changes keep it.
	resp, err := http.Get(s.Link)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if s := h.state(func(s State) bool { return s.AgentConnected }); s.Update == nil || s.Update.Version != "9.0.0" {
		t.Fatalf("state %+v", s)
	}
	h.toHost.Close()
	<-h.done
}
