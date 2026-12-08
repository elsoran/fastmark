package host

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/elsoran/fastmark/bridge/internal/item"
	"github.com/elsoran/fastmark/bridge/internal/nm"
	"github.com/elsoran/fastmark/bridge/internal/session"
)

const fixtures = "../../../protocol/fixtures"

func strict(t *testing.T, raw []byte, v any) {
	t.Helper()
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		t.Fatalf("decode %T: %v", v, err)
	}
}

// sameJSON checks that the Go type re-encodes to exactly the fixture's JSON.
func sameJSON(t *testing.T, fixture []byte, v any) {
	t.Helper()
	got, _ := json.Marshal(v)
	var a, b any
	json.Unmarshal(fixture, &a)
	json.Unmarshal(got, &b)
	ja, _ := json.Marshal(a)
	jb, _ := json.Marshal(b)
	if !bytes.Equal(ja, jb) {
		t.Fatalf("Go encoding differs from fixture\nfixture: %s\ngo:      %s", ja, jb)
	}
}

func payloadFor(dir, name string) any {
	switch dir + "/" + strings.TrimSuffix(name, ".json") {
	case "ext-to-bridge/hello", "ext-to-bridge/hello.check":
		return &HelloPayload{}
	case "ext-to-bridge/item.upsert", "bridge-to-ext/item.update":
		return &item.Item{}
	case "ext-to-bridge/item.send":
		return &SendPayload{}
	case "ext-to-bridge/blob.put":
		return &BlobPayload{}
	case "ext-to-bridge/thread.append":
		return &ThreadPayload{}
	case "ext-to-bridge/settings.sync":
		return &session.Settings{}
	case "ext-to-bridge/keepalive":
		return &KeepalivePayload{}
	case "bridge-to-ext/session.state", "bridge-to-ext/session.state.ended":
		return &State{}
	case "bridge-to-ext/hello.reply", "bridge-to-ext/error.reply":
		return &map[string]any{}
	}
	return nil
}

func TestProtocolFixtures(t *testing.T) {
	seen := map[string]bool{}
	for _, dir := range []string{"ext-to-bridge", "bridge-to-ext"} {
		entries, err := os.ReadDir(filepath.Join(fixtures, dir))
		if err != nil {
			t.Fatal(err)
		}
		for _, e := range entries {
			t.Run(dir+"/"+e.Name(), func(t *testing.T) {
				raw, _ := os.ReadFile(filepath.Join(fixtures, dir, e.Name()))
				var env nm.Envelope
				strict(t, raw, &env)
				if env.V != nm.Version {
					t.Fatalf("version %d", env.V)
				}
				seen[env.Type] = true
				p := payloadFor(dir, e.Name())
				if p == nil {
					t.Fatalf("no Go type for fixture %s/%s", dir, e.Name())
				}
				strict(t, env.Payload, p)
				sameJSON(t, env.Payload, p)
				if it, ok := p.(*item.Item); ok {
					if err := it.Validate(); err != nil {
						t.Fatal(err)
					}
				}
			})
		}
	}
	for _, typ := range []string{"hello", "item.upsert", "item.send", "blob.put", "item.update", "thread.append", "session.state", "settings.sync", "keepalive"} {
		if !seen[typ] {
			t.Errorf("no fixture for message type %s", typ)
		}
	}
}
