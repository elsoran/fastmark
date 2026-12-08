// Package tunnel runs a Cloudflare quick tunnel (cloudflared) for the session
// and restarts it if it drops.
package tunnel

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"os/exec"
	"regexp"
	"sync"
	"time"
)

// QuickURL matches the public address cloudflared prints for a quick tunnel.
var QuickURL = regexp.MustCompile(`https://[a-z0-9-]+\.trycloudflare\.com`)

// StubURL additionally matches loopback addresses printed by the test stub.
var StubURL = regexp.MustCompile(`https://[a-z0-9-]+\.trycloudflare\.com|http://127\.0\.0\.1:[0-9]+`)

// State is reported on every change.
type State struct {
	URL string // current public base URL ("" while down)
	Up  bool
	Err string // last failure, if any
}

type Manager struct {
	Binary   string         // path to cloudflared
	Target   string         // http://127.0.0.1:<port>
	Pattern  *regexp.Regexp // defaults to QuickURL
	Probe    func(ctx context.Context, url string) error
	OnChange func(State)
	// StartTimeout bounds how long cloudflared may take to print a URL and
	// for the URL to answer a probe.
	StartTimeout time.Duration
	// Restarts back off from MinBackoff (5 s) to MaxBackoff (5 min), and stop
	// after MaxFailures (8) attempts in a row that never stayed up a minute:
	// quick tunnels are a free Cloudflare service, so failures shouldn't hammer it.
	MinBackoff  time.Duration
	MaxBackoff  time.Duration
	MaxFailures int

	mu    sync.Mutex
	state State
}

func (m *Manager) set(s State) {
	m.mu.Lock()
	m.state = s
	m.mu.Unlock()
	if m.OnChange != nil {
		m.OnChange(s)
	}
}

func (m *Manager) State() State {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.state
}

// Run keeps a tunnel up until ctx is cancelled, then stops cloudflared and
// returns. A dropped tunnel is restarted with backoff and reported as a new
// URL; after MaxFailures quick failures in a row it gives up and returns,
// leaving the last error in State.
func (m *Manager) Run(ctx context.Context) {
	if m.Pattern == nil {
		m.Pattern = QuickURL
	}
	if m.StartTimeout == 0 {
		m.StartTimeout = 90 * time.Second
	}
	if m.MinBackoff == 0 {
		m.MinBackoff = 5 * time.Second
	}
	if m.MaxBackoff == 0 {
		m.MaxBackoff = 5 * time.Minute
	}
	if m.MaxFailures == 0 {
		m.MaxFailures = 8
	}
	backoff := m.MinBackoff
	failures := 0
	for ctx.Err() == nil {
		started := time.Now()
		err := m.once(ctx)
		if ctx.Err() != nil {
			break
		}
		if time.Since(started) > time.Minute {
			// It ran for a while: a fresh drop, not a failing start.
			backoff, failures = m.MinBackoff, 0
		}
		failures++
		if failures >= m.MaxFailures {
			m.set(State{Err: fmt.Sprintf("gave up after %d tries (%s); end the session and start a new one to try again", failures, errString(err))})
			return
		}
		m.set(State{Err: errString(err)})
		select {
		case <-ctx.Done():
		case <-time.After(backoff):
		}
		backoff = min(backoff*2, m.MaxBackoff)
	}
	m.set(State{})
}

func errString(err error) string {
	if err == nil {
		return "tunnel stopped"
	}
	return err.Error()
}

func (m *Manager) once(ctx context.Context) error {
	cctx, cancel := context.WithCancel(ctx)
	defer cancel()
	cmd := exec.CommandContext(cctx, m.Binary, "tunnel", "--no-autoupdate", "--url", m.Target)
	configure(cmd)
	cmd.WaitDelay = 3 * time.Second
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return err
	}
	cmd.Stdout = io.Discard
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("start cloudflared: %w", err)
	}
	urls := make(chan string, 1)
	go func() {
		sc := bufio.NewScanner(stderr)
		sent := false
		for sc.Scan() {
			if u := m.Pattern.FindString(sc.Text()); u != "" && !sent {
				urls <- u
				sent = true
			}
		}
	}()
	exited := make(chan error, 1)
	go func() { exited <- cmd.Wait() }()

	timeout := time.NewTimer(m.StartTimeout)
	defer timeout.Stop()
	var url string
	select {
	case url = <-urls:
	case err := <-exited:
		return fmt.Errorf("cloudflared exited before printing a URL: %v", err)
	case <-timeout.C:
		cancel()
		<-exited
		return fmt.Errorf("cloudflared printed no URL within %s", m.StartTimeout)
	case <-ctx.Done():
		<-exited
		return ctx.Err()
	}
	if m.Probe != nil {
		if err := m.waitReachable(cctx, url, timeout.C, exited); err != nil {
			cancel()
			<-exited
			return err
		}
	}
	m.set(State{URL: url, Up: true})
	select {
	case err := <-exited:
		return fmt.Errorf("cloudflared exited: %v", err)
	case <-ctx.Done():
		<-exited
		return ctx.Err()
	}
}

func (m *Manager) waitReachable(ctx context.Context, url string, deadline <-chan time.Time, exited <-chan error) error {
	for {
		pctx, cancel := context.WithTimeout(ctx, 10*time.Second)
		err := m.Probe(pctx, url)
		cancel()
		if err == nil {
			return nil
		}
		select {
		case <-deadline:
			return fmt.Errorf("tunnel %s not reachable: %v", url, err)
		case e := <-exited:
			return fmt.Errorf("cloudflared exited: %v", e)
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(time.Second):
		}
	}
}
