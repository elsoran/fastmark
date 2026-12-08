// Package agentapi serves a session's agent interface: the markdown index,
// item details, operations and the MCP endpoint, all under /s/<secret>/.
package agentapi

import (
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/elsoran/glassmark/bridge/internal/item"
	"github.com/elsoran/glassmark/bridge/internal/session"
	"github.com/elsoran/glassmark/bridge/internal/store"
)

// MaxWait keeps long-polls under the quick tunnel's limits.
const MaxWait = 45 * time.Second

// ProbeHeader marks the bridge's own reachability probe, which must not count
// as an agent reading the link.
const ProbeHeader = "X-Glassmark-Probe"

type Server struct {
	Sess  *session.Session
	Probe string // expected ProbeHeader value
	mcp   http.Handler
	limit *limiter
	done  chan struct{}
	once  sync.Once
}

func New(sess *session.Session, probe string) *Server {
	s := &Server{Sess: sess, Probe: probe, limit: newLimiter(20, 3*time.Second), done: make(chan struct{})}
	s.mcp = newMCP(s)
	return s
}

// Close ends the session for agents: waiting long-polls and later requests
// get a JSON 410 instead of hanging or hitting the tunnel's error page.
func (s *Server) Close() { s.once.Do(func() { close(s.done) }) }

// Ended reports whether Close was called.
func (s *Server) Ended() bool {
	select {
	case <-s.done:
		return true
	default:
		return false
	}
}

// EndedMessage is what agents get once the session is over.
const EndedMessage = "the review session ended; this link no longer works. Ask the reviewer for a new link if there is more to do"

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	rest, ok := s.route(r.URL.EscapedPath())
	if !ok {
		if !s.limit.allow() {
			http.Error(w, "too many requests", http.StatusTooManyRequests)
			return
		}
		http.NotFound(w, r)
		return
	}
	if s.Ended() {
		jsonError(w, http.StatusGone, EndedMessage)
		return
	}
	// Browsers send Origin on cross-origin requests; agents don't.
	if _, has := r.Header["Origin"]; has {
		jsonError(w, http.StatusForbidden, "requests with an Origin header are not allowed")
		return
	}
	switch {
	case rest == "":
		s.index(w, r)
	case rest == "wait":
		s.wait(w, r)
	case rest == "errors":
		s.errors(w, r)
	case rest == "mcp":
		s.mcp.ServeHTTP(w, r)
	case strings.HasPrefix(rest, "items/"):
		s.items(w, r, strings.TrimPrefix(rest, "items/"))
	default:
		jsonError(w, http.StatusNotFound, "no such endpoint; the index (this link) lists them")
	}
}

// route checks the secret and returns the path after /s/<secret>/.
func (s *Server) route(p string) (string, bool) {
	if !strings.HasPrefix(p, "/s/") {
		return "", false
	}
	p = p[3:]
	i := strings.IndexByte(p, '/')
	if i < 0 {
		return "", false
	}
	if subtle.ConstantTimeCompare([]byte(p[:i]), []byte(s.Sess.Secret)) != 1 {
		return "", false
	}
	return p[i+1:], true
}

func get(w http.ResponseWriter, r *http.Request) bool {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		jsonError(w, http.StatusMethodNotAllowed, "use GET")
		return false
	}
	return true
}

func post(w http.ResponseWriter, r *http.Request) bool {
	if r.Method != http.MethodPost {
		jsonError(w, http.StatusMethodNotAllowed, "use POST")
		return false
	}
	return true
}

// query rejects query parameters the endpoint doesn't take, naming the ones it does.
func query(w http.ResponseWriter, r *http.Request, allowed ...string) bool {
	for k := range r.URL.Query() {
		if !slices.Contains(allowed, k) {
			msg := "unknown query parameter " + strconv.Quote(k)
			if len(allowed) > 0 {
				msg += "; this endpoint takes " + strings.Join(allowed, ", ")
			} else {
				msg += "; this endpoint takes none"
			}
			jsonError(w, http.StatusBadRequest, msg)
			return false
		}
	}
	return true
}

func markdown(w http.ResponseWriter, body string) {
	w.Header().Set("Content-Type", "text/markdown; charset=utf-8")
	io.WriteString(w, body)
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(v)
}

func jsonError(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]string{"error": msg})
}

func (s *Server) openItems() ([]*item.Item, error) {
	return s.Sess.Store.List(store.Filter{Statuses: store.OpenStatuses})
}

// IndexText renders the index (also used by MCP list_feedback).
func (s *Server) IndexText() (string, error) {
	items, err := s.openItems()
	if err != nil {
		return "", err
	}
	return renderIndex(items, s.Sess.Settings().AllowQuestions), nil
}

func (s *Server) index(w http.ResponseWriter, r *http.Request) {
	if !get(w, r) {
		return
	}
	if !query(w, r) {
		return
	}
	text, err := s.IndexText()
	if err != nil {
		jsonError(w, http.StatusInternalServerError, "store error")
		return
	}
	if p := r.Header.Get(ProbeHeader); p == "" || subtle.ConstantTimeCompare([]byte(p), []byte(s.Probe)) != 1 {
		s.Sess.MarkIndexRead()
	}
	markdown(w, text)
}

// WaitResult is the JSON body of wait.
type WaitResult struct {
	Items   []WaitItem  `json:"items"`
	Replies []WaitReply `json:"replies"`
	// Cursor is passed back as wait?since= to get everything after this result again.
	Cursor int64 `json:"cursor"`
}

type WaitItem struct {
	ID      string `json:"id"`
	Kind    string `json:"kind"`
	Status  string `json:"status"`
	Path    string `json:"path"`
	Comment string `json:"comment"`
}

// WaitReply is a reviewer message on an item: the answer to the agent's
// question when there is one, else a note.
type WaitReply struct {
	ID       string `json:"id"`
	Question string `json:"question,omitempty"`
	Reply    string `json:"reply"`
}

// questionFor finds the agent question a reviewer reply answers: the last
// agent question before that reply in the item's thread.
func questionFor(it *item.Item, reply string) string {
	q := ""
	for _, m := range it.Thread {
		if m.Author == "agent" && m.Kind == "question" {
			q = m.Body
		}
		if m.Author == "reviewer" && m.Body == reply {
			return q
		}
	}
	return q
}

// Wait long-polls for new items and replies (shared by HTTP and MCP).
func (s *Server) Wait(timeout time.Duration, cancel <-chan struct{}, since int64) WaitResult {
	// 0 checks without waiting.
	if timeout < 0 || timeout > MaxWait {
		timeout = MaxWait
	}
	merged := make(chan struct{})
	finished := make(chan struct{})
	var once sync.Once
	stop := func() { once.Do(func() { close(merged) }) }
	go func() {
		select {
		case <-cancel:
		case <-s.done:
		case <-finished:
		}
		stop()
	}()
	evs, cursor := s.Sess.WaitSince(timeout, merged, since)
	close(finished)
	res := WaitResult{Items: []WaitItem{}, Replies: []WaitReply{}, Cursor: cursor}
	seen := map[string]bool{}
	for _, e := range evs {
		switch e.Kind {
		case "item":
			if seen[e.Item] {
				continue
			}
			it, err := s.Sess.Store.Get(e.Item)
			if err != nil || !it.Status.Open() {
				continue
			}
			seen[e.Item] = true
			res.Items = append(res.Items, WaitItem{ID: it.ID, Kind: it.Kind, Status: string(it.Status), Path: pathOf(it.URL), Comment: oneLine(it.Comment, 500)})
		case "reply":
			r := WaitReply{ID: e.Item, Reply: e.Body}
			if it, err := s.Sess.Store.Get(e.Item); err == nil {
				r.Question = oneLine(questionFor(it, e.Body), 500)
			}
			res.Replies = append(res.Replies, r)
		}
	}
	return res
}

func (s *Server) wait(w http.ResponseWriter, r *http.Request) {
	if !get(w, r) {
		return
	}
	if !query(w, r, "timeout", "since") {
		return
	}
	timeout := MaxWait
	if v := r.URL.Query().Get("timeout"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 0 {
			jsonError(w, http.StatusBadRequest, "timeout must be seconds")
			return
		}
		timeout = time.Duration(n) * time.Second
	}
	since := int64(-1)
	if v := r.URL.Query().Get("since"); v != "" {
		n, err := strconv.ParseInt(v, 10, 64)
		if err != nil || n < 0 {
			jsonError(w, http.StatusBadRequest, "since must be a cursor from a previous wait")
			return
		}
		since = n
	}
	res := s.Wait(timeout, r.Context().Done(), since)
	if s.Ended() {
		jsonError(w, http.StatusGone, EndedMessage)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

// ErrorsFor returns up to 20 recent deduplicated errors for a page URL.
func (s *Server) ErrorsFor(raw string) ([]string, error) {
	want := normURL(raw)
	items, err := s.Sess.Store.List(store.Filter{})
	if err != nil {
		return nil, err
	}
	var all []item.Error
	for _, it := range items {
		if it.Status.Visible() && normURL(it.URL) == want {
			all = append(all, it.Errors...)
		}
	}
	return dedupErrors(all, 20), nil
}

func normURL(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return raw
	}
	u.RawQuery, u.Fragment = "", ""
	return strings.TrimSuffix(u.String(), "/")
}

func (s *Server) errors(w http.ResponseWriter, r *http.Request) {
	if !get(w, r) {
		return
	}
	if !query(w, r, "url") {
		return
	}
	u := r.URL.Query().Get("url")
	if u == "" {
		jsonError(w, http.StatusBadRequest, "url is required")
		return
	}
	errs, err := s.ErrorsFor(u)
	if err != nil {
		jsonError(w, http.StatusInternalServerError, "store error")
		return
	}
	if len(errs) == 0 {
		markdown(w, "No recent errors for this page.\n")
		return
	}
	markdown(w, page(strings.Join(errs, "\n"), 8000)+"\n")
}

// ItemText renders one item's details for agents.
func (s *Server) ItemText(id string, full bool) (*item.Item, string, error) {
	it, err := s.Sess.Store.Get(id)
	if err != nil || !it.Status.Visible() {
		return nil, "", store.ErrNotFound
	}
	return it, renderItem(it, full), nil
}

// ImagePath maps items/<id>/<role>.png to a stored blob.
func (s *Server) ImagePath(it *item.Item, role string) (string, error) {
	for _, sc := range images(it) {
		if sc.Role == role {
			return s.Sess.Store.BlobPath(sc.Blob)
		}
	}
	return "", store.ErrNotFound
}

func (s *Server) items(w http.ResponseWriter, r *http.Request, rest string) {
	parts := strings.Split(rest, "/")
	id := parts[0]
	if !item.ValidID(id) {
		http.NotFound(w, r)
		return
	}
	switch {
	case len(parts) == 1:
		if !get(w, r) {
			return
		}
		if !query(w, r, "detail") {
			return
		}
		detail := r.URL.Query().Get("detail")
		if detail != "" && detail != "full" {
			jsonError(w, http.StatusBadRequest, `detail takes only "full"`)
			return
		}
		_, text, err := s.ItemText(id, detail == "full")
		if err != nil {
			jsonError(w, http.StatusNotFound, "no such item")
			return
		}
		markdown(w, text)
	case len(parts) == 2 && strings.HasSuffix(parts[1], ".png"):
		if !get(w, r) {
			return
		}
		it, err := s.Sess.Store.Get(id)
		if err != nil || !it.Status.Visible() {
			http.NotFound(w, r)
			return
		}
		p, err := s.ImagePath(it, strings.TrimSuffix(parts[1], ".png"))
		if err != nil {
			http.NotFound(w, r)
			return
		}
		f, err := os.Open(p)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer f.Close()
		w.Header().Set("Content-Type", "image/png")
		io.Copy(w, f)
	case len(parts) == 2:
		if !post(w, r) {
			return
		}
		s.operation(w, r, id, parts[1])
	default:
		http.NotFound(w, r)
	}
}

type opBody struct {
	Question string   `json:"question"`
	Choices  []string `json:"choices"`
	Summary  string   `json:"summary"`
	Files    []string `json:"files"`
	Commit   string   `json:"commit"`
	Agent    string   `json:"agent"`
}

func (s *Server) operation(w http.ResponseWriter, r *http.Request, id, op string) {
	var body opBody
	if r.ContentLength != 0 {
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10))
		if err := dec.Decode(&body); err != nil && !errors.Is(err, io.EOF) {
			jsonError(w, http.StatusBadRequest, "body must be JSON")
			return
		}
	}
	var it *item.Item
	var err error
	switch op {
	case "claim":
		it, err = s.Sess.Claim(id)
	case "ask":
		it, err = s.Sess.Ask(id, body.Question, body.Choices, body.Agent)
	case "resolve":
		it, err = s.Sess.Resolve(id, body.Summary, body.Files, body.Commit)
	default:
		http.NotFound(w, r)
		return
	}
	if err != nil {
		code, msg := OpError(err)
		jsonError(w, code, msg)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"id": it.ID, "status": string(it.Status)})
}

// OpError maps session errors to HTTP status and agent-facing text.
func OpError(err error) (int, string) {
	switch {
	case errors.Is(err, store.ErrNotFound):
		return http.StatusNotFound, "no such item"
	case errors.Is(err, session.ErrClosed):
		return http.StatusConflict, "item is not open"
	case errors.Is(err, session.ErrNoQuestions):
		return http.StatusForbidden, "questions are turned off"
	case errors.Is(err, session.ErrInvalid):
		return http.StatusBadRequest, "missing or invalid fields"
	}
	return http.StatusInternalServerError, "internal error"
}

// limiter is a token bucket for wrong-secret requests.
type limiter struct {
	mu     sync.Mutex
	tokens float64
	max    float64
	every  time.Duration
	last   time.Time
}

func newLimiter(burst int, every time.Duration) *limiter {
	return &limiter{tokens: float64(burst), max: float64(burst), every: every, last: time.Now()}
}

func (l *limiter) allow() bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	l.tokens += float64(now.Sub(l.last)) / float64(l.every)
	if l.tokens > l.max {
		l.tokens = l.max
	}
	l.last = now
	if l.tokens < 1 {
		return false
	}
	l.tokens--
	return true
}
