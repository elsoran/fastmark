// Package cli implements the fastmark command: the native host entry point
// plus status, quit, doctor, install and uninstall.
package cli

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"

	"github.com/elsoran/fastmark/bridge/internal/agentapi"
	"github.com/elsoran/fastmark/bridge/internal/host"
	"github.com/elsoran/fastmark/bridge/internal/install"
	"github.com/elsoran/fastmark/bridge/internal/tunnel"
	"github.com/elsoran/fastmark/bridge/internal/update"
)

// Set at build time with -ldflags.
var (
	Version     = "dev"
	ExtensionID = "aflgfjllgfpgcapimgbblemfebaifbfj"
)

// Home returns the data directory.
func Home() string {
	if h := os.Getenv("FASTMARK_HOME"); h != "" {
		return h
	}
	if runtime.GOOS == "windows" {
		return filepath.Join(os.Getenv("LOCALAPPDATA"), "Fastmark")
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".fastmark")
}

func exe() string {
	if runtime.GOOS == "windows" {
		return ".exe"
	}
	return ""
}

func self() string {
	p, err := os.Executable()
	if err != nil {
		return os.Args[0]
	}
	if r, err := filepath.EvalSymlinks(p); err == nil {
		return r
	}
	return p
}

func cloudflared() string {
	if p := os.Getenv("FASTMARK_CLOUDFLARED"); p != "" {
		return p
	}
	return filepath.Join(filepath.Dir(self()), "cloudflared"+exe())
}

func extensionIDs() []string {
	ids := []string{ExtensionID}
	if extra := os.Getenv("FASTMARK_EXTENSION_ID"); extra != "" {
		ids = strings.Split(extra, ",")
	}
	return ids
}

// Main runs the command and returns the exit code.
func Main(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	agentapi.Version = Version
	if len(args) > 0 && strings.HasPrefix(args[0], "chrome-extension://") {
		return runHost(args[0], stdin, stdout, stderr)
	}
	if len(args) == 0 {
		usage(stdout)
		return 0
	}
	switch args[0] {
	case "status":
		return status(stdout, stderr)
	case "quit":
		return quit(stdout, stderr)
	case "doctor":
		return doctor(stdout)
	case "install":
		return installCmd(args[1:], stdout, stderr)
	case "uninstall":
		return uninstall(args[1:], stdin, stdout, stderr)
	case "update":
		return updateCmd(args[1:], stdout, stderr)
	case "version", "--version", "-v":
		fmt.Fprintln(stdout, "fastmark", Version)
		return 0
	case "help", "--help", "-h":
		usage(stdout)
		return 0
	}
	fmt.Fprintf(stderr, "unknown command %q\n\n", args[0])
	usage(stderr)
	return 2
}

func usage(w io.Writer) {
	fmt.Fprint(w, `fastmark: the Fastmark app. The browser extension starts it; you rarely need to.

  fastmark status      show the current review session
  fastmark quit        end the current review session
  fastmark doctor      check the installation
  fastmark update      install the latest release (--prerelease to follow
                        prereleases from now on, --stable to stop)
  fastmark uninstall   remove the app, its data and browser registrations
  fastmark version
`)
}

func runHost(origin string, stdin io.Reader, stdout, stderr io.Writer) int {
	log := slog.New(slog.NewTextHandler(stderr, &slog.HandlerOptions{Level: slog.LevelInfo}))
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	var allowed []string
	for _, id := range extensionIDs() {
		allowed = append(allowed, install.Origin(strings.TrimSpace(id)))
	}
	cfg := host.Config{Home: Home(), Cloudflared: cloudflared(), AllowedOrigins: allowed, Origin: origin,
		In: stdin, Out: stdout, Log: log, Version: Version}
	cfg.CheckUpdate = func(ctx context.Context) *update.Release {
		cleanupOld()
		c := &http.Client{Timeout: 15 * time.Second}
		return update.Check(ctx, c, Home(), Version, time.Now())
	}
	if os.Getenv("FASTMARK_TUNNEL_STUB") == "1" {
		cfg.TunnelPattern = tunnel.StubURL
		cfg.Probe = func(ctx context.Context, base string) error { return nil }
	}
	reason, err := host.Run(ctx, cfg)
	if err != nil {
		log.Error("bridge stopped", "err", err)
		return 1
	}
	log.Info("session ended", "reason", reason)
	return 0
}

func readRuntime() (*host.Runtime, error) {
	raw, err := os.ReadFile(host.RuntimePath(Home()))
	if err != nil {
		return nil, err
	}
	var rt host.Runtime
	if err := json.Unmarshal(raw, &rt); err != nil {
		return nil, err
	}
	return &rt, nil
}

func control(method, path string) (*http.Response, error) {
	rt, err := readRuntime()
	if err != nil {
		return nil, errNoSession
	}
	req, _ := http.NewRequest(method, fmt.Sprintf("http://127.0.0.1:%d%s", rt.ControlPort, path), nil)
	req.Header.Set("Authorization", "Bearer "+rt.Token)
	c := &http.Client{Timeout: 5 * time.Second}
	resp, err := c.Do(req)
	if err != nil {
		return nil, errNoSession
	}
	return resp, nil
}

var errNoSession = errors.New("no session running")

func status(stdout, stderr io.Writer) int {
	resp, err := control("GET", "/status")
	if err != nil {
		fmt.Fprintln(stdout, "No review session is running. Open the Fastmark extension to start one.")
		return 1
	}
	defer resp.Body.Close()
	var st struct {
		State     host.State `json:"state"`
		OpenItems int        `json:"openItems"`
		PID       int        `json:"pid"`
	}
	json.NewDecoder(resp.Body).Decode(&st)
	fmt.Fprintf(stdout, "Session running (pid %d)\n", st.PID)
	if st.State.Link != "" {
		fmt.Fprintf(stdout, "Link:   %s\n", st.State.Link)
	}
	fmt.Fprintf(stdout, "Tunnel: %s\n", st.State.Tunnel)
	if st.State.TunnelError != "" {
		fmt.Fprintf(stdout, "        %s\n", st.State.TunnelError)
	}
	fmt.Fprintf(stdout, "Agent:  %s\n", map[bool]string{true: "connected", false: "not connected yet"}[st.State.AgentConnected])
	fmt.Fprintf(stdout, "Open items: %d\n", st.OpenItems)
	return 0
}

func quit(stdout, stderr io.Writer) int {
	resp, err := control("POST", "/quit")
	if err != nil {
		fmt.Fprintln(stdout, "No review session is running.")
		return 0
	}
	resp.Body.Close()
	fmt.Fprintln(stdout, "Session ended. The link no longer works.")
	return 0
}

func check(w io.Writer, ok bool, label, detail string) bool {
	mark := "ok  "
	if !ok {
		mark = "FAIL"
	}
	if detail != "" {
		label += ": " + detail
	}
	fmt.Fprintf(w, "[%s] %s\n", mark, label)
	return ok
}

func doctor(w io.Writer) int {
	good := true
	bin := self()
	fmt.Fprintf(w, "fastmark %s at %s\n", Version, bin)

	cf := cloudflared()
	out, err := exec.Command(cf, "--version").Output()
	good = check(w, err == nil, "cloudflared", strings.TrimSpace(firstLine(string(out), cf, err))) && good

	home := Home()
	err = os.MkdirAll(home, 0o700)
	if err == nil {
		f, ferr := os.CreateTemp(home, ".doctor")
		if ferr == nil {
			f.Close()
			os.Remove(f.Name())
		}
		err = ferr
	}
	good = check(w, err == nil, "data directory "+home, errText(err)) && good

	checks := install.Inspect(install.DefaultEnv(), bin, ExtensionID)
	if len(checks) == 0 {
		good = check(w, false, "browsers", "no supported browser found") && good
	}
	anyExt := false
	for _, c := range checks {
		good = check(w, c.OK, c.Browser.Name+" registration", c.Problem) && good
		if install.HasExtension(c.Browser, ExtensionID) {
			anyExt = true
		}
	}
	check(w, anyExt, "extension installed in a browser profile", map[bool]string{false: "not found (unpacked extensions are not detected)"}[anyExt])

	if resp, err := control("GET", "/status"); err == nil {
		resp.Body.Close()
		check(w, true, "session", "running (see fastmark status)")
	} else {
		check(w, true, "session", "none running")
	}
	if !good {
		fmt.Fprintln(w, "\nSome checks failed. Reinstalling the app usually fixes registration problems.")
		return 1
	}
	return 0
}

func firstLine(out, path string, err error) string {
	if err != nil {
		return "not runnable at " + path + " (" + err.Error() + ")"
	}
	if i := strings.IndexByte(out, '\n'); i >= 0 {
		return out[:i]
	}
	return out
}

func errText(err error) string {
	if err != nil {
		return err.Error()
	}
	return ""
}

func installCmd(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("install", flag.ContinueOnError)
	fs.SetOutput(stderr)
	id := fs.String("extension-id", ExtensionID, "extension ID to allow")
	zipPath := fs.String("extension-zip", "", "unpack this extension zip into the data directory, for loading unpacked")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if *zipPath != "" {
		dir := install.ExtensionDir(Home())
		if err := install.UnpackExtension(*zipPath, dir); err != nil {
			fmt.Fprintln(stderr, "unpacking the extension:", err)
			return 1
		}
		fmt.Fprintf(stdout, "Extension unpacked to %s\n", dir)
	}
	// Take over an install from before the rename (Glassmark).
	m, errs := install.MigrateLegacy(install.DefaultEnv(), Home())
	for _, err := range errs {
		fmt.Fprintln(stderr, "warning: moving the old Glassmark install:", err)
	}
	if m.Found {
		if !install.SamePath(filepath.Dir(self()), m.Dir) {
			if err := removeLegacy(m.Dir); err != nil {
				fmt.Fprintf(stderr, "warning: could not remove %s: %v\n", m.Dir, err)
			}
		}
		if m.MovedData {
			fmt.Fprintf(stdout, "Moved saved items from %s to %s\n", m.Dir, Home())
		}
		fmt.Fprintf(stdout, "Glassmark is now Fastmark. Remove the old extension and load %s instead.\n", install.ExtensionDir(Home()))
	}
	res, err := install.Install(install.DefaultEnv(), self(), *id)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	if len(res) == 0 {
		fmt.Fprintln(stdout, "No supported browser found (Chrome, Edge, Brave, Chromium, Vivaldi, Arc).")
		return 3
	}
	failed, found := false, false
	for _, r := range res {
		if r.Err != nil {
			failed = true
			fmt.Fprintf(stdout, "%s: could not register (%v)\n", r.Browser.Name, r.Err)
			continue
		}
		fmt.Fprintf(stdout, "%s: registered\n", r.Browser.Name)
		found = found || r.HasExtension
	}
	if failed {
		return 1
	}
	if !found {
		// Exit code 4 tells the install script to open the store page.
		return 4
	}
	return 0
}

func uninstall(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	yes := len(args) > 0 && (args[0] == "--yes" || args[0] == "-y")
	home := Home()
	if !yes {
		fmt.Fprintf(stdout, "This removes the Fastmark app, its browser registrations and all saved items in %s.\nContinue? [y/N] ", home)
		line, _ := bufio.NewReader(stdin).ReadString('\n')
		if a := strings.ToLower(strings.TrimSpace(line)); a != "y" && a != "yes" {
			fmt.Fprintln(stdout, "Cancelled.")
			return 1
		}
	}
	if resp, err := control("POST", "/quit"); err == nil {
		resp.Body.Close()
		time.Sleep(500 * time.Millisecond)
	}
	bin := self()
	for _, err := range install.Uninstall(install.DefaultEnv(), filepath.Dir(bin)) {
		fmt.Fprintln(stderr, "warning:", err)
	}
	// The binary may live inside home (default install); on Windows a running
	// executable can't delete itself, so schedule that last.
	if err := removeAll(home, bin); err != nil {
		fmt.Fprintln(stderr, "warning:", err)
	}
	fmt.Fprintln(stdout, "Fastmark app removed. Remove the browser extension from the browser's extensions page.")
	return 0
}

func updateCmd(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("update", flag.ContinueOnError)
	fs.SetOutput(stderr)
	pre := fs.Bool("prerelease", false, "include prereleases, now and in later updates")
	stable := fs.Bool("stable", false, "only stable releases, now and in later updates")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	home := Home()
	if *pre || *stable {
		if err := update.SetPrerelease(home, *pre && !*stable); err != nil {
			fmt.Fprintln(stderr, err)
			return 1
		}
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	c := &http.Client{Timeout: 2 * time.Minute}
	cleanupOld()
	rel, err := update.Latest(ctx, c, update.Prerelease(home, Version))
	if err != nil {
		fmt.Fprintln(stderr, "Couldn't check for updates:", err)
		return 1
	}
	if !update.Newer(Version, rel.Version) {
		fmt.Fprintf(stdout, "Fastmark %s is up to date.\n", Version)
		return 0
	}
	fmt.Fprintf(stdout, "Updating Fastmark %s to %s...\n", Version, rel.Version)
	tmp, err := os.MkdirTemp("", "fastmark-update-")
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	defer os.RemoveAll(tmp)
	base := update.DownloadBase(rel.Version)
	bin := self()
	script, err := update.Prepare(ctx, c, base, filepath.Join(filepath.Dir(bin), update.AllowedSigners), tmp)
	if err != nil {
		fmt.Fprintln(stderr, "Update stopped:", err)
		return 1
	}
	// The running app and cloudflared hold their files open on Windows.
	if resp, err := control("POST", "/quit"); err == nil {
		resp.Body.Close()
		time.Sleep(500 * time.Millisecond)
	}
	moved := moveAsideSelf(bin)
	cmd := update.Command(ctx, script, base)
	cmd.Stdout, cmd.Stderr = stdout, stderr
	if err := cmd.Run(); err != nil {
		if moved {
			if _, serr := os.Stat(bin); serr != nil {
				os.Rename(bin+".old", bin)
			}
		}
		fmt.Fprintln(stderr, "The install script failed:", err)
		return 1
	}
	fmt.Fprintf(stdout, "Updated to %s.\n", rel.Version)
	if _, err := os.Stat(filepath.Join(install.ExtensionDir(home), "manifest.json")); err == nil {
		fmt.Fprintf(stdout, "If you loaded the extension unpacked from %s, click Reload on Fastmark in your browser's extensions page.\n", install.ExtensionDir(home))
	}
	return 0
}

// moveAsideSelf renames the running executable on Windows, where it can't be
// replaced while it runs. The old copy is removed on a later start.
func moveAsideSelf(bin string) bool {
	if runtime.GOOS != "windows" {
		return false
	}
	os.Remove(bin + ".old")
	return os.Rename(bin, bin+".old") == nil
}

func cleanupOld() {
	if runtime.GOOS == "windows" {
		os.Remove(self() + ".old")
	}
}
