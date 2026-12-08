package install

import (
	"archive/zip"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
)

// ExtensionDir is where the installer unpacks the extension, so a reviewer
// can load it unpacked once and only click Reload after each update. The
// manifest's key keeps the extension ID the same wherever it is loaded from.
func ExtensionDir(home string) string {
	return filepath.Join(home, "extension")
}

const (
	maxFiles     = 2000
	maxFileBytes = 20 << 20
	maxZipBytes  = 100 << 20
)

// UnpackExtension writes the extension zip's files into dir, in place:
// files are overwritten and files the new version no longer has are removed,
// but dir itself stays, so a browser that loaded it can simply reload.
func UnpackExtension(zipPath, dir string) error {
	zr, err := zip.OpenReader(zipPath)
	if err != nil {
		return err
	}
	defer zr.Close()
	if len(zr.File) > maxFiles {
		return fmt.Errorf("too many files in %s", zipPath)
	}
	hasManifest := false
	keep := map[string]bool{}
	var total int64
	for _, f := range zr.File {
		name, err := cleanName(f.Name)
		if err != nil {
			return err
		}
		if f.FileInfo().IsDir() {
			continue
		}
		if !f.Mode().IsRegular() {
			return fmt.Errorf("unexpected entry %q", f.Name)
		}
		total += int64(f.UncompressedSize64)
		if f.UncompressedSize64 > maxFileBytes || total > maxZipBytes {
			return fmt.Errorf("%q is too large", f.Name)
		}
		if name == "manifest.json" {
			hasManifest = true
		}
		keep[name] = true
	}
	if !hasManifest {
		return errors.New("not an extension: no manifest.json at the top of the zip")
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	for _, f := range zr.File {
		if f.FileInfo().IsDir() {
			continue
		}
		name, _ := cleanName(f.Name)
		if err := writeEntry(f, filepath.Join(dir, filepath.FromSlash(name))); err != nil {
			return err
		}
	}
	return prune(dir, keep)
}

// cleanName rejects absolute paths and anything that leaves the folder.
func cleanName(n string) (string, error) {
	n = strings.ReplaceAll(n, "\\", "/")
	c := path.Clean(n)
	if path.IsAbs(c) || c == ".." || strings.HasPrefix(c, "../") || strings.Contains(c, ":") {
		return "", fmt.Errorf("unsafe path %q in extension zip", n)
	}
	return c, nil
}

func writeEntry(f *zip.File, dst string) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	r, err := f.Open()
	if err != nil {
		return err
	}
	defer r.Close()
	tmp := dst + ".new"
	out, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, io.LimitReader(r, maxFileBytes+1)); err != nil {
		out.Close()
		os.Remove(tmp)
		return err
	}
	if err := out.Close(); err != nil {
		os.Remove(tmp)
		return err
	}
	return os.Rename(tmp, dst)
}

// prune removes files under dir that the new version doesn't have, then empty folders.
func prune(dir string, keep map[string]bool) error {
	var dirs []string
	err := filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(dir, p)
		rel = filepath.ToSlash(rel)
		if rel == "." {
			return nil
		}
		if d.IsDir() {
			dirs = append(dirs, p)
			return nil
		}
		if !keep[rel] {
			return os.Remove(p)
		}
		return nil
	})
	for i := len(dirs) - 1; i >= 0; i-- {
		os.Remove(dirs[i]) // fails, harmlessly, unless empty
	}
	return err
}
