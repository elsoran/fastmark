// "Install the Fastmark bridge" block shared by the welcome page and panel.
import { useState } from "preact/hooks";

export const RELEASES = "https://github.com/elsoran/fastmark/releases/latest/download";

export type OS = "mac" | "windows" | "linux";

export function detectOS(ua = navigator.userAgent, platform = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ?? navigator.platform): OS {
  const p = `${platform} ${ua}`.toLowerCase();
  if (p.includes("win")) return "windows";
  if (p.includes("mac")) return "mac";
  return "linux";
}

export function installCommand(os: OS): string {
  return os === "windows" ? `irm ${RELEASES}/install.ps1 | iex` : `curl -fsSL ${RELEASES}/install.sh | sh`;
}

export function InstallApp() {
  const os = detectOS();
  const cmd = installCommand(os);
  const [copied, setCopied] = useState(false);
  return (
    <div class="card">
      <h2>Install the Fastmark app</h2>
      <div class="small muted">
        Fastmark uses a tiny local Rust app to serve your review session to agents. Run this in {os === "windows" ? "PowerShell" : "your terminal"}:
      </div>
      <div class="prompt" data-testid="install-command">
        {cmd}
      </div>
      <div class="row">
        <button
          class="btn primary"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(cmd);
              setCopied(true);
              setTimeout(() => setCopied(false), 1600);
            } catch {
              /* clipboard unavailable */
            }
          }}
        >
          {copied ? "Copied" : "Copy command"}
        </button>
      </div>
    </div>
  );
}
