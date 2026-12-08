package cli

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/elsoran/fastmark/bridge/internal/update"
)

func latestServer(t *testing.T, tag string) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, `{"tag_name":%q,"html_url":"https://example.com/releases/%s"}`, tag, tag)
	}))
	t.Cleanup(srv.Close)
	t.Setenv("FASTMARK_UPDATE_URL", srv.URL)
}

func withVersion(t *testing.T, v string) {
	old := Version
	Version = v
	t.Cleanup(func() { Version = old })
}

func TestUpdateUpToDate(t *testing.T) {
	t.Setenv("FASTMARK_HOME", t.TempDir())
	latestServer(t, "v0.1.1")
	withVersion(t, "0.1.1")
	var out bytes.Buffer
	if code := Main([]string{"update"}, nil, &out, &out); code != 0 || !strings.Contains(out.String(), "up to date") {
		t.Fatalf("%d %q", code, out.String())
	}
}

func TestUpdateCheckFails(t *testing.T) {
	srv := httptest.NewServer(http.NotFoundHandler())
	defer srv.Close()
	t.Setenv("FASTMARK_UPDATE_URL", srv.URL)
	withVersion(t, "0.1.0")
	var out bytes.Buffer
	if code := Main([]string{"update"}, nil, &out, &out); code != 1 || !strings.Contains(out.String(), "Couldn't check") {
		t.Fatalf("%d %q", code, out.String())
	}
}

func TestUpdateRunsTheVerifiedScript(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the script runner is sh here; install.ps1 is covered by the release check")
	}
	kg, err := exec.LookPath("ssh-keygen")
	if err != nil {
		t.Skip("ssh-keygen not available")
	}
	home := t.TempDir()
	t.Setenv("FASTMARK_HOME", home)
	latestServer(t, "v0.2.0")
	withVersion(t, "0.1.1")

	keys := t.TempDir()
	key := filepath.Join(keys, "k")
	if out, err := exec.Command(kg, "-q", "-t", "ed25519", "-N", "", "-f", key).CombinedOutput(); err != nil {
		t.Skipf("ssh-keygen: %v %s", err, out)
	}
	pub, _ := os.ReadFile(key + ".pub")
	f := strings.Fields(string(pub))
	// The install script records the key next to the binary (here, the test binary).
	allowed := filepath.Join(filepath.Dir(self()), update.AllowedSigners)
	if err := os.WriteFile(allowed, []byte(update.Signer+" "+f[0]+" "+f[1]+"\n"), 0o600); err != nil {
		t.Skip(err)
	}
	t.Cleanup(func() { os.Remove(allowed) })

	rel := t.TempDir()
	script := "printf '%s' \"$FASTMARK_RELEASE_BASE\" > \"$FASTMARK_HOME/ran\"\n"
	os.WriteFile(filepath.Join(rel, "install.sh"), []byte(script), 0o644)
	sum := sha256.Sum256([]byte(script))
	os.WriteFile(filepath.Join(rel, "SHA256SUMS"), []byte(hex.EncodeToString(sum[:])+"  install.sh\n"), 0o644)
	if out, err := exec.Command(kg, "-q", "-Y", "sign", "-f", key, "-n", "file", filepath.Join(rel, "SHA256SUMS")).CombinedOutput(); err != nil {
		t.Skipf("sign: %v %s", err, out)
	}
	srv := httptest.NewServer(http.FileServer(http.Dir(rel)))
	defer srv.Close()
	t.Setenv("FASTMARK_RELEASE_BASE", srv.URL)

	var out bytes.Buffer
	if code := Main([]string{"update"}, nil, &out, &out); code != 0 {
		t.Fatalf("%d %q", code, out.String())
	}
	if got, _ := os.ReadFile(filepath.Join(home, "ran")); string(got) != srv.URL {
		t.Fatalf("script ran with base %q; output %q", got, out.String())
	}

	// A tampered script never runs.
	os.Remove(filepath.Join(home, "ran"))
	os.WriteFile(filepath.Join(rel, "install.sh"), []byte("touch \"$FASTMARK_HOME/ran\"\n"), 0o644)
	out.Reset()
	if code := Main([]string{"update"}, nil, &out, &out); code != 1 || !strings.Contains(out.String(), "checksum mismatch") {
		t.Fatalf("%d %q", code, out.String())
	}
	if _, err := os.Stat(filepath.Join(home, "ran")); err == nil {
		t.Fatal("tampered script ran")
	}
}
