package update

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestNewer(t *testing.T) {
	for _, c := range []struct {
		cur, cand string
		want      bool
	}{
		{"0.1.0", "0.1.1", true},
		{"0.1.1", "v0.2.0", true},
		{"0.9.9", "1.0.0", true},
		{"0.1.10", "0.1.9", false},
		{"0.1.1", "0.1.1", false},
		{"dev", "9.9.9", false},
		{"0.1.0", "nightly", false},
		{"0.1.0", "0.2", false},
		{"0.1.1", "0.1.2-rc.1", true},
		{"0.1.2-rc.1", "0.1.2-rc.2", true},
		{"0.1.2-rc.2", "0.1.2-rc.10", true},
		{"0.1.2-rc.2", "0.1.2", true},
		{"0.1.2", "0.1.2-rc.3", false},
		{"0.1.2-rc.1", "0.1.2-rc.1", false},
		{"0.1.2-beta", "0.1.2-rc", true},
		{"0.1.2-1", "0.1.2-rc", true},
		{"0.1.0", "0.1.2-", false},
	} {
		if got := Newer(c.cur, c.cand); got != c.want {
			t.Errorf("Newer(%q, %q) = %v", c.cur, c.cand, got)
		}
	}
}

func releaseServer(t *testing.T, tag string, hits *int32) *httptest.Server {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(hits, 1)
		fmt.Fprintf(w, `{"tag_name":%q,"html_url":"https://example.com/releases/%s"}`, tag, tag)
	}))
	t.Cleanup(srv.Close)
	t.Setenv("GLASSMARK_UPDATE_URL", srv.URL)
	t.Setenv("GLASSMARK_NO_UPDATE_CHECK", "")
	return srv
}

func TestCheckCachesForADay(t *testing.T) {
	var hits int32
	releaseServer(t, "v0.2.0", &hits)
	home := t.TempDir()
	now := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	rel := Check(context.Background(), http.DefaultClient, home, "0.1.1", now)
	if rel == nil || rel.Version != "0.2.0" || rel.URL != "https://example.com/releases/v0.2.0" {
		t.Fatalf("got %+v", rel)
	}
	if Check(context.Background(), http.DefaultClient, home, "0.1.1", now.Add(time.Hour)) == nil || hits != 1 {
		t.Fatalf("second check within a day: hits %d", hits)
	}
	if Check(context.Background(), http.DefaultClient, home, "0.2.0", now.Add(time.Hour)) != nil {
		t.Fatal("same version reported as an update")
	}
	Check(context.Background(), http.DefaultClient, home, "0.1.1", now.Add(25*time.Hour))
	if hits != 2 {
		t.Fatalf("check after a day: hits %d", hits)
	}
}

func TestCheckDisabled(t *testing.T) {
	var hits int32
	releaseServer(t, "v0.2.0", &hits)
	if Check(context.Background(), http.DefaultClient, t.TempDir(), "dev", time.Now()) != nil {
		t.Fatal("dev build checked")
	}
	t.Setenv("GLASSMARK_NO_UPDATE_CHECK", "1")
	if Check(context.Background(), http.DefaultClient, t.TempDir(), "0.1.0", time.Now()) != nil || hits != 0 {
		t.Fatal("check ran while disabled")
	}
}

func TestCheckFailureIsQuiet(t *testing.T) {
	srv := httptest.NewServer(http.NotFoundHandler())
	defer srv.Close()
	t.Setenv("GLASSMARK_UPDATE_URL", srv.URL)
	if Check(context.Background(), http.DefaultClient, t.TempDir(), "0.1.0", time.Now()) != nil {
		t.Fatal("expected nil")
	}
}

// signedRelease writes a release folder whose SHA256SUMS is signed by a fresh key.
func signedRelease(t *testing.T, script string) (dir, allowed string) {
	t.Helper()
	kg, err := exec.LookPath("ssh-keygen")
	if err != nil {
		t.Skip("ssh-keygen not available")
	}
	keys := t.TempDir()
	key := filepath.Join(keys, "release_key")
	if out, err := exec.Command(kg, "-q", "-t", "ed25519", "-N", "", "-C", Signer, "-f", key).CombinedOutput(); err != nil {
		t.Skipf("ssh-keygen: %v %s", err, out)
	}
	pub, _ := os.ReadFile(key + ".pub")
	f := strings.Fields(string(pub))
	allowed = filepath.Join(keys, AllowedSigners)
	os.WriteFile(allowed, []byte(Signer+" "+f[0]+" "+f[1]+"\n"), 0o600)

	dir = t.TempDir()
	os.WriteFile(filepath.Join(dir, ScriptName()), []byte(script), 0o644)
	sum := sha256.Sum256([]byte(script))
	os.WriteFile(filepath.Join(dir, "SHA256SUMS"), []byte(hex.EncodeToString(sum[:])+"  "+ScriptName()+"\n"), 0o644)
	if out, err := exec.Command(kg, "-q", "-Y", "sign", "-f", key, "-n", "file", filepath.Join(dir, "SHA256SUMS")).CombinedOutput(); err != nil {
		t.Skipf("ssh-keygen sign: %v %s", err, out)
	}
	return dir, allowed
}

func TestPrepareVerifiesTheScript(t *testing.T) {
	dir, allowed := signedRelease(t, "echo hello\n")
	srv := httptest.NewServer(http.FileServer(http.Dir(dir)))
	defer srv.Close()
	ctx := context.Background()

	script, err := Prepare(ctx, http.DefaultClient, srv.URL, allowed, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if raw, _ := os.ReadFile(script); string(raw) != "echo hello\n" {
		t.Fatalf("script %q", raw)
	}

	// A local folder works as the base too.
	if _, err := Prepare(ctx, http.DefaultClient, dir, allowed, t.TempDir()); err != nil {
		t.Fatal(err)
	}

	// A changed script fails its checksum.
	os.WriteFile(filepath.Join(dir, ScriptName()), []byte("echo evil\n"), 0o644)
	if _, err := Prepare(ctx, http.DefaultClient, srv.URL, allowed, t.TempDir()); err == nil || !strings.Contains(err.Error(), "checksum mismatch") {
		t.Fatalf("tampered script: %v", err)
	}

	// A changed SHA256SUMS fails the signature.
	os.WriteFile(filepath.Join(dir, "SHA256SUMS"), []byte("00  "+ScriptName()+"\n"), 0o644)
	if _, err := Prepare(ctx, http.DefaultClient, srv.URL, allowed, t.TempDir()); err == nil || !strings.Contains(err.Error(), "signature") {
		t.Fatalf("tampered sums: %v", err)
	}

	// Without a recorded release key nothing runs.
	if _, err := Prepare(ctx, http.DefaultClient, srv.URL, filepath.Join(t.TempDir(), AllowedSigners), t.TempDir()); err == nil || !strings.Contains(err.Error(), "no release key") {
		t.Fatalf("missing key: %v", err)
	}
}

func TestLatestPrerelease(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`[{"tag_name":"v0.1.2-rc.2","html_url":"https://example.com/rc2"},
			{"tag_name":"v0.1.3-rc.1","html_url":"https://example.com/draft","draft":true},
			{"tag_name":"v0.1.1","html_url":"https://example.com/011"},
			{"tag_name":"v0.1.2-rc.10","html_url":"https://example.com/rc10"},
			{"tag_name":"nightly","html_url":"https://example.com/n"}]`))
	}))
	defer srv.Close()
	t.Setenv("GLASSMARK_RELEASES_URL", srv.URL)
	rel, err := Latest(context.Background(), srv.Client(), true)
	if err != nil || rel.Version != "0.1.2-rc.10" {
		t.Fatalf("%+v %v", rel, err)
	}
}

func TestPrereleaseChannel(t *testing.T) {
	home := t.TempDir()
	if Prerelease(home, "0.1.1") || !Prerelease(home, "0.1.2-rc.1") {
		t.Fatal("default should follow the running version")
	}
	if err := SetPrerelease(home, true); err != nil {
		t.Fatal(err)
	}
	if !Prerelease(home, "0.1.1") {
		t.Fatal("--prerelease not remembered")
	}
	SetPrerelease(home, false)
	if Prerelease(home, "0.1.2-rc.1") {
		t.Fatal("--stable not remembered")
	}
}
