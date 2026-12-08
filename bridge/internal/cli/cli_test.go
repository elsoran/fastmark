package cli

import (
	"bytes"
	"strings"
	"testing"
)

func TestHostRejectsWrongExtensionID(t *testing.T) {
	t.Setenv("FASTMARK_HOME", t.TempDir())
	var out, errb bytes.Buffer
	code := Main([]string{"chrome-extension://pppppppppppppppppppppppppppppppp/"}, strings.NewReader(""), &out, &errb)
	if code != 1 || out.Len() != 0 || !strings.Contains(errb.String(), "not the Fastmark extension") {
		t.Fatalf("code %d out %q err %q", code, out.String(), errb.String())
	}
}

func TestStatusWithoutSession(t *testing.T) {
	t.Setenv("FASTMARK_HOME", t.TempDir())
	var out bytes.Buffer
	if code := Main([]string{"status"}, nil, &out, &out); code != 1 || !strings.Contains(out.String(), "No review session") {
		t.Fatalf("%d %q", code, out.String())
	}
	out.Reset()
	if code := Main([]string{"quit"}, nil, &out, &out); code != 0 {
		t.Fatalf("quit %d", code)
	}
}

func TestUninstallNeedsConfirmation(t *testing.T) {
	t.Setenv("FASTMARK_HOME", t.TempDir())
	var out bytes.Buffer
	if code := Main([]string{"uninstall"}, strings.NewReader("n\n"), &out, &out); code != 1 || !strings.Contains(out.String(), "Cancelled") {
		t.Fatalf("%d %q", code, out.String())
	}
}

func TestUnknownCommand(t *testing.T) {
	var out bytes.Buffer
	if code := Main([]string{"frobnicate"}, nil, &out, &out); code != 2 {
		t.Fatal(code)
	}
}
