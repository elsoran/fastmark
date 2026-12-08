//go:build !windows

package cli

import "os"

func removeAll(home, bin string) error { return os.RemoveAll(home) }
