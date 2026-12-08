package install

import (
	"errors"
	"os"
	"path/filepath"
)

// The project was called Glassmark before 0.1.2. These names let a new
// install take over an old one.
const (
	LegacyHostName = "dev.glassmark.bridge"
	legacyDB       = "glassmark.db"
	newDB          = "fastmark.db"
)

// LegacyHome is where an old (Glassmark) install kept its app and data.
func LegacyHome(e Env) string {
	if e.GOOS == "windows" {
		return filepath.Join(e.LocalAppData, "Glassmark")
	}
	return filepath.Join(e.Home, ".glassmark")
}

// Migration says what MigrateLegacy found and did.
type Migration struct {
	Found     bool   // an old data directory was there
	Dir       string // the old data directory, to delete once the caller is done
	MovedData bool   // saved items and settings were moved into the new home
}

// MigrateLegacy moves an old install's saved items, screenshots and update
// channel into home (unless home already has its own), and removes the old
// native host registrations from every browser. It does not delete the old
// directory: on Windows a running old binary may still hold it.
func MigrateLegacy(e Env, home string) (Migration, []error) {
	m := Migration{Dir: LegacyHome(e)}
	errs := uninstallHost(e, m.Dir, LegacyHostName)
	if SamePath(m.Dir, home) {
		return m, errs
	}
	if st, err := os.Stat(m.Dir); err != nil || !st.IsDir() {
		return m, errs
	}
	m.Found = true
	if err := os.MkdirAll(home, 0o700); err != nil {
		return m, append(errs, err)
	}
	if !exists(filepath.Join(home, newDB)) && exists(filepath.Join(m.Dir, legacyDB)) {
		for _, suffix := range []string{"", "-wal", "-shm"} {
			if err := move(filepath.Join(m.Dir, legacyDB+suffix), filepath.Join(home, newDB+suffix)); err != nil {
				errs = append(errs, err)
			}
		}
		if err := move(filepath.Join(m.Dir, "blobs"), filepath.Join(home, "blobs")); err != nil {
			errs = append(errs, err)
		}
		m.MovedData = true
	}
	for _, name := range []string{"update-channel"} {
		if !exists(filepath.Join(home, name)) {
			if err := move(filepath.Join(m.Dir, name), filepath.Join(home, name)); err != nil {
				errs = append(errs, err)
			}
		}
	}
	return m, errs
}

func exists(p string) bool {
	_, err := os.Lstat(p)
	return err == nil
}

// move renames src to dst; a missing src is fine, and an empty dst directory
// (made by a first run) is replaced.
func move(src, dst string) error {
	if !exists(src) {
		return nil
	}
	if entries, err := os.ReadDir(dst); err == nil && len(entries) == 0 {
		os.Remove(dst)
	}
	if err := os.Rename(src, dst); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}
