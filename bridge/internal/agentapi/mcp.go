package agentapi

import (
	"context"
	"errors"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// Version is reported to MCP clients; set at build time by the binary.
var Version = "dev"

type idArgs struct {
	ID string `json:"id" jsonschema:"item id"`
}

type getArgs struct {
	ID   string `json:"id" jsonschema:"item id"`
	Full bool   `json:"full,omitempty" jsonschema:"include computed styles, outerHTML and ancestors"`
}

type askArgs struct {
	ID       string   `json:"id" jsonschema:"item id"`
	Question string   `json:"question"`
	Choices  []string `json:"choices,omitempty" jsonschema:"optional, max 4"`
}

type waitArgs struct {
	Timeout int    `json:"timeout,omitempty" jsonschema:"seconds, max 45"`
	Since   *int64 `json:"since,omitempty" jsonschema:"cursor from a previous wait, to get its updates again"`
}

type resolveArgs struct {
	ID      string   `json:"id" jsonschema:"item id"`
	Summary string   `json:"summary" jsonschema:"1–2 sentences"`
	Files   []string `json:"files,omitempty"`
}

type errorsArgs struct {
	URL string `json:"url" jsonschema:"page url"`
}

func text(s string) *mcp.CallToolResult {
	return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: s}}}
}

func toolErr(err error) (*mcp.CallToolResult, any, error) {
	_, msg := OpError(err)
	return &mcp.CallToolResult{IsError: true, Content: []mcp.Content{&mcp.TextContent{Text: msg}}}, nil, nil
}

func (s *Server) newMCPServer() *mcp.Server {
	allowAsk := s.Sess.Settings().AllowQuestions
	srv := mcp.NewServer(&mcp.Implementation{Name: "glassmark", Version: Version}, &mcp.ServerOptions{Instructions: Instructions(allowAsk)})

	mcp.AddTool(srv, &mcp.Tool{Name: "list_feedback", Description: "The session's index: open items and how to work on them."},
		func(ctx context.Context, _ *mcp.CallToolRequest, _ struct{}) (*mcp.CallToolResult, any, error) {
			t, err := s.IndexText()
			if err != nil {
				return toolErr(err)
			}
			s.Sess.MarkIndexRead()
			return text(t), nil, nil
		})

	mcp.AddTool(srv, &mcp.Tool{Name: "get_feedback", Description: "Item details with screenshots."},
		func(ctx context.Context, _ *mcp.CallToolRequest, a getArgs) (*mcp.CallToolResult, any, error) {
			it, t, err := s.ItemText(a.ID, a.Full)
			if err != nil {
				return toolErr(err)
			}
			res := text(t)
			for _, sc := range images(it) {
				p, err := s.ImagePath(it, sc.Role)
				if err != nil {
					continue
				}
				data, err := os.ReadFile(p)
				if err != nil {
					continue
				}
				res.Content = append(res.Content, &mcp.ImageContent{Data: data, MIMEType: "image/png"})
			}
			return res, nil, nil
		})

	mcp.AddTool(srv, &mcp.Tool{Name: "claim", Description: "Claim an item before working on it."},
		func(ctx context.Context, _ *mcp.CallToolRequest, a idArgs) (*mcp.CallToolResult, any, error) {
			it, err := s.Sess.Claim(a.ID)
			if err != nil {
				return toolErr(err)
			}
			return text("status: " + string(it.Status)), nil, nil
		})

	if allowAsk {
		mcp.AddTool(srv, &mcp.Tool{Name: "ask", Description: "Ask the reviewer a question about an item, then call wait for the answer."},
			func(ctx context.Context, _ *mcp.CallToolRequest, a askArgs) (*mcp.CallToolResult, any, error) {
				it, err := s.Sess.Ask(a.ID, a.Question, a.Choices, "")
				if err != nil {
					return toolErr(err)
				}
				return text("status: " + string(it.Status)), nil, nil
			})
	}

	mcp.AddTool(srv, &mcp.Tool{Name: "wait", Description: "Wait up to 45 s for new items and reviewer replies."},
		func(ctx context.Context, _ *mcp.CallToolRequest, a waitArgs) (*mcp.CallToolResult, any, error) {
			since := int64(-1)
			if a.Since != nil && *a.Since >= 0 {
				since = *a.Since
			}
			timeout := time.Duration(a.Timeout) * time.Second
			if a.Timeout <= 0 {
				timeout = MaxWait
			}
			res := s.Wait(timeout, ctx.Done(), since)
			if s.Ended() {
				return text("The review session ended; this link no longer works."), nil, nil
			}
			cursor := "cursor: " + strconv.FormatInt(res.Cursor, 10) + "\n"
			if len(res.Items) == 0 && len(res.Replies) == 0 {
				return text("Nothing new.\n" + cursor), nil, nil
			}
			var b strings.Builder
			for _, it := range res.Items {
				b.WriteString("item " + it.ID + " · " + it.Kind + " · " + it.Path + " · " + it.Comment + " (" + it.Status + ")\n")
			}
			for _, r := range res.Replies {
				if r.Question != "" {
					b.WriteString("answer on " + r.ID + " to \"" + r.Question + "\": " + r.Reply + "\n")
				} else {
					b.WriteString("note on " + r.ID + ": " + r.Reply + "\n")
				}
			}
			b.WriteString(cursor)
			return text(b.String()), nil, nil
		})

	mcp.AddTool(srv, &mcp.Tool{Name: "resolve", Description: "Resolve an item with a 1–2 sentence summary."},
		func(ctx context.Context, _ *mcp.CallToolRequest, a resolveArgs) (*mcp.CallToolResult, any, error) {
			it, err := s.Sess.Resolve(a.ID, a.Summary, a.Files, "")
			if err != nil {
				return toolErr(err)
			}
			return text("status: " + string(it.Status)), nil, nil
		})

	mcp.AddTool(srv, &mcp.Tool{Name: "errors", Description: "Recent browser errors for a page."},
		func(ctx context.Context, _ *mcp.CallToolRequest, a errorsArgs) (*mcp.CallToolResult, any, error) {
			if a.URL == "" {
				return toolErr(errors.New("url is required"))
			}
			errs, err := s.ErrorsFor(a.URL)
			if err != nil {
				return toolErr(err)
			}
			if len(errs) == 0 {
				return text("No recent errors for this page."), nil, nil
			}
			return text(page(strings.Join(errs, "\n"), 8000)), nil, nil
		})
	return srv
}

func newMCP(s *Server) http.Handler {
	return mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return s.newMCPServer() }, &mcp.StreamableHTTPOptions{
		// Quick tunnels can't carry SSE, and requests arrive through cloudflared
		// with the public Host header; the secret path and the Origin check
		// guard the endpoint instead.
		Stateless:                  true,
		JSONResponse:               true,
		DisableLocalhostProtection: true,
	})
}
