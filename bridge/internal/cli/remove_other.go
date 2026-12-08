//go:build !windows

package cli

import "os"

func removeAll(home, bin string) error { return os.RemoveAll(home) }

// removeLegacy deletes an old install's folder.
func removeLegacy(dir string) error { return os.RemoveAll(dir) }
