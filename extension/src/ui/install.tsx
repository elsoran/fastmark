// "Install the Fastmark app" block shared by the welcome page and panel.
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
    <div class="card glass">
      <h2>Install the Fastmark app</h2>
      <div class="small muted">
        Fastmark needs a small app on this computer to hand your feedback to agents. Run this in {os === "windows" ? "PowerShell" : "a terminal"}:
      </div>
      <div class="prompt" data-testid="install-command">{cmd}</div>
      <div class="row">
        <button
          class="btn primary"
          onClick={async () => {
            await navigator.clipboard.writeText(cmd);
            setCopied(true);
          }}
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
    </div>
  );
}
