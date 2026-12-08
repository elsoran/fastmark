// Package item defines the review item model shared with the extension (spec 6.4).
package item

import (
	"errors"
	"fmt"
	"strings"
	"time"
)

type Status string

const (
	Draft      Status = "draft"
	Sent       Status = "sent"
	Claimed    Status = "claimed"
	NeedsInput Status = "needs_input"
	Resolved   Status = "resolved"
	Accepted   Status = "accepted"
	Reopened   Status = "reopened"
)

// Open reports whether the item still needs agent work.
func (s Status) Open() bool {
	return s == Sent || s == Claimed || s == NeedsInput || s == Reopened
}

// Visible reports whether agents may see the item at all. Resolved and
// accepted items stay readable, so an agent can look back at its work.
func (s Status) Visible() bool { return s != Draft }

type Rect struct {
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
	Width  float64 `json:"width"`
	Height float64 `json:"height"`
}

type Point struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

type Viewport struct {
	Width       float64 `json:"width"`
	Height      float64 `json:"height"`
	DPR         float64 `json:"dpr"`
	Zoom        float64 `json:"zoom"`
	Emulated    bool    `json:"emulated"`
	Mobile      bool    `json:"mobile"`
	ColorScheme string  `json:"colorScheme"`
}

// ElementContext is spec 6.2. Fields after Frame are only shown with detail=full.
type ElementContext struct {
	Selector    string            `json:"selector"`
	Tag         string            `json:"tag"`
	Name        string            `json:"name,omitempty"`
	Role        string            `json:"role,omitempty"`
	Text        string            `json:"text,omitempty"`
	Attributes  map[string]string `json:"attributes,omitempty"`
	Rect        Rect              `json:"rect"`
	ShadowHosts []string          `json:"shadowHosts,omitempty"`
	Frame       string            `json:"frame,omitempty"`
	Styles      map[string]string `json:"styles,omitempty"`
	OuterHTML   string            `json:"outerHTML,omitempty"`
	Ancestors   []string          `json:"ancestors,omitempty"`
}

type TextQuote struct {
	Exact  string `json:"exact"`
	Prefix string `json:"prefix"`
	Suffix string `json:"suffix"`
}

type Anchor struct {
	Selector  string     `json:"selector"`
	OffsetPct *Point     `json:"offsetPct,omitempty"`
	DocPoint  Point      `json:"docPoint"`
	TextQuote *TextQuote `json:"textQuote,omitempty"`
}

type TextEdit struct {
	Original    string `json:"original"`
	Replacement string `json:"replacement"`
	Stale       bool   `json:"stale,omitempty"`
}

type Stroke struct {
	Tool   string       `json:"tool"`
	Points [][2]float64 `json:"points"`
}

type Drawing struct {
	BBox    Rect     `json:"bbox"`
	Strokes []Stroke `json:"strokes"`
}

type Screenshot struct {
	Role   string `json:"role"`
	Blob   string `json:"blob"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
}

type Error struct {
	Type    string `json:"type"`
	Message string `json:"message"`
	Source  string `json:"source,omitempty"`
	Status  int    `json:"status,omitempty"`
	At      string `json:"at"`
}

type Message struct {
	Author  string   `json:"author"`
	Agent   string   `json:"agent,omitempty"`
	Body    string   `json:"body"`
	Kind    string   `json:"kind,omitempty"`
	Choices []string `json:"choices,omitempty"`
	At      string   `json:"at"`
}

type Resolution struct {
	Summary string   `json:"summary"`
	Files   []string `json:"files,omitempty"`
	Commit  string   `json:"commit,omitempty"`
	At      string   `json:"at"`
}

type Item struct {
	ID          string           `json:"id"`
	Kind        string           `json:"kind"`
	Status      Status           `json:"status"`
	Comment     string           `json:"comment"`
	Chip        string           `json:"chip,omitempty"`
	Site        string           `json:"site"`
	URL         string           `json:"url"`
	Title       string           `json:"title"`
	Viewport    Viewport         `json:"viewport"`
	Targets     []ElementContext `json:"targets"`
	Anchor      Anchor           `json:"anchor"`
	TextEdit    *TextEdit        `json:"textEdit,omitempty"`
	Drawing     *Drawing         `json:"drawing,omitempty"`
	Screenshots []Screenshot     `json:"screenshots"`
	Errors      []Error          `json:"errors"`
	Thread      []Message        `json:"thread"`
	Resolution  *Resolution      `json:"resolution,omitempty"`
	CreatedAt   string           `json:"createdAt"`
	UpdatedAt   string           `json:"updatedAt"`
}

var (
	kinds  = map[string]bool{"comment": true, "pick": true, "draw": true, "text": true}
	chips  = map[string]bool{"": true, "bug": true, "copy": true, "layout": true, "style": true, "question": true}
	roles  = map[string]bool{"crop": true, "before": true, "after": true}
	tools  = map[string]bool{"pen": true, "rect": true, "arrow": true}
	errTyp = map[string]bool{"console": true, "exception": true, "rejection": true, "request": true}
)

// Validate checks an item coming from the extension.
func (it *Item) Validate() error {
	if !ValidID(it.ID) {
		return fmt.Errorf("item: bad id %q", it.ID)
	}
	if !kinds[it.Kind] {
		return fmt.Errorf("item: bad kind %q", it.Kind)
	}
	if !chips[it.Chip] {
		return fmt.Errorf("item: bad chip %q", it.Chip)
	}
	for _, s := range it.Screenshots {
		if !roles[s.Role] || !ValidBlob(s.Blob) {
			return fmt.Errorf("item: bad screenshot %q/%q", s.Role, s.Blob)
		}
	}
	if it.Drawing != nil {
		for _, s := range it.Drawing.Strokes {
			if !tools[s.Tool] {
				return fmt.Errorf("item: bad stroke tool %q", s.Tool)
			}
		}
	}
	for _, e := range it.Errors {
		if !errTyp[e.Type] {
			return fmt.Errorf("item: bad error type %q", e.Type)
		}
	}
	if strings.TrimSpace(it.Comment) == "" {
		return errors.New("item: comment required")
	}
	if len(it.Comment) > 20000 {
		return errors.New("item: comment too long")
	}
	return nil
}

// ValidID accepts a 26-character Crockford base32 ULID.
func ValidID(id string) bool {
	if len(id) != 26 {
		return false
	}
	for _, c := range id {
		if !(c >= '0' && c <= '9' || c >= 'A' && c <= 'Z') || c == 'I' || c == 'L' || c == 'O' || c == 'U' {
			return false
		}
	}
	return true
}

// ValidBlob accepts blob names made by the extension: <ulid>-<role>.png.
func ValidBlob(name string) bool {
	if len(name) < 32 || len(name) > 40 || name[26] != '-' || name[len(name)-4:] != ".png" {
		return false
	}
	return ValidID(name[:26]) && roles[name[27:len(name)-4]]
}

// Now returns the timestamp format used throughout (RFC 3339, UTC, ms).
func Now() string { return time.Now().UTC().Format("2006-01-02T15:04:05.000Z") }
