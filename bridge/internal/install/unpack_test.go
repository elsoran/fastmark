package install

import (
	"archive/zip"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeZip(t *testing.T, files map[string]string) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "ext.zip")
	f, err := os.Create(p)
	if err != nil {
		t.Fatal(err)
	}
	zw := zip.NewWriter(f)
	for name, body := range files {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		w.Write([]byte(body))
	}
	zw.Close()
	f.Close()
	return p
}

func TestUnpackExtensionInPlace(t *testing.T) {
	dir := ExtensionDir(t.TempDir())
	if err := UnpackExtension(writeZip(t, map[string]string{"manifest.json": "{\"version\":\"1\"}", "old/a.js": "a", "b.js": "b"}), dir); err != nil {
		t.Fatal(err)
	}
	if err := UnpackExtension(writeZip(t, map[string]string{"manifest.json": "{\"version\":\"2\"}", "b.js": "b2", "new/c.js": "c"}), dir); err != nil {
		t.Fatal(err)
	}
	read := func(n string) string {
		raw, err := os.ReadFile(filepath.Join(dir, filepath.FromSlash(n)))
		if err != nil {
			return "<missing>"
		}
		return string(raw)
	}
	if got := read("manifest.json"); !strings.Contains(got, "2") {
		t.Fatalf("manifest not replaced: %q", got)
	}
	if read("b.js") != "b2" || read("new/c.js") != "c" {
		t.Fatal("new files not written")
	}
	if read("old/a.js") != "<missing>" {
		t.Fatal("stale file kept")
	}
	if _, err := os.Stat(filepath.Join(dir, "old")); err == nil {
		t.Fatal("empty folder kept")
	}
}

func TestUnpackExtensionRejectsBadZips(t *testing.T) {
	for name, files := range map[string]map[string]string{
		"escape":      {"manifest.json": "{}", "../evil.js": "x"},
		"absolute":    {"manifest.json": "{}", "/evil.js": "x"},
		"drive":       {"manifest.json": "{}", "C:/evil.js": "x"},
		"no manifest": {"a.js": "x"},
	} {
		dir := ExtensionDir(t.TempDir())
		if err := UnpackExtension(writeZip(t, files), dir); err == nil {
			t.Errorf("%s: accepted", name)
		}
		if _, err := os.Stat(filepath.Join(filepath.Dir(dir), "evil.js")); err == nil {
			t.Errorf("%s: wrote outside the folder", name)
		}
	}
}
