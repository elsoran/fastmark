// Welcome page (ARCHITECTURE.md: Install, updates and data): checks for the
// Fastmark bridge every 2 seconds and switches to Ready automatically.
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { themeCSS } from "../ui/theme.css";
import { pageCSS } from "../ui/page.css";
import { InstallApp } from "../ui/install";
import { HOST_NAME } from "../shared/protocol";

const style = document.createElement("style");
style.textContent =
  themeCSS +
  pageCSS +
  `
  .welcome { max-width: 640px; margin: 48px auto; padding: 0 24px 64px; display: flex; flex-direction: column; gap: 16px; }
  .welcome-head { display: flex; align-items: center; gap: 10px; }
  .welcome-title { margin: 0; font-size: 20px; font-weight: 600; letter-spacing: -0.025em; }
  .welcome-sub { color: var(--muted); font-size: 13.5px; margin-top: 2px; }
  .steps { display: flex; flex-direction: column; gap: 10px; margin-top: 4px; }
  .step { display: flex; gap: 12px; align-items: flex-start; }
  .step-num {
    flex: none; width: 20px; height: 20px; border-radius: 50%;
    display: grid; place-items: center;
    background: var(--bg-layer-2); box-shadow: var(--elev-btn);
    color: var(--muted); font: 500 11px/1 var(--font-mono);
  }
  .step-body { font-size: 13px; color: var(--text); line-height: 1.5; }
  .ready-head { display: flex; align-items: center; gap: 8px; }
  .ready-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--st-resolved-sig); box-shadow: 0 0 0 3px color-mix(in srgb, var(--st-resolved-sig) 20%, transparent); }
`;
document.head.append(style);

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
        <div>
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

        {s.status === "checking" && <div class="card muted">Checking for the Fastmark bridge…</div>}

        {s.status === "missing" && (
          <>
            <InstallApp />
            <div class="small muted" role="status">
              Waiting for the bridge. This page switches to Ready automatically once installed.
            </div>
          </>
        )}

        {s.status === "error" && (
          <div class="card" role="status">
            <h2>The Fastmark bridge didn't start</h2>
            <div class="small muted">{s.error}</div>
            <div class="small muted">
              Run <code>fastmark doctor</code> in your terminal for details. Retrying…
            </div>
          </div>
        )}

        {s.status === "ready" && (
          <div class="card" data-testid="ready">
            <div class="ready-head">
              <span class="ready-dot" />
              <h2>Ready</h2>
              <span class="small faint">v{s.version}</span>
            </div>
            <div class="steps">
              <div class="step">
                <span class="step-num">1</span>
                <div class="step-body">
                  Open any page and click the Fastmark icon, or press <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>G</kbd>.
                </div>
              </div>
              <div class="step">
                <span class="step-num">2</span>
                <div class="step-body">The ephemeral agent prompt is copied automatically — paste it to any coding agent.</div>
              </div>
              <div class="step">
                <span class="step-num">3</span>
                <div class="step-body">
                  Press <kbd>C</kbd> to comment, <kbd>P</kbd> to pick, <kbd>D</kbd> to draw, or <kbd>T</kbd> to edit text, then <kbd>S</kbd> to send. Press <kbd>?</kbd> for all keys.
                </div>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

render(<Welcome />, document.getElementById("app")!);
