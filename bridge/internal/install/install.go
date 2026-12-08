// Package install writes and removes native messaging host manifests for
// every installed Chromium browser, and finds the extension in profiles.
package install

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// HostName is the native messaging host name.
const HostName = "dev.fastmark.bridge"

// Browser describes where one browser keeps its user data and host manifests.
type Browser struct {
	Name     string
	UserData string // user data directory (profiles live here)
	Manifest string // directory for the manifest file ("" on Windows)
	RegKey   string // Windows: HKCU key path for the host ("" elsewhere)
	Host     string // native host name ("" means HostName)
}

// Env lets tests point everything at a temporary directory.
type Env struct {
	GOOS         string
	Home         string // user home
	LocalAppData string // Windows %LOCALAPPDATA%
}

func DefaultEnv() Env {
	home, _ := os.UserHomeDir()
	return Env{GOOS: runtime.GOOS, Home: home, LocalAppData: os.Getenv("LOCALAPPDATA")}
}

// Browsers lists the supported browsers for the environment's OS.
func Browsers(e Env) []Browser { return browsersFor(e, HostName) }

func browsersFor(e Env, host string) []Browser {
	out := browserList(e, host)
	for i := range out {
		out[i].Host = host
	}
	return out
}

func browserList(e Env, host string) []Browser {
	switch e.GOOS {
	case "darwin":
		as := filepath.Join(e.Home, "Library", "Application Support")
		list := []struct{ name, dir string }{
			{"Chrome", "Google/Chrome"},
			{"Chrome Beta", "Google/Chrome Beta"},
			{"Chromium", "Chromium"},
			{"Edge", "Microsoft Edge"},
			{"Brave", "BraveSoftware/Brave-Browser"},
			{"Vivaldi", "Vivaldi"},
			{"Arc", "Arc/User Data"},
		}
		var out []Browser
		for _, b := range list {
			ud := filepath.Join(as, filepath.FromSlash(b.dir))
			out = append(out, Browser{Name: b.name, UserData: ud, Manifest: filepath.Join(ud, "NativeMessagingHosts")})
		}
		return out
	case "windows":
		list := []struct{ name, data, reg string }{
			{"Chrome", `Google\Chrome\User Data`, `Software\Google\Chrome`},
			{"Chromium", `Chromium\User Data`, `Software\Chromium`},
			{"Edge", `Microsoft\Edge\User Data`, `Software\Microsoft\Edge`},
			{"Brave", `BraveSoftware\Brave-Browser\User Data`, `Software\BraveSoftware\Brave-Browser`},
			{"Vivaldi", `Vivaldi\User Data`, `Software\Vivaldi`},
		}
		var out []Browser
		for _, b := range list {
			out = append(out, Browser{Name: b.name, UserData: filepath.Join(e.LocalAppData, b.data), RegKey: b.reg + `\NativeMessagingHosts\` + host})
		}
		return out
	default:
		cfg := filepath.Join(e.Home, ".config")
		list := []struct{ name, dir string }{
			{"Chrome", "google-chrome"},
			{"Chrome Beta", "google-chrome-beta"},
			{"Chromium", "chromium"},
			{"Edge", "microsoft-edge"},
			{"Brave", "BraveSoftware/Brave-Browser"},
			{"Vivaldi", "vivaldi"},
		}
		var out []Browser
		for _, b := range list {
			ud := filepath.Join(cfg, filepath.FromSlash(b.dir))
			out = append(out, Browser{Name: b.name, UserData: ud, Manifest: filepath.Join(ud, "NativeMessagingHosts")})
		}
		return out
	}
}

// Installed reports whether the browser's user data directory exists.
func (b Browser) Installed() bool {
	st, err := os.Stat(b.UserData)
	return err == nil && st.IsDir()
}

// ManifestPath is where the manifest file goes. On Windows it sits next to
// the binary and the registry points at it.
func (b Browser) ManifestPath(binDir string) string {
	host := b.Host
	if host == "" {
		host = HostName
	}
	if b.RegKey != "" {
		return filepath.Join(binDir, host+".json")
	}
	return filepath.Join(b.Manifest, host+".json")
}

// Manifest is the native messaging host manifest.
type Manifest struct {
	Name           string   `json:"name"`
	Description    string   `json:"description"`
	Path           string   `json:"path"`
	Type           string   `json:"type"`
	AllowedOrigins []string `json:"allowed_origins"`
}

// Origin is the allowed origin for an extension ID.
func Origin(id string) string { return "chrome-extension://" + id + "/" }

// ValidExtensionID checks the 32-letter a–p form Chrome uses.
func ValidExtensionID(id string) bool {
	if len(id) != 32 {
		return false
	}
	for _, c := range id {
		if c < 'a' || c > 'p' {
			return false
		}
	}
	return true
}

func NewManifest(binary, extensionID string) Manifest {
	return Manifest{Name: HostName, Description: "Fastmark bridge", Path: binary, Type: "stdio", AllowedOrigins: []string{Origin(extensionID)}}
}

// Result of installing for one browser.
type Result struct {
	Browser      Browser
	Path         string
	HasExtension bool
	Err          error
}

// Install writes the manifest for every installed browser.
func Install(e Env, binary, extensionID string) ([]Result, error) {
	if !ValidExtensionID(extensionID) {
		return nil, fmt.Errorf("invalid extension id %q", extensionID)
	}
	data, err := json.MarshalIndent(NewManifest(binary, extensionID), "", "  ")
	if err != nil {
		return nil, err
	}
	var out []Result
	for _, b := range Browsers(e) {
		if !b.Installed() {
			continue
		}
		r := Result{Browser: b, Path: b.ManifestPath(filepath.Dir(binary)), HasExtension: HasExtension(b, extensionID)}
		if err := os.MkdirAll(filepath.Dir(r.Path), 0o755); err != nil {
			r.Err = err
		} else if err := os.WriteFile(r.Path, append(data, '\n'), 0o644); err != nil {
			r.Err = err
		} else if b.RegKey != "" {
			r.Err = setRegistry(b.RegKey, r.Path)
		}
		out = append(out, r)
	}
	return out, nil
}

// Uninstall removes manifests (and registry keys) for all browsers.
func Uninstall(e Env, binDir string) []error { return uninstallHost(e, binDir, HostName) }

func uninstallHost(e Env, binDir, host string) []error {
	var errs []error
	for _, b := range browsersFor(e, host) {
		if b.RegKey != "" {
			if err := deleteRegistry(b.RegKey); err != nil {
				errs = append(errs, err)
			}
			continue
		}
		if err := os.Remove(b.ManifestPath(binDir)); err != nil && !errors.Is(err, os.ErrNotExist) {
			errs = append(errs, err)
		}
	}
	return errs
}

// HasExtension looks for <profile>/Extensions/<id>/ in every profile.
func HasExtension(b Browser, id string) bool {
	entries, err := os.ReadDir(b.UserData)
	if err != nil {
		return false
	}
	for _, en := range entries {
		if !en.IsDir() || !(en.Name() == "Default" || strings.HasPrefix(en.Name(), "Profile ")) {
			continue
		}
		if st, err := os.Stat(filepath.Join(b.UserData, en.Name(), "Extensions", id)); err == nil && st.IsDir() {
			return true
		}
	}
	return false
}

// Check describes the manifest state for doctor.
type Check struct {
	Browser Browser
	Path    string
	OK      bool
	Problem string
}

// Inspect validates each installed browser's manifest.
func Inspect(e Env, binary, extensionID string) []Check {
	var out []Check
	for _, b := range Browsers(e) {
		if !b.Installed() {
			continue
		}
		c := Check{Browser: b, Path: b.ManifestPath(filepath.Dir(binary))}
		if b.RegKey != "" {
			if p, err := getRegistry(b.RegKey); err != nil || !SamePath(p, c.Path) {
				c.Problem = "registry key missing or points elsewhere"
				out = append(out, c)
				continue
			}
		}
		raw, err := os.ReadFile(c.Path)
		var m Manifest
		switch {
		case err != nil:
			c.Problem = "manifest missing"
		case json.Unmarshal(raw, &m) != nil:
			c.Problem = "manifest is not valid JSON"
		case m.Name != HostName || m.Type != "stdio":
			c.Problem = "manifest has the wrong name or type"
		case !SamePath(m.Path, binary):
			c.Problem = "manifest points to " + m.Path
		case len(m.AllowedOrigins) != 1 || m.AllowedOrigins[0] != Origin(extensionID):
			c.Problem = "manifest allows the wrong extension"
		default:
			c.OK = true
		}
		out = append(out, c)
	}
	return out
}

func SamePath(a, b string) bool {
	ca, _ := filepath.Abs(a)
	cb, _ := filepath.Abs(b)
	if runtime.GOOS == "windows" {
		return strings.EqualFold(ca, cb)
	}
	return ca == cb
}
