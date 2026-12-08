// Welcome page (ARCHITECTURE.md: Install, updates and data): checks for the Fastmark app every 2 seconds and
// switches to Ready as soon as it answers. The check doesn't start a session.
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { glassCSS } from "../ui/glass.css";
import { pageCSS } from "../ui/page.css";
import { InstallApp } from "../ui/install";
import { HOST_NAME } from "../shared/protocol";

const style = document.createElement("style");
style.textContent = glassCSS + pageCSS + `
  main { max-width: 620px; margin: 40px auto; padding: 0 20px; display: flex; flex-direction: column; gap: 14px; }
  h1 { margin: 0; font-size: 26px; }
  kbd { font: 12px ui-monospace, monospace; padding: 1px 5px; border-radius: 5px; border: 1px solid var(--edge); }
  ol { margin: 0; padding-left: 20px; line-height: 1.7; }
`;
document.head.append(style);

type Status = "checking" | "missing" | "ready" | "error";
const RETRY_MS = 2000;
const MISSING = /not found|forbidden|Specified native messaging host/i;

/** One check: connect to the app, send a check hello, wait for the reply. */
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
    const timer = setTimeout(() => finish({ status: "error", error: "The app didn't answer" }), 5000);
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
      const err = chrome.runtime.lastError?.message ?? "The app closed";
      finish({ status: MISSING.test(err) ? "missing" : "error", error: err });
    });
    port.postMessage({ v: 1, type: "hello", id: "check", payload: { version: chrome.runtime.getManifest().version, check: true } });
  });
}

function Welcome() {
  const [s, setS] = useState<{ status: Status; version?: string; error?: string }>({ status: "checking" });
  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const run = async () => {
      const r = await checkApp();
      if (stop) return;
      setS(r);
      if (r.status !== "ready") timer = setTimeout(run, RETRY_MS);
    };
    run();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, []);

  return (
    <main>
      <h1>Welcome to Fastmark</h1>
      <div class="muted">Mark up any page and hand the feedback to your coding agent with one link.</div>
      {s.status === "checking" && <div class="card glass muted">Looking for the Fastmark app…</div>}
      {s.status === "missing" && (
        <>
          <InstallApp />
          <div class="small muted" role="status">
            Waiting for the app. This page updates by itself once it's installed.
          </div>
        </>
      )}
      {s.status === "error" && (
        <div class="card glass" role="status">
          <h2>The Fastmark app didn't start</h2>
          <div class="small muted">{s.error}</div>
          <div class="small muted">
            Run <code>fastmark doctor</code> in a terminal for details. Retrying…
          </div>
        </div>
      )}
      {s.status === "ready" && (
        <div class="card glass" data-testid="ready">
          <h2>Ready</h2>
          <div class="small muted">Fastmark app {s.version} is installed.</div>
          <ol>
            <li>
              Open a page and click the Fastmark button, or press <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>G</kbd>.
            </li>
            <li>The agent prompt is copied for you: paste it to your coding agent.</li>
            <li>
              Press <kbd>C</kbd> and click to comment, then <kbd>S</kbd> to send. Press <kbd>?</kbd> for all keys.
            </li>
          </ol>
        </div>
      )}
    </main>
  );
}

render(<Welcome />, document.getElementById("app")!);
