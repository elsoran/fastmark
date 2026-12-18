// Welcome page (ARCHITECTURE.md: Install, updates and data): checks for the
// Fastmark bridge every 2 seconds and switches to Ready automatically.
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { themeCSS } from "../ui/theme.css";
import { pageCSS } from "../ui/page.css";
import { InstallApp, detectOS } from "../ui/install";
import { HOST_NAME } from "../shared/protocol";

const style = document.createElement("style");
style.textContent =
  themeCSS +
  pageCSS +
  `
  .welcome {
    max-width: 580px;
    width: 100%;
    margin: 56px auto;
    padding: 0 24px 64px;
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    gap: 18px;
  }
  .welcome-hero { display: flex; flex-direction: column; gap: 6px; }
  .welcome-head { display: flex; align-items: center; gap: 10px; }
  .welcome-title { margin: 0; font-size: 21px; font-weight: 600; letter-spacing: -0.025em; }
  .welcome-sub { color: var(--muted); font-size: 13.5px; line-height: 1.5; }
  .welcome-card { padding: 18px; gap: 16px; }
  .ready-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .ready-title { display: flex; align-items: center; gap: 9px; }
  .ready-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--st-resolved-sig);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--st-resolved-sig) 20%, transparent);
  }
  .ver-pill {
    font: 500 11px/1 var(--font-mono);
    color: var(--muted);
    background: var(--bg-deep);
    border: 0.5px solid var(--border);
    padding: 4px 7px;
    border-radius: 999px;
  }
  .shortcut-banner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 11px 13px;
    border-radius: var(--r-md);
    background: var(--bg-deep);
    border: 0.5px solid var(--border);
  }
  .shortcut-banner-label {
    font-size: 12.5px;
    color: var(--muted);
  }
  .shortcut-banner-label strong {
    color: var(--text);
    font-weight: 500;
  }
  .shortcut-keys {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex: none;
    color: var(--faint);
    font-size: 11px;
  }
  .steps {
    display: flex;
    flex-direction: column;
    gap: 11px;
    padding-top: 2px;
  }
  .step { display: flex; gap: 11px; align-items: flex-start; }
  .step-num {
    flex: none;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--bg-layer-2);
    border: 0.5px solid var(--border);
    color: var(--muted);
    font: 600 10.5px/1 var(--font-mono);
    margin-top: 1px;
  }
  .step-body { font-size: 13px; color: var(--muted); line-height: 1.5; }
  .step-body strong { color: var(--text); font-weight: 500; }
  .quick-keys {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px 16px;
    padding-top: 14px;
    border-top: 0.5px solid var(--border-muted);
  }
  .qk {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 12px;
    color: var(--muted);
  }
  .qk kbd { min-width: 20px; text-align: center; }
  @media (max-width: 480px) {
    .shortcut-banner { flex-direction: column; align-items: flex-start; }
    .quick-keys { grid-template-columns: 1fr; }
  }
`;
document.head.append(style);

const QUICK_KEYS: [string, string][] = [
  ["C", "Pin a comment"],
  ["P", "Pick DOM element"],
  ["D", "Draw on the page"],
  ["T", "Edit text inline"],
  ["W", "Viewport width"],
  ["S", "Send drafts"],
  ["M", "Back to Mouse mode"],
  ["?", "All shortcuts"],
];

type Status = "checking" | "missing" | "ready" | "error";
const RETRY_MS = 2000;
const MISSING = /not found|forbidden|Specified native messaging host/i;

export function checkApp(): Promise<{ status: Status; version?: string; error?: string }> {
  return new Promise((resolve) => {
    let port: chrome.runtime.Port;
    let done = false;
    const finish = (r: { status: Status; version?: string; error?: string }) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        port.disconnect();
      } catch {
        /* already closed */
      }
      resolve(r);
    };
    const timer = setTimeout(() => finish({ status: "error", error: "The bridge didn't answer" }), 5000);
    try {
      port = chrome.runtime.connectNative(HOST_NAME);
    } catch (e) {
      finish({ status: "missing", error: String(e) });
      return;
    }
    port.onMessage.addListener((m: { type?: string; payload?: { ok?: boolean; version?: string } }) => {
      if (m.type === "hello" && m.payload?.ok) finish({ status: "ready", version: m.payload.version });
    });
    port.onDisconnect.addListener(() => {
      const err = chrome.runtime.lastError?.message ?? "The bridge closed";
      finish({ status: MISSING.test(err) ? "missing" : "error", error: err });
    });
    port.postMessage({ v: 1, type: "hello", id: "check", payload: { version: chrome.runtime.getManifest().version, check: true } });
  });
}

function Welcome() {
  const [s, setS] = useState<{ status: Status; version?: string; error?: string }>({ status: "checking" });
  const [dark, setDark] = useState(() => matchMedia("(prefers-color-scheme: dark)").matches);
  const isMac = detectOS() === "mac";
  const modKey = isMac ? "Option" : "Alt";

  useEffect(() => {
    const mq = matchMedia("(prefers-color-scheme: dark)");
    const on = () => setDark(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);

  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const run = async () => {
      const r = await checkApp();
      if (stop) return;
      setS(r);
      if (r.status !== "ready") timer = setTimeout(run, RETRY_MS);
    };
    void run();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, []);

  return (
    <div class="fm-page" data-appearance={dark ? "dark" : "light"}>
      <main class="welcome">
        <div class="welcome-hero">
          <div class="welcome-head">
            <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
              <rect x="0.75" y="0.75" width="22.5" height="22.5" rx="5" fill="#161616" stroke="currentColor" stroke-opacity="0.22" stroke-width="1.2" />
              <path d="M6.5 6h11v2.8H9.8v2.5h5.5v2.6H9.8V18H6.5V6z" fill="#f5f5f5" />
              <rect x="14.2" y="14.6" width="3.3" height="3.3" rx="0.6" fill="#5181c7" />
            </svg>
            <h1 class="welcome-title">Fastmark</h1>
          </div>
          <div class="welcome-sub">Mark up any live website and hand the feedback to your coding agent with one link.</div>
        </div>

        {s.status === "checking" && (
          <div class="card welcome-card">
            <span class="onboard-wait">
              <span class="dot" /> Checking for the Fastmark bridge…
            </span>
          </div>
        )}

        {s.status === "missing" && (
          <>
            <InstallApp />
            <div class="onboard-wait" role="status">
              <span class="dot" /> Waiting for the bridge — this page switches to Ready automatically once installed.
            </div>
          </>
        )}

        {s.status === "error" && (
          <div class="card welcome-card" role="status">
            <h2>The Fastmark bridge didn't start</h2>
            <div class="small muted">{s.error}</div>
            <div class="small muted">
              Run <code>fastmark doctor</code> in your terminal for details. Retrying…
            </div>
          </div>
        )}

        {s.status === "ready" && (
          <div class="card welcome-card" data-testid="ready">
            <div class="ready-head">
              <div class="ready-title">
                <span class="ready-dot" />
                <h2>Ready</h2>
              </div>
              {s.version && <span class="ver-pill">v{s.version}</span>}
            </div>

            <div class="shortcut-banner">
              <span class="shortcut-banner-label">
                <strong>Toggle Fastmark</strong> on any tab
              </span>
              <span class="shortcut-keys">
                <kbd>{modKey}</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd>
              </span>
            </div>

            <div class="steps">
              <div class="step">
                <span class="step-num">1</span>
                <div class="step-body">
                  <strong>Open Fastmark</strong> on any webpage by clicking the toolbar icon or pressing{" "}
                  <kbd>{modKey}</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd>.
                </div>
              </div>
              <div class="step">
                <span class="step-num">2</span>
                <div class="step-body">
                  <strong>Connect your agent</strong> — paste the copied prompt into any coding agent, or attach locally with <code>opencode-fastmark</code>.
                </div>
              </div>
              <div class="step">
                <span class="step-num">3</span>
                <div class="step-body">
                  <strong>Mark up and send</strong> — annotate elements, text, or drawings at any viewport width, then press <kbd>S</kbd> to send (or switch to <strong>Live</strong>).
                </div>
              </div>
            </div>

            <div class="quick-keys" aria-label="Quick keyboard shortcuts">
              {QUICK_KEYS.map(([key, label]) => (
                <div class="qk" key={key}>
                  <kbd>{key}</kbd>
                  <span>{label}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

render(<Welcome />, document.getElementById("app")!);
