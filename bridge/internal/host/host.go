// Package host runs the bridge as a native messaging host: one process is one
// review session.
package host

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"crypto/tls"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sync"
	"time"

	"github.com/elsoran/glassmark/bridge/internal/agentapi"
	"github.com/elsoran/glassmark/bridge/internal/item"
	"github.com/elsoran/glassmark/bridge/internal/nm"
	"github.com/elsoran/glassmark/bridge/internal/session"
	"github.com/elsoran/glassmark/bridge/internal/store"
	"github.com/elsoran/glassmark/bridge/internal/tunnel"
	"github.com/elsoran/glassmark/bridge/internal/update"
)

// Config for one run.
type Config struct {
	Home           string   // data dir (~/.glassmark)
	Cloudflared    string   // path to cloudflared
	AllowedOrigins []string // chrome-extension://<id>/ values the bridge accepts
	Origin         string   // origin Chrome passed as the first argument
	In             io.Reader
	Out            io.Writer
	Log            *slog.Logger
	Version        string
	// TunnelPattern overrides the URL pattern (tests use a loopback stub).
	TunnelPattern *regexp.Regexp
	// Probe overrides the tunnel readiness probe (nil uses the DNS-safe probe).
	Probe func(ctx context.Context, url string) error
	// IdleTick is how often the idle timer is checked.
	IdleTick time.Duration
	// Now overrides the clock for the idle timer (tests).
	Now func() time.Time
	// CheckUpdate looks for a newer release once a session has started; nil skips it.
	CheckUpdate func(ctx context.Context) *update.Release
}

var ErrOrigin = errors.New("caller is not the Glassmark extension")

// State is the session.state payload.
type State struct {
	SessionID      string   `json:"sessionId"`
	Link           string   `json:"link"`
	Prompt         string   `json:"prompt"`
	Tunnel         string   `json:"tunnel"` // starting | up | down | off
	TunnelError    string   `json:"tunnelError,omitempty"`
	LocalOnly      bool     `json:"localOnly"`
	AgentConnected bool     `json:"agentConnected"`
	DeadLinks      []string `json:"deadLinks,omitempty"`
	Ended          bool     `json:"ended"`
	Reason         string   `json:"reason,omitempty"`
	// Update names a newer release, when one is out.
	Update *update.Release `json:"update,omitempty"`
}

// Prompt is the agent prompt the extension copies.
func Prompt(link string) string {
	return "Connect to my Glassmark review session: " + link + " Read it with curl, follow the instructions there, and wait for my feedback."
}

// Payloads of extension → bridge messages (see protocol/fixtures).
type (
	HelloPayload struct {
		Version  string            `json:"version"`
		Settings *session.Settings `json:"settings,omitempty"`
		// Check only asks whether the app is installed: reply and exit, no session.
		Check bool `json:"check,omitempty"`
	}
	SendPayload struct {
		IDs []string `json:"ids"`
	}
	BlobPayload struct {
		Name string `json:"name"`
		Data string `json:"data"`
	}
	ThreadPayload struct {
		ID   string `json:"id"`
		Body string `json:"body"`
	}
	KeepalivePayload struct {
		Active bool `json:"active"`
	}
)

// Runtime is written to <home>/run/session.json for the CLI.
type Runtime struct {
	PID         int    `json:"pid"`
	ControlPort int    `json:"controlPort"`
	Token       string `json:"token"`
	StartedAt   string `json:"startedAt"`
}

func RuntimePath(home string) string { return filepath.Join(home, "run", "session.json") }

type bridge struct {
	cfg   Config
	log   *slog.Logger
	w     *nm.Writer
	st    *store.Store
	sess  *session.Session
	api   *agentapi.Server
	port  int
	probe string

	mu     sync.Mutex
	state  State
	update *update.Release

	end     chan string
	endOnce sync.Once
}

func randHex(n int) string {
	b := make([]byte, n)
	rand.Read(b)
	return hex.EncodeToString(b)
}

// CheckOrigin verifies the caller's origin against the allowed extension IDs.
func CheckOrigin(origin string, allowed []string) error {
	for _, a := range allowed {
		if subtle.ConstantTimeCompare([]byte(origin), []byte(a)) == 1 {
			return nil
		}
	}
	return ErrOrigin
}

// Run serves one session until the browser closes the port, the session
// idles out, or someone quits. It returns the reason the session ended.
func Run(ctx context.Context, cfg Config) (string, error) {
	if err := CheckOrigin(cfg.Origin, cfg.AllowedOrigins); err != nil {
		return "", err
	}
	if cfg.Log == nil {
		cfg.Log = slog.New(slog.NewTextHandler(os.Stderr, nil))
	}
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	if cfg.IdleTick == 0 {
		cfg.IdleTick = 15 * time.Second
	}
	st, err := store.Open(cfg.Home)
	if err != nil {
		return "", err
	}
	defer st.Close()
	b := &bridge{cfg: cfg, log: cfg.Log, w: nm.NewWriter(cfg.Out), st: st, end: make(chan string, 1), probe: randHex(16)}
	return b.run(ctx)
}

func (b *bridge) finish(reason string) {
	b.endOnce.Do(func() { b.end <- reason })
}

func (b *bridge) send(typ, id string, payload any) {
	if err := b.w.Send(typ, id, payload); err != nil {
		b.log.Warn("send to extension failed", "type", typ, "err", err)
	}
}

func (b *bridge) setState(fn func(*State)) {
	b.mu.Lock()
	fn(&b.state)
	b.state.Update = b.update
	s := b.state
	s.DeadLinks = append([]string(nil), s.DeadLinks...)
	b.mu.Unlock()
	b.send("session.state", "", s)
}

func (b *bridge) run(ctx context.Context) (string, error) {
	r := nm.NewReader(b.cfg.In)
	// The first message must be hello, carrying settings.
	first, err := r.Read()
	if err != nil {
		return "", fmt.Errorf("waiting for hello: %w", err)
	}
	if first.Type != "hello" {
		return "", fmt.Errorf("first message was %q, not hello", first.Type)
	}
	var hello HelloPayload
	json.Unmarshal(first.Payload, &hello)
	if hello.Check {
		b.send("hello", first.ID, map[string]any{"ok": true, "version": b.cfg.Version})
		return "check", nil
	}
	settings := session.DefaultSettings()
	if hello.Settings != nil {
		settings = *hello.Settings
	}
	if n, err := b.st.Purge(time.Duration(settings.Clamp().RetentionDays) * 24 * time.Hour); err == nil && n > 0 {
		b.log.Info("purged old items", "count", n)
	}

	b.sess = session.New(b.st, session.NewSecret())
	b.sess.SetSettings(settings)
	b.sess.Notify = func(it *item.Item) { b.send("item.update", "", it) }
	b.sess.AgentConnected = func() { b.setState(func(s *State) { s.AgentConnected = true }) }
	b.api = agentapi.New(b.sess, b.probe)
	defer b.api.Close()

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return "", err
	}
	b.port = ln.Addr().(*net.TCPAddr).Port
	srv := &http.Server{Handler: b.api, ReadHeaderTimeout: 10 * time.Second, WriteTimeout: agentapi.MaxWait + 15*time.Second}
	go srv.Serve(ln)
	defer srv.Close()

	ctl, err := b.startControl()
	if err != nil {
		return "", err
	}
	defer ctl.Close()
	defer os.Remove(RuntimePath(b.cfg.Home))

	sessionID := randHex(8)
	b.send("hello", first.ID, map[string]any{"ok": true, "version": b.cfg.Version, "sessionId": sessionID})
	local := fmt.Sprintf("http://127.0.0.1:%d/s/%s/", b.port, b.sess.Secret)

	tctx, stopTunnel := context.WithCancel(ctx)
	tunnelDone := make(chan struct{})
	if settings.LocalOnly {
		close(tunnelDone)
		b.setState(func(s *State) {
			*s = State{SessionID: sessionID, Link: local, Prompt: Prompt(local), Tunnel: "off", LocalOnly: true}
		})
	} else {
		b.setState(func(s *State) { *s = State{SessionID: sessionID, Tunnel: "starting"} })
		go func() {
			defer close(tunnelDone)
			b.runTunnel(tctx)
		}()
	}
	if b.cfg.CheckUpdate != nil {
		go func() {
			if rel := b.cfg.CheckUpdate(ctx); rel != nil {
				b.mu.Lock()
				b.update = rel
				b.mu.Unlock()
				b.setState(func(*State) {})
			}
		}()
	}
	// Send every item the side panel may list.
	if items, err := b.st.List(store.Filter{}); err == nil {
		for _, it := range items {
			if it.Status != item.Accepted {
				b.send("item.update", "", it)
			}
		}
	}

	msgs := make(chan nm.Envelope)
	readErr := make(chan error, 1)
	go func() {
		for {
			e, err := r.Read()
			if err != nil {
				readErr <- err
				return
			}
			msgs <- e
		}
	}()

	tick := time.NewTicker(b.cfg.IdleTick)
	defer tick.Stop()
	reason := ""
	for reason == "" {
		select {
		case e := <-msgs:
			b.handle(e)
		case err := <-readErr:
			if errors.Is(err, io.EOF) || errors.Is(err, os.ErrClosed) {
				reason = "browser closed"
			} else if errors.Is(err, nm.ErrVersion) || errors.Is(err, nm.ErrTooLarge) {
				b.log.Warn("bad message from extension", "err", err)
				reason = "protocol error"
			} else {
				reason = "browser closed"
			}
		case <-tick.C:
			if b.sess.IdleExpired(b.cfg.Now()) {
				reason = "idle"
			}
		case r := <-b.end:
			reason = r
		case <-ctx.Done():
			reason = "stopped"
		}
	}
	b.log.Info("session ending", "reason", reason)
	// Tell agents first (waiting long-polls answer 410 through the tunnel), then close it.
	b.api.Close()
	if !settings.LocalOnly {
		select {
		case <-time.After(EndGrace):
		case <-ctx.Done():
		}
	}
	stopTunnel()
	<-tunnelDone
	if reason != "browser closed" {
		b.setState(func(s *State) {
			if s.Link != "" {
				s.DeadLinks = append(s.DeadLinks, s.Link)
			}
			s.Link, s.Prompt, s.Ended, s.Reason, s.Tunnel = "", "", true, reason, "off"
		})
	}
	return reason, nil
}

// EndGrace lets waiting agents receive the "session ended" reply before the tunnel closes.
var EndGrace = 750 * time.Millisecond

func (b *bridge) runTunnel(ctx context.Context) {
	pattern := b.cfg.TunnelPattern
	if pattern == nil {
		pattern = tunnel.QuickURL
	}
	probe := b.cfg.Probe
	if probe == nil {
		probe = b.dnsSafeProbe
	}
	m := &tunnel.Manager{
		Binary:  b.cfg.Cloudflared,
		Target:  fmt.Sprintf("http://127.0.0.1:%d", b.port),
		Pattern: pattern,
		Probe:   probe,
		OnChange: func(ts tunnel.State) {
			if ctx.Err() != nil {
				return
			}
			b.setState(func(s *State) {
				if ts.Up {
					s.Link = ts.URL + "/s/" + b.sess.Secret + "/"
					s.Prompt = Prompt(s.Link)
					s.Tunnel, s.TunnelError = "up", ""
					return
				}
				if s.Link != "" {
					s.DeadLinks = append(s.DeadLinks, s.Link)
				}
				s.Link, s.Prompt = "", ""
				s.Tunnel, s.TunnelError = "down", ts.Err
			})
		},
	}
	m.Run(ctx)
}

// dnsSafeProbe checks the new public URL without touching the system DNS
// cache: resolve through 1.1.1.1 (IPv4 first) and connect to that address.
func (b *bridge) dnsSafeProbe(ctx context.Context, base string) error {
	u := base + "/s/" + b.sess.Secret + "/"
	host := base[len("https://"):]
	res := &net.Resolver{PreferGo: true, Dial: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "udp", "1.1.1.1:53")
	}}
	ips, err := res.LookupIP(ctx, "ip4", host)
	if err != nil || len(ips) == 0 {
		ips, err = res.LookupIP(ctx, "ip6", host)
	}
	if err != nil || len(ips) == 0 {
		return fmt.Errorf("dns: %v", err)
	}
	ip := ips[0].String()
	client := &http.Client{Transport: &http.Transport{
		DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, network, net.JoinHostPort(ip, "443"))
		},
		TLSClientConfig: &tls.Config{ServerName: host},
	}}
	req, _ := http.NewRequestWithContext(ctx, "GET", u, nil)
	req.Header.Set(agentapi.ProbeHeader, b.probe)
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	resp.Body.Close()
	if resp.StatusCode != 200 {
		return fmt.Errorf("probe status %d", resp.StatusCode)
	}
	return nil
}

func reply(b *bridge, e nm.Envelope, payload any, err error) {
	if err != nil {
		b.send(e.Type, e.ID, map[string]string{"error": err.Error()})
		return
	}
	if payload == nil {
		payload = map[string]bool{"ok": true}
	}
	b.send(e.Type, e.ID, payload)
}

func (b *bridge) handle(e nm.Envelope) {
	switch e.Type {
	case "keepalive":
		var p KeepalivePayload
		json.Unmarshal(e.Payload, &p)
		if p.Active {
			b.sess.Activity()
		}
		reply(b, e, nil, nil)
	case "settings.sync":
		var s session.Settings
		if err := json.Unmarshal(e.Payload, &s); err != nil {
			reply(b, e, nil, err)
			return
		}
		b.sess.SetSettings(s)
		reply(b, e, nil, nil)
	case "item.upsert":
		b.sess.Activity()
		var it item.Item
		if err := json.Unmarshal(e.Payload, &it); err != nil {
			reply(b, e, nil, err)
			return
		}
		saved, err := b.sess.Upsert(&it)
		if err != nil {
			reply(b, e, nil, err)
			return
		}
		reply(b, e, map[string]any{"ok": true, "item": saved}, nil)
	case "item.send":
		b.sess.Activity()
		var p SendPayload
		json.Unmarshal(e.Payload, &p)
		items, err := b.sess.Send(p.IDs)
		var ids []string
		for _, it := range items {
			ids = append(ids, it.ID)
			b.send("item.update", "", it)
		}
		reply(b, e, map[string]any{"ok": err == nil, "sent": ids}, err)
	case "blob.put":
		b.sess.Activity()
		var p BlobPayload
		if err := json.Unmarshal(e.Payload, &p); err != nil {
			reply(b, e, nil, err)
			return
		}
		data, err := base64.StdEncoding.DecodeString(p.Data)
		if err == nil {
			err = b.st.PutBlob(p.Name, data)
		}
		reply(b, e, nil, err)
	case "thread.append":
		b.sess.Activity()
		var p ThreadPayload
		json.Unmarshal(e.Payload, &p)
		it, err := b.sess.Reply(p.ID, p.Body)
		if err == nil {
			b.send("item.update", "", it)
		}
		reply(b, e, nil, err)
	default:
		reply(b, e, nil, fmt.Errorf("unknown message type %q", e.Type))
	}
}

// --- control endpoint for the CLI (status, quit) ---

func (b *bridge) startControl() (io.Closer, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	token := randHex(32)
	mux := http.NewServeMux()
	auth := func(h http.HandlerFunc) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			if _, has := r.Header["Origin"]; has || subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+token)) != 1 {
				http.NotFound(w, r)
				return
			}
			h(w, r)
		}
	}
	mux.HandleFunc("GET /status", auth(func(w http.ResponseWriter, r *http.Request) {
		b.mu.Lock()
		s := b.state
		b.mu.Unlock()
		open, _ := b.st.List(store.Filter{Statuses: store.OpenStatuses})
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"state": s, "openItems": len(open), "pid": os.Getpid()})
	}))
	mux.HandleFunc("POST /quit", auth(func(w http.ResponseWriter, r *http.Request) {
		b.finish("quit")
		w.WriteHeader(http.StatusNoContent)
	}))
	srv := &http.Server{Handler: mux, ReadHeaderTimeout: 5 * time.Second}
	go srv.Serve(ln)
	rt := Runtime{PID: os.Getpid(), ControlPort: ln.Addr().(*net.TCPAddr).Port, Token: token, StartedAt: item.Now()}
	if err := writeRuntime(b.cfg.Home, rt); err != nil {
		srv.Close()
		return nil, err
	}
	return srv, nil
}

func writeRuntime(home string, rt Runtime) error {
	dir := filepath.Join(home, "run")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	data, _ := json.Marshal(rt)
	tmp := RuntimePath(home) + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, RuntimePath(home))
}
