// Panel: session and agent prompt, Batch/Live, marks for the current site; ☰ menu with Turn off, site options, shortcuts, settings.
// Shown in the overlay's slide-over (framed, see ../shared/panel.ts) or as a tab (?tab=<id>).
import { render } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { glassCSS } from "../ui/glass.css";
import { pageCSS } from "../ui/page.css";
import { InstallApp } from "../ui/install";
import { STATUS_LABEL, sortForList, tone, type Item } from "../shared/item";
import type { Broadcast, PanelMessage, Request, Snapshot } from "../shared/messages";
import { errorCaptureOn, screenshotsOn, withDefaults, type Settings } from "../shared/settings";
import { HELP } from "../shared/help";
import { panelParams } from "../shared/panel";

const style = document.createElement("style");
style.textContent = glassCSS + pageCSS;
document.head.append(style);

const rpc = <T,>(r: Request) => chrome.runtime.sendMessage(r) as Promise<T>;

const params = panelParams(location, window.top !== window);
/** Opened as a tab to ask for "Always on": start with the menu and This site open. */
const askSite = new URLSearchParams(location.search).get("menu") === "site";

/** Close the slide-over this panel is framed in. */
function closePanel(): void {
  if (params.framed && params.tabId !== null) chrome.tabs.sendMessage(params.tabId, { t: "panel", open: false } satisfies PanelMessage).catch(() => {});
}

type Filter = "open" | "needs" | "resolved" | "all";
const FILTERS: [Filter, string][] = [
  ["open", "Open"],
  ["needs", "Needs answer"],
  ["resolved", "Resolved"],
  ["all", "All"],
];

export function filterItems(items: Item[], f: Filter): Item[] {
  const keep = (i: Item) => {
    switch (f) {
      case "open":
        return ["draft", "sent", "claimed", "needs_input", "reopened"].includes(i.status);
      case "needs":
        return i.status === "needs_input";
      case "resolved":
        return i.status === "resolved";
      default:
        return i.status !== "accepted";
    }
  };
  return sortForList(items.filter(keep));
}

function useActiveTab(): chrome.tabs.Tab | null {
  const [tab, setTab] = useState<chrome.tabs.Tab | null>(null);
  useEffect(() => {
    // ?tab=<id> pins the panel to a tab (always, when framed in the slide-over).
    const pinned = params.tabId;
    const refresh = () =>
      pinned
        ? chrome.tabs.get(pinned).then(setTab, () => setTab(null))
        : chrome.tabs.query({ active: true, currentWindow: true }).then(([t]) => setTab(t ?? null));
    refresh();
    chrome.tabs.onActivated.addListener(refresh);
    const onUpd = (_id: number, info: chrome.tabs.OnUpdatedInfo) => info.url && refresh();
    chrome.tabs.onUpdated.addListener(onUpd);
    return () => {
      chrome.tabs.onActivated.removeListener(refresh);
      chrome.tabs.onUpdated.removeListener(onUpd);
    };
  }, []);
  return tab;
}

function originOf(url?: string): string | null {
  try {
    const u = new URL(url ?? "");
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : null;
  } catch {
    return null;
  }
}

function Panel() {
  const [snap, setSnap] = useState<Snapshot>({ app: "unknown", session: null, settings: withDefaults(undefined) });
  const [items, setItems] = useState<Item[]>([]);
  const [filter, setFilter] = useState<Filter>("open");
  const [menuOpen, setMenuOpen] = useState(askSite);
  const headRef = useRef<HTMLDivElement>(null);
  const tab = useActiveTab();
  const site = originOf(tab?.url);

  useEffect(() => {
    if (!menuOpen) return;
    // Esc and a click outside close the menu first, before Esc can close the panel.
    escapeHandler = () => (setMenuOpen(false), true);
    const outside = (e: PointerEvent) => headRef.current && !e.composedPath().includes(headRef.current) && setMenuOpen(false);
    addEventListener("pointerdown", outside);
    return () => {
      escapeHandler = null;
      removeEventListener("pointerdown", outside);
    };
  }, [menuOpen]);

  useEffect(() => {
    // Opening the panel connects to the app (and so starts a session).
    const port = chrome.runtime.connect({ name: "panel" });
    port.onMessage.addListener((m: Broadcast) => m.t === "state" && setSnap(m.snapshot));
    const onMsg = (m: Broadcast) => {
      if (m.t === "state") setSnap(m.snapshot);
      if (m.t === "item") setItems((xs) => [...xs.filter((x) => x.id !== m.item.id), ...(m.item.status === "accepted" ? [] : [m.item])]);
    };
    chrome.runtime.onMessage.addListener(onMsg);
    return () => {
      chrome.runtime.onMessage.removeListener(onMsg);
      port.disconnect();
    };
  }, []);
  useEffect(() => {
    rpc<Item[]>({ t: "items" }).then((xs) => setItems(xs ?? []));
  }, [snap.session?.sessionId]);

  const s = snap.settings;
  const dark = s.appearance === "dark" || (s.appearance === "auto" && matchMedia("(prefers-color-scheme: dark)").matches);
  const siteItems = site ? items.filter((i) => i.site === site) : [];
  const shown = filterItems(siteItems, filter);
  const setSettings = (patch: Partial<Settings>) => rpc({ t: "setSettings", patch });

  return (
    <div class="gm-page" data-appearance={dark ? "dark" : "light"} data-theme={s.theme} style={{ "--accent": s.accent }}>
      <div class="panel-head" ref={headRef}>
        <div class="row between">
          <span class="row">
            <button
              class="btn menu-btn"
              aria-label="Menu"
              aria-haspopup="true"
              aria-expanded={menuOpen}
              aria-controls="gm-menu"
              title="Menu"
              onClick={() => setMenuOpen((o) => !o)}
            >
              ☰
            </button>
            <strong>Glassmark</strong>
          </span>
          {params.framed && (
            <button class="btn" aria-label="Close panel" title="Close (Esc)" onClick={closePanel}>
              ✕
            </button>
          )}
        </div>
        {menuOpen && (
          <div class="menu card" id="gm-menu" data-testid="panel-menu">
            {params.framed && params.tabId !== null && (
              <button class="btn" title="Turn Glassmark off on this tab (Alt+Shift+G)" onClick={() => rpc({ t: "disarmTab", tabId: params.tabId! })}>
                Turn off
              </button>
            )}
            {site && <SiteSettings site={site} settings={s} />}
            <Shortcuts />
            <GeneralSettings settings={s} />
          </div>
        )}
      </div>
      <div class="row between">
        <div class="seg glass" role="radiogroup" aria-label="Send mode">
          <button class="btn" aria-pressed={s.sendMode === "batch"} onClick={() => setSettings({ sendMode: "batch" })}>
            Batch
          </button>
          <button class="btn" aria-pressed={s.sendMode === "live"} onClick={() => setSettings({ sendMode: "live" })}>
            Live
          </button>
        </div>
        {siteItems.some((i) => i.status === "draft") && (
          <button class="btn primary" onClick={() => rpc({ t: "send", site: site ?? undefined })}>
            Send drafts
          </button>
        )}
      </div>

      {snap.app === "missing" ? <InstallApp /> : <SessionCard snap={snap} />}

      {site ? (
        <>
          <div class="row between">
            <strong>Marks on {new URL(site).host}</strong>
            {tab?.id !== undefined && !params.framed && (
              <button class="btn" onClick={() => rpc({ t: "armTab", tabId: tab.id! })}>
                Arm this tab
              </button>
            )}
          </div>
          <div class="seg glass" role="tablist">
            {FILTERS.map(([f, label]) => (
              <button class="btn" role="tab" aria-pressed={filter === f} onClick={() => setFilter(f)}>
                {label}
                {f === "needs" && siteItems.some((i) => i.status === "needs_input") ? ` ${siteItems.filter((i) => i.status === "needs_input").length}` : ""}
              </button>
            ))}
          </div>
          <div class="list">
            {shown.length === 0 && <div class="muted small">No marks yet</div>}
            {shown.map((it) => (
              <ItemCard key={it.id} item={it} tabId={tab?.id} />
            ))}
          </div>
        </>
      ) : (
        <div class="muted small">No website open</div>
      )}
    </div>
  );
}

function SessionCard({ snap }: { snap: Snapshot }) {
  const se = snap.session;
  const [copied, setCopied] = useState(false);
  const live = se && !se.ended;
  return (
    <div class="card glass" data-testid="session-card">
      <div class="row between">
        <h2>Review session</h2>
        {live && (
          <button class="btn" onClick={() => rpc({ t: "endSession" })} title="Alt+Shift+Q">
            End session
          </button>
        )}
      </div>
      {!se && snap.app === "connecting" && <div class="muted">Starting…</div>}
      {snap.app === "error" && <div class="muted">The app reported an error: {snap.appError}</div>}
      {se?.ended && (
        <div class="row between">
          <span class="muted">Session ended{se.reason ? ` (${se.reason})` : ""}</span>
          <button class="btn primary" onClick={() => rpc({ t: "connect" })}>
            New session
          </button>
        </div>
      )}
      {live && se.tunnel === "starting" && <div class="muted">Opening the link…</div>}
      {live && se.tunnel === "down" && <div class="muted">{se.tunnelError?.startsWith("gave up") ? `The link couldn't be opened: ${se.tunnelError}` : `Reconnecting… ${se.tunnelError ?? ""}`}</div>}
      {live && se.link && (
        <>
          <div class="prompt" data-testid="agent-prompt">{se.prompt}</div>
          <div class="row">
            <button
              class="btn primary"
              onClick={async () => {
                // The page's permissions policy can block the clipboard in a frame; then copy via the service worker.
                const ok = await navigator.clipboard.writeText(se.prompt).then(
                  () => true,
                  () => rpc<{ ok: boolean }>({ t: "copyPrompt" }).then((r) => !!r?.ok),
                );
                if (!ok) return;
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
            >
              {copied ? "Copied" : "Copy agent prompt"}
            </button>
            <span class="small" data-testid="agent-status">
              {se.agentConnected ? "Agent connected" : "Waiting for agent"}
            </span>
          </div>
          <div class="small muted">
            {se.localOnly
              ? "Local only: agents on this computer only."
              : "Public but unguessable link through Cloudflare. It stops working when the session ends."}
          </div>
        </>
      )}
      {se?.update && (
        <div class="small muted" data-testid="update-notice">
          Glassmark {se.update.version} is available: run <code>glassmark update</code>.{" "}
          <a href={se.update.url} target="_blank" rel="noreferrer">
            What's new
          </a>
        </div>
      )}
    </div>
  );
}

function ItemCard({ item, tabId }: { item: Item; tabId?: number }) {
  const [reopen, setReopen] = useState(false);
  const reply = useRef<HTMLTextAreaElement>(null);
  const note = useRef<HTMLTextAreaElement>(null);
  const send = async () => {
    const body = reply.current?.value.trim();
    if (!body) return;
    await rpc({ t: "reply", id: item.id, body });
    if (reply.current) reply.current.value = "";
  };
  return (
    <div class={`card glass item tone-${tone(item.status)}`} data-item={item.id} onClick={() => tabId !== undefined && rpc({ t: "focusItem", tabId, id: item.id })}>
      <div class="row between small">
        <span class="row">
          <span class="dot" /> {item.status === "claimed" ? "Agent working" : STATUS_LABEL[item.status]}
        </span>
        <span class="muted">
          {item.kind}
          {" "}· {new URL(item.url).pathname}
        </span>
      </div>
      <div class="comment">{item.comment}</div>
      {item.thread.length > 0 && (
        <div class="thread">
          {item.thread.map((m) => (
            <div class={`msg ${m.author}`}>
              <div class="small muted">{m.author === "agent" ? (m.kind === "question" ? "Agent asks" : "Agent") : "You"}</div>
              {m.body}
              {m.choices && item.status === "needs_input" && (
                <div class="row">
                  {m.choices.map((c) => (
                    <button class="btn" onClick={(e) => { e.stopPropagation(); rpc({ t: "reply", id: item.id, body: c }); }}>
                      {c}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      {item.resolution && <div class="resolution">{item.resolution.summary}</div>}
      {["sent", "claimed", "needs_input", "reopened"].includes(item.status) && (
        <div class="editor" onClick={(e) => e.stopPropagation()}>
          <textarea
            ref={reply}
            class="field"
            rows={2}
            placeholder={item.status === "needs_input" ? "Answer the agent" : "Note for the agent"}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
          />
          <div class="row end">
            <span class="small muted hint">Shift+↵ new line</span>
            <button class="btn primary" onClick={send}>
              Send <kbd>↵</kbd>
            </button>
          </div>
        </div>
      )}
      {item.status === "resolved" && (
        <div class="row" onClick={(e) => e.stopPropagation()}>
          {reopen ? (
            <div class="editor">
              <textarea
                ref={note}
                class="field"
                rows={2}
                placeholder="What's still wrong? (optional)"
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    rpc({ t: "reopen", id: item.id, note: note.current?.value });
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    setReopen(false);
                  }
                }}
              />
              <div class="row end">
                <span class="small muted hint">Shift+↵ new line</span>
                <button class="btn" onClick={() => setReopen(false)}>
                  Cancel <kbd>Esc</kbd>
                </button>
                <button class="btn primary" onClick={() => rpc({ t: "reopen", id: item.id, note: note.current?.value })}>
                  Reopen <kbd>↵</kbd>
                </button>
              </div>
            </div>
          ) : (
            <>
              <button class="btn primary" onClick={() => rpc({ t: "accept", id: item.id })}>
                Accept
              </button>
              <button class="btn" onClick={() => setReopen(true)}>
                Reopen
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function SiteSettings({ site, settings }: { site: string; settings: Settings }) {
  const cur = settings.sites[site] ?? {};
  const patch = (p: Partial<NonNullable<Settings["sites"][string]>>) => rpc({ t: "setSettings", patch: { sites: { ...settings.sites, [site]: { ...cur, ...p } } } });
  return (
    <details class="card glass" open={askSite}>
      <summary>This site</summary>
      <label class="opt">
        <input
          type="checkbox"
          checked={!!cur.alwaysOn}
          onChange={async (e) => {
            const on = (e.target as HTMLInputElement).checked;
            if (on) {
              // All-site access, because captureVisibleTab needs <all_urls> (or a toolbar click) once the page navigates.
              const ok = await chrome.permissions.request({ origins: ["<all_urls>"] }).catch(() => null);
              if (ok === null) {
                // Some browsers refuse permission prompts from a framed page; ask from a tab instead.
                (e.target as HTMLInputElement).checked = false;
                chrome.tabs.create({ url: chrome.runtime.getURL(`sidepanel/index.html?tab=${params.tabId ?? ""}&menu=site`) });
                return;
              }
              if (!ok) return;
            }
            await rpc({ t: "alwaysOn", origin: site, on });
          }}
        />
        Always on for this site
      </label>
      <label class="opt">
        <input type="checkbox" checked={screenshotsOn(settings, site)} onChange={(e) => patch({ screenshots: (e.target as HTMLInputElement).checked })} />
        Screenshots
      </label>
      <label class="opt">
        <input type="checkbox" checked={errorCaptureOn(settings, site)} onChange={(e) => patch({ errorCapture: (e.target as HTMLInputElement).checked })} />
        Capture browser errors
      </label>
      <label class="opt">
        <input type="checkbox" checked={!!cur.passKeysInMouse} onChange={(e) => patch({ passKeysInMouse: (e.target as HTMLInputElement).checked })} />
        Pass single keys to the page in Mouse mode
      </label>
    </details>
  );
}

function Shortcuts() {
  return (
    <details class="card glass">
      <summary>Shortcuts</summary>
      <dl class="shortcuts small">
        {HELP.map(([k, v]) => (
          <>
            <dt>
              <kbd>{k}</kbd>
            </dt>
            <dd>{v}</dd>
          </>
        ))}
      </dl>
    </details>
  );
}

function GeneralSettings({ settings }: { settings: Settings }) {
  const set = (patch: Partial<Settings>) => rpc({ t: "setSettings", patch });
  const check = (key: keyof Settings, label: string) => (
    <label class="opt">
      <input type="checkbox" checked={!!settings[key]} onChange={(e) => set({ [key]: (e.target as HTMLInputElement).checked } as Partial<Settings>)} />
      {label}
    </label>
  );
  return (
    <details class="card glass">
      <summary>Settings</summary>
      {check("allowQuestions", "Agents may ask questions")}
      {check("notifyQuestions", "Desktop notification for questions")}
      {check("copyPromptOnStart", "Copy agent prompt on session start")}
      {check("screenshots", "Screenshots")}
      <label class="opt">
        Session idle timeout
        <input
          class="field"
          style={{ width: "70px" }}
          type="number"
          min={2}
          max={120}
          value={settings.idleMinutes}
          onChange={(e) => set({ idleMinutes: Math.max(2, Math.min(120, Number((e.target as HTMLInputElement).value) || 10)) })}
        />
        min
      </label>
      <label class="opt">
        Theme
        <select class="field" style={{ width: "auto" }} value={settings.theme} onChange={(e) => set({ theme: (e.target as HTMLSelectElement).value as Settings["theme"] })}>
          <option value="glass">Glass</option>
          <option value="solid">Solid</option>
        </select>
        <select class="field" style={{ width: "auto" }} value={settings.appearance} onChange={(e) => set({ appearance: (e.target as HTMLSelectElement).value as Settings["appearance"] })}>
          <option value="auto">Auto</option>
          <option value="light">Light</option>
          <option value="dark">Dark</option>
        </select>
        <input type="color" value={settings.accent} onChange={(e) => set({ accent: (e.target as HTMLInputElement).value })} aria-label="Accent colour" />
      </label>
      <details>
        <summary>Advanced</summary>
        <label class="opt">
          <input type="checkbox" checked={settings.localOnly} onChange={(e) => set({ localOnly: (e.target as HTMLInputElement).checked })} />
          Local only (no tunnel; only agents on this computer). Applies to the next session.
        </label>
        <label class="opt">
          Viewport presets
          <input
            class="field"
            style={{ width: "220px" }}
            value={settings.presets.join(", ")}
            aria-label="Viewport presets"
            onChange={(e) => {
              const list = (e.target as HTMLInputElement).value
                .split(/[\s,]+/)
                .map(Number)
                .filter((n) => Number.isInteger(n) && n >= 200 && n <= 4000)
                .slice(0, 6);
              if (list.length) set({ presets: list });
            }}
          />
        </label>
        <KeyMap settings={settings} set={set} />
        <label class="opt">
          Keep resolved items for
          <input class="field" style={{ width: "70px" }} type="number" min={1} value={settings.retentionDays} onChange={(e) => set({ retentionDays: Math.max(1, Number((e.target as HTMLInputElement).value) || 30) })} />
          days
        </label>
      </details>
    </details>
  );
}

const KEY_LABELS: Record<string, string> = {
  mouse: "Mouse", comment: "Comment", pick: "Pick", draw: "Draw", text: "Text", send: "Send drafts", panel: "Panel",
  hide: "Hide markup", help: "Key help", passthrough: "Pass next key", viewportRestore: "Restore viewport",
  narrow10: "Narrower 10 px", widen10: "Wider 10 px", narrow100: "Narrower 100 px", widen100: "Wider 100 px",
  swap: "Swap width and height", exactWidth: "Viewport toolbar",
};

/** Remap single-key shortcuts. A key already used by another action is refused. */
function KeyMap({ settings, set }: { settings: Settings; set: (p: Partial<Settings>) => void }) {
  const [err, setErr] = useState("");
  return (
    <details>
      <summary>Keys</summary>
      <div class="keymap">
        {Object.keys(KEY_LABELS).map((action) => (
          <label class="opt" key={action}>
            <input
              class="field key"
              maxLength={1}
              value={settings.keys[action] ?? ""}
              aria-label={`Key for ${KEY_LABELS[action]}`}
              onChange={(e) => {
                const k = (e.target as HTMLInputElement).value.toLowerCase();
                const taken = Object.entries(settings.keys).find(([a, v]) => a !== action && v === k);
                if (k && (taken || /^[0-6]$/.test(k))) {
                  setErr(`"${k}" is already used${taken ? ` for ${KEY_LABELS[taken[0]] ?? taken[0]}` : " for viewport presets"}`);
                  (e.target as HTMLInputElement).value = settings.keys[action] ?? "";
                  return;
                }
                setErr("");
                set({ keys: { ...settings.keys, [action]: k } });
              }}
            />
            {KEY_LABELS[action]}
          </label>
        ))}
      </div>
      {err && <div class="small muted" role="alert">{err}</div>}
    </details>
  );
}

/** Set while the menu is open: Esc closes it instead of the panel. */
let escapeHandler: (() => boolean) | null = null;

addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || e.defaultPrevented) return;
  if (escapeHandler?.()) return;
  closePanel();
});

// A framed panel renders only for the overlay that registered its token; on any other site it stays blank.
rpc<{ ok: boolean }>({ t: "panelCheck", tabId: params.tabId, token: params.token, framed: params.framed }).then(
  (r) => r?.ok && render(<Panel />, document.getElementById("app")!),
  () => {},
);
