// Asks for the optional debugger permission, which Chrome only grants from a
// click on an extension page. Used for widths below 500 px and Device mode.
import { render } from "preact";
import { themeCSS } from "../ui/theme.css";
import { pageCSS } from "../ui/page.css";

const style = document.createElement("style");
style.textContent = themeCSS + pageCSS;
document.head.append(style);

async function answer(granted: boolean): Promise<void> {
  await chrome.runtime.sendMessage({ t: "permitDone", granted });
  window.close();
}

function Permit() {
  const dark = matchMedia("(prefers-color-scheme: dark)").matches;
  return (
    <div class="fm-page" data-appearance={dark ? "dark" : "light"}>
      <main class="card" style={{ padding: "16px" }}>
        <h2 style={{ fontSize: "15px" }}>Allow viewport emulation</h2>
        <div class="muted small">
          Narrow widths and device emulation use Chrome's page emulation API. Chrome shows a small bar at the top of the tab while emulation is active.
        </div>
        <div class="row end" style={{ marginTop: "4px" }}>
          <button class="btn" onClick={() => answer(false)}>
            Not now
          </button>
          <button
            class="btn primary"
            onClick={async () => {
              const ok = await chrome.permissions.request({ permissions: ["debugger"] }).catch(() => false);
              await answer(ok);
            }}
          >
            Allow
          </button>
        </div>
      </main>
    </div>
  );
}

render(<Permit />, document.getElementById("app")!);
