package install

import (
	"os"
	"path/filepath"
	"testing"
)

func TestMigrateLegacy(t *testing.T) {
	root := t.TempDir()
	e := Env{GOOS: "linux", Home: root}
	old := LegacyHome(e)
	home := filepath.Join(root, ".fastmark")
	write := func(p, s string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(s), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write(filepath.Join(old, "glassmark.db"), "db")
	write(filepath.Join(old, "glassmark.db-wal"), "wal")
	write(filepath.Join(old, "blobs", "a.png"), "png")
	write(filepath.Join(old, "update-channel"), "prerelease\n")
	write(filepath.Join(old, "glassmark"), "old binary")
	chrome := filepath.Join(root, ".config", "google-chrome", "NativeMessagingHosts")
	write(filepath.Join(chrome, LegacyHostName+".json"), "{}")
	write(filepath.Join(chrome, HostName+".json"), "{}")
	if err := os.MkdirAll(filepath.Join(home, "blobs"), 0o700); err != nil {
		t.Fatal(err)
	}

	m, errs := MigrateLegacy(e, home)
	if len(errs) > 0 {
		t.Fatal(errs)
	}
	if !m.Found || !m.MovedData || m.Dir != old {
		t.Fatalf("migration = %+v", m)
	}
	for p, want := range map[string]string{
		"fastmark.db":     "db",
		"fastmark.db-wal": "wal",
		"blobs/a.png":     "png",
		"update-channel":  "prerelease\n",
	} {
		got, err := os.ReadFile(filepath.Join(home, p))
		if err != nil || string(got) != want {
			t.Errorf("%s = %q, %v; want %q", p, got, err, want)
		}
	}
	if exists(filepath.Join(chrome, LegacyHostName+".json")) {
		t.Error("old host manifest left behind")
	}
	if !exists(filepath.Join(chrome, HostName+".json")) {
		t.Error("new host manifest removed")
	}

	// A second run (or a home with its own data) moves nothing.
	write(filepath.Join(old, "glassmark.db"), "other")
	m, _ = MigrateLegacy(e, home)
	if m.MovedData {
		t.Error("moved data over an existing store")
	}
	if got, _ := os.ReadFile(filepath.Join(home, "fastmark.db")); string(got) != "db" {
		t.Errorf("store overwritten: %q", got)
	}
}

func TestMigrateLegacyNone(t *testing.T) {
	root := t.TempDir()
	m, errs := MigrateLegacy(Env{GOOS: "linux", Home: root}, filepath.Join(root, ".fastmark"))
	if m.Found || len(errs) > 0 {
		t.Fatalf("migration = %+v, %v", m, errs)
	}
}
