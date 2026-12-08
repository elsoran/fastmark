package cli

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
)

// removeAll deletes home; a running .exe can't delete itself on Windows, so a
// detached cmd waits for this process to exit and then removes what's left.
func removeAll(home, bin string) error {
	err := os.RemoveAll(home)
	if err == nil {
		return nil
	}
	if strings.HasPrefix(strings.ToLower(filepath.Clean(bin)), strings.ToLower(filepath.Clean(home))) {
		cmd := exec.Command("cmd", "/C", "ping -n 3 127.0.0.1 >NUL & rmdir /S /Q \""+home+"\"")
		cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x00000008} // DETACHED_PROCESS
		return cmd.Start()
	}
	return err
}
