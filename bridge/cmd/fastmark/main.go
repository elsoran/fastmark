// Command fastmark is the Fastmark bridge: the native messaging host the
// extension starts, and a small CLI.
package main

import (
	"os"

	"github.com/elsoran/fastmark/bridge/internal/cli"
)

func main() {
	os.Exit(cli.Main(os.Args[1:], os.Stdin, os.Stdout, os.Stderr))
}
