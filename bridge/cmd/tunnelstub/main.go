// Command tunnelstub stands in for cloudflared in end-to-end tests: it prints
// the local target as the "public" URL (the bridge accepts loopback URLs only
// when FASTMARK_TUNNEL_STUB=1) and runs until killed.
package main

import (
	"fmt"
	"os"
	"os/signal"
	"syscall"
)

func main() {
	target := ""
	for i, a := range os.Args {
		if a == "--url" && i+1 < len(os.Args) {
			target = os.Args[i+1]
		}
		if a == "--version" {
			fmt.Println("cloudflared version stub")
			return
		}
	}
	if pf := os.Getenv("TUNNELSTUB_PIDFILE"); pf != "" {
		os.WriteFile(pf, []byte(fmt.Sprint(os.Getpid())), 0o600)
	}
	fmt.Fprintf(os.Stderr, "INF |  %s  |\n", target)
	c := make(chan os.Signal, 1)
	signal.Notify(c, os.Interrupt, syscall.SIGTERM)
	<-c
}
