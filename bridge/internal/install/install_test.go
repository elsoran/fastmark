package install

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

const extID = "abcdefghijklmnopabcdefghijklmnop"

func TestInstallWritesOnlyForInstalledBrowsers(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("registry path covered by e2e on Windows")
	}
	for _, goos := range []string{"linux", "darwin"} {
		t.Run(goos, func(t *testing.T) {
			home := t.TempDir()
			e := Env{GOOS: goos, Home: home}
			bs := Browsers(e)
			chrome, brave := bs[0], bs[4]
			os.MkdirAll(filepath.Join(chrome.UserData, "Default", "Extensions", extID), 0o755)
			os.MkdirAll(filepath.Join(brave.UserData, "Profile 2"), 0o755)
			bin := filepath.Join(home, ".fastmark", "bin", "fastmark")
			res, err := Install(e, bin, extID)
			if err != nil {
				t.Fatal(err)
			}
			if len(res) != 2 {
				t.Fatalf("results %d", len(res))
			}
			if !res[0].HasExtension || res[1].HasExtension {
				t.Fatalf("extension detection %+v", res)
			}
			var m Manifest
			raw, _ := os.ReadFile(res[0].Path)
			json.Unmarshal(raw, &m)
			if m.Name != HostName || m.Path != bin || len(m.AllowedOrigins) != 1 || m.AllowedOrigins[0] != "chrome-extension://"+extID+"/" {
				t.Fatalf("manifest %+v", m)
			}
			for _, c := range Inspect(e, bin, extID) {
				if !c.OK {
					t.Fatalf("inspect %s: %s", c.Browser.Name, c.Problem)
				}
			}
			// A manifest that allows another extension is flagged.
			bad := NewManifest(bin, "pppppppppppppppppppppppppppppppp")
			raw, _ = json.Marshal(bad)
			os.WriteFile(res[0].Path, raw, 0o644)
			if c := Inspect(e, bin, extID)[0]; c.OK || c.Problem != "manifest allows the wrong extension" {
				t.Fatalf("want wrong-extension problem, got %+v", c)
			}
			Uninstall(e, filepath.Dir(bin))
			if _, err := os.Stat(res[0].Path); !os.IsNotExist(err) {
				t.Fatal("manifest not removed")
			}
		})
	}
}

func TestRejectsBadExtensionID(t *testing.T) {
	for _, id := range []string{"", "short", "ABCDEFGHIJKLMNOPABCDEFGHIJKLMNOP", "qbcdefghijklmnopabcdefghijklmnop"} {
		if _, err := Install(Env{GOOS: "linux", Home: t.TempDir()}, "/x", id); err == nil {
			t.Errorf("accepted %q", id)
		}
	}
}

func TestWindowsLayout(t *testing.T) {
	bs := Browsers(Env{GOOS: "windows", LocalAppData: `C:\Users\u\AppData\Local`})
	if bs[0].RegKey != `Software\Google\Chrome\NativeMessagingHosts\dev.fastmark.bridge` {
		t.Fatal(bs[0].RegKey)
	}
}
