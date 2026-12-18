// Fastmark Native Side Panel: flush header with pending/connected status pill,
// built-in 1-row viewport bar (immune to webpage emulation), Option C timeline
// threads, streamlined menu, and full-window first-install onboarding.
import { render } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { themeCSS } from "../ui/theme.css";
import { pageCSS } from "../ui/page.css";
import { detectOS, installCommand } from "../ui/install";
import { STATUS_LABEL, pinNumbers, recommendedChoiceIndex, sortForList, tone, type Item } from "../shared/item";
import type { Broadcast, Request, Snapshot } from "../shared/messages";
import { errorCaptureOn, screenshotsOn, withDefaults, type Settings, type TunnelMode } from "../shared/settings";
import { HELP } from "../shared/help";
import type { ViewportOp, ViewportState } from "../background/viewport";

const style = document.createElement("style");
style.textContent = themeCSS + pageCSS;
document.head.append(style);

const BrandIcon = ({ size = 16 }: { size?: number }) => (
  <svg viewBox="0 0 20 20" width={size} height={size} aria-hidden="true">
    <rect x="0.5" y="0.5" width="19" height="19" rx="4" fill="#161616" stroke="currentColor" stroke-opacity="0.22" />
    <path d="M5.5 5h9v2.4H8.2v2.1h4.6v2.2H8.2V15H5.5V5z" fill="#f5f5f5" />
    <rect x="11.8" y="12.2" width="2.8" height="2.8" rx="0.5" fill="#5181c7" />
  </svg>
);

const Icon = ({ d, size = 15 }: { d: string; size?: number }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);

function autoSize(el: HTMLTextAreaElement | null): void {
  if (!el) return;
  el.style.height = "auto";
  el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
}

const rpc = <T,>(r: Request): Promise<T> => chrome.runtime.sendMessage<Request, T>(r);
const updateSettings = (patch: Partial<Settings>) => rpc<unknown>({ t: "setSettings", patch });

const query = new URLSearchParams(location.search);
const pinnedTabId = (() => {
  const n = Number(query.get("tab"));
  return Number.isInteger(n) && n > 0 ? n : null;
})();
const askSite = query.get("menu") === "site";

type View = "menu" | "site" | "shortcuts" | "settings";
const VIEW_TITLE: Record<View, string> = {
  menu: "Menu",
  site: "This site",
  shortcuts: "Shortcuts",
  settings: "Settings",
};

type Filter = "open" | "needs" | "resolved" | "all";
const FILTERS: [Filter, string][] = [
  ["open", "Open"],
  ["needs", "Needs answer"],
  ["resolved", "Resolved"],
  ["all", "All"],
];

export const DEVICE_PRESETS = [
  { label: "Mobile", width: 375, device: true, icon: "M7 3h10a1.5 1.5 0 0 1 1.5 1.5v15A1.5 1.5 0 0 1 17 21H7a1.5 1.5 0 0 1-1.5-1.5v-15A1.5 1.5 0 0 1 7 3zM11 18h2" },
  { label: "Tablet", width: 768, device: true, icon: "M4.5 4h15a1.5 1.5 0 0 1 1.5 1.5v13a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5v-13A1.5 1.5 0 0 1 4.5 4zM11 17h2" },
  { label: "Desktop", width: 1280, device: false, icon: "M3 5h18a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM8 20h8M12 17v3" },
] as const;

const RESET = "M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5";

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
    const refresh = () =>
      pinnedTabId
        ? chrome.tabs.get(pinnedTabId).then(setTab, () => setTab(null))
        : chrome.tabs.query({ active: true, currentWindow: true }).then(([t]) => setTab(t ?? null));
    void refresh();
    chrome.tabs.onActivated.addListener(refresh);
    const onUpd = (id: number, info: chrome.tabs.OnUpdatedInfo) => {
      if ((pinnedTabId === null || id === pinnedTabId) && (info.url || info.status === "complete")) void refresh();
    };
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
  const [vp, setVp] = useState<ViewportState>({ emulated: false, mobile: false });
  const [filter, setFilter] = useState<Filter>("open");
  const [views, setViews] = useState<View[]>(askSite ? ["menu", "site"] : []);
  const tab = useActiveTab();
  const tabId = tab?.id ?? pinnedTabId;
  const site = originOf(tab?.url);
  const view = views[views.length - 1];
  const go = (v: View) => setViews((vs) => [...vs, v]);
  const back = () => setViews((vs) => vs.slice(0, -1));

  useEffect(() => {
    if (!view) return undefined;
    escapeHandler = () => (back(), true);
    return () => {
      escapeHandler = null;
    };
  }, [view]);

  useEffect(() => {
    // Identify this side panel by its tab so toggling Alt+Shift+M or closing × keeps page & panel in lockstep.
    const portName = pinnedTabId ? `panel:${pinnedTabId}` : "panel";
    const port = chrome.runtime.connect({ name: portName });
    port.onMessage.addListener((m: Broadcast) => {
      if (m.t === "state") setSnap(m.snapshot);
      if (m.t === "close") window.close();
    });
    const onMsg = (m: Broadcast) => {
      if (m.t === "state") setSnap(m.snapshot);
      if (m.t === "item") setItems((xs) => [...xs.filter((x) => x.id !== m.item.id), ...(m.item.status === "accepted" ? [] : [m.item])]);
      if (m.t === "itemDeleted") setItems((xs) => xs.filter((x) => x.id !== m.id));
      if (m.t === "viewport" && (m.tabId === undefined || m.tabId === tabId)) setVp(m.state);
      if (m.t === "close") window.close();
    };
    chrome.runtime.onMessage.addListener(onMsg);
    return () => {
      chrome.runtime.onMessage.removeListener(onMsg);
      port.disconnect();
    };
  }, [tabId]);

  useEffect(() => {
    void rpc<Item[]>({ t: "items" }).then((xs) => setItems(xs ?? []));
  }, [snap.session?.sessionId]);

  useEffect(() => {
    if (site && snap.session && !snap.session.ended && !snap.session.sites?.[site]) {
      rpc({ t: "siteLink", site }).catch(() => {});
    }
  }, [site, snap.session?.sessionId, snap.session?.ended, !!snap.session?.sites?.[site ?? ""]]);

  useEffect(() => {
    if (tabId !== null) {
      void rpc<ViewportState>({ t: "viewportState", tabId }).then((v) => v && setVp(v));
    }
  }, [tabId]);

  const s = snap.settings;
  const dark = s.appearance === "dark" || (s.appearance === "auto" && matchMedia("(prefers-color-scheme: dark)").matches);
  const siteItems = site ? items.filter((i) => i.site === site) : [];
  const shown = filterItems(siteItems, filter);

  // When the local bridge is not installed yet, show a clear full-window onboarding & setup screen.
  if (snap.app === "missing") {
    return (
      <div class="fm-page" data-appearance={dark ? "dark" : "light"}>
        <OnboardingScreen />
      </div>
    );
  }

  return (
    <div class="fm-page" data-appearance={dark ? "dark" : "light"}>
      <div class="panel-head">
        {view ? (
          <div class="row">
            <button class="btn menu-btn" aria-label="Back" title="Back (Esc)" onClick={back}>
              <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                <path d="M10 3.5L5.5 8 10 12.5" />
              </svg>
            </button>
            <strong>{VIEW_TITLE[view]}</strong>
          </div>
        ) : (
          <div class="row between">
            <span class="row">
              <button class="btn menu-btn" aria-label="Menu" title="Menu" onClick={() => go("menu")}>
                <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
                  <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
                </svg>
              </button>
              <span class="brand-mark">
                <BrandIcon />
                Fastmark
              </span>
            </span>
            <span class="row">
              <SessionStatusPill snap={snap} site={site} />
              <div class="seg" role="radiogroup" aria-label="Send mode">
                <button class="btn" aria-pressed={s.sendMode === "batch"} onClick={() => updateSettings({ sendMode: "batch" })}>
                  Batch
                </button>
                <button class="btn" aria-pressed={s.sendMode === "live"} onClick={() => updateSettings({ sendMode: "live" })}>
                  Live
                </button>
              </div>
            </span>
          </div>
        )}
      </div>

      {!view && site && tabId !== null && <ViewportBar tab={tab} tabId={tabId} vp={vp} setVp={setVp} />}

      <div class="panel-body">
        {view === "menu" && (
          <nav class="menu-page" data-testid="panel-menu">
            {site && <NavRow label="This site" detail={new URL(site).host} onClick={() => go("site")} />}
            <NavRow label="Shortcuts" onClick={() => go("shortcuts")} />
            <NavRow label="Settings" onClick={() => go("settings")} />
            {snap.session && !snap.session.ended && (
              <button
                class="nav-row"
                onClick={() => {
                  void rpc({ t: "endSession" });
                  setViews([]);
                }}
              >
                <span>End session</span>
              </button>
            )}
            {tabId !== null && (
              <button class="nav-row danger" title="Close Fastmark on this tab (Alt+Shift+M)" onClick={() => rpc({ t: "disarmTab", tabId })}>
                <span>Close Fastmark</span>
              </button>
            )}
          </nav>
        )}
        {view === "site" && (site ? <SiteSettings site={site} settings={s} tabId={tabId} /> : <div class="muted small">No website open</div>)}
        {view === "shortcuts" && <Shortcuts />}
        {view === "settings" && <GeneralSettings settings={s} live={!!(snap.session && !snap.session.ended)} />}
        {!view && mainView()}
      </div>
    </div>
  );

  function mainView() {
    const draftCount = siteItems.filter((i) => i.status === "draft").length;
    const nums = tab?.url ? pinNumbers(siteItems, tab.url) : new Map<string, number>();
    return (
      <>
        {draftCount > 0 && (
          <div class="row between">
            <span class="small muted">
              {draftCount} unsent draft{draftCount === 1 ? "" : "s"}
            </span>
            <button class="btn primary" onClick={() => rpc({ t: "send", site: site ?? undefined })}>
              Send drafts
            </button>
          </div>
        )}

        {site ? (
          <>
            <div class="tabs" role="tablist">
              {FILTERS.map(([f, label]) => {
                const needsCount = f === "needs" ? siteItems.filter((i) => i.status === "needs_input").length : 0;
                return (
                  <button class="tab" role="tab" aria-pressed={filter === f} onClick={() => setFilter(f)}>
                    {label}
                    {needsCount > 0 && <span class="tab-count">{needsCount}</span>}
                  </button>
                );
              })}
            </div>
            <div class="list">
              {shown.length === 0 && (
                <div class="muted small" style={{ padding: "18px 14px" }}>
                  No marks yet — click a tool at the bottom of the page or press <code>C</code> to comment.
                </div>
              )}
              {shown.map((it) => (
                <ItemCard key={it.id} item={it} pinNum={nums.get(it.id)} tabId={tabId ?? undefined} />
              ))}
            </div>
          </>
        ) : (
          <div class="muted small">Open any http or https webpage to mark it up.</div>
        )}
      </>
    );
  }
}

/** Full-window needs-action / first-install onboarding when the local Rust bridge is missing. */
function OnboardingScreen() {
  const os = detectOS();
  const cmd = installCommand(os);
  const [copied, setCopied] = useState(false);

  // Periodically check if the bridge has been installed so the panel switches straight into live mode.
  useEffect(() => {
    const id = setInterval(() => {
      rpc({ t: "connect" }).catch(() => {});
    }, 2500);
    return () => clearInterval(id);
  }, []);

  return (
    <div class="onboard" data-testid="onboarding">
      <div class="onboard-head">
        <BrandIcon size={28} />
        <h1>Install the Fastmark app</h1>
        <p>Fastmark pairs this extension with a tiny local Rust bridge (~2.7 MB) to hand structured feedback to your coding agent.</p>
      </div>

      <div class="onboard-steps">
        <div class="onboard-step">
          <span class="onboard-num">1</span>
          <div>
            <strong>Mark up any page</strong> — comment, pick DOM elements, draw, or edit text inline at any width.
          </div>
        </div>
        <div class="onboard-step">
          <span class="onboard-num">2</span>
          <div>
            <strong>Share one temporary link</strong> — paste into OpenCode, Claude Code, Codex, Cursor, or any CLI agent.
          </div>
        </div>
        <div class="onboard-step">
          <span class="onboard-num">3</span>
          <div>
            <strong>Watch fixes land live</strong> — answer agent questions inline, then accept or reopen.
          </div>
        </div>
      </div>

      <div class="onboard-action">
        <div class="small muted">Run in {os === "windows" ? "PowerShell" : "your terminal"}:</div>
        <div class="prompt" data-testid="install-command">
          {cmd}
        </div>
        <div class="row between">
          <button
            class="btn primary"
            onClick={async () => {
              await navigator.clipboard.writeText(cmd);
              setCopied(true);
              setTimeout(() => setCopied(false), 1600);
            }}
          >
            {copied ? "Copied" : "Copy command"}
          </button>
          <span class="onboard-wait">
            <span class="dot" /> Waiting for bridge…
          </span>
        </div>
      </div>
    </div>
  );
}

/** Sleek 1-row viewport bar inside the Side Panel (completely unaffected by webpage emulation). */
function ViewportBar({ tab, tabId, vp, setVp }: { tab: chrome.tabs.Tab | null; tabId: number; vp: ViewportState; setVp: (v: ViewportState) => void }) {
  const w = useRef<HTMLInputElement>(null);
  const width = vp.emulated && vp.width ? vp.width : Math.round(tab?.width ?? 1280);

  useLayoutEffect(() => {
    if (w.current && document.activeElement !== w.current) w.current.value = String(width);
  });

  useEffect(() => {
    const onMsg = (m: Broadcast) => {
      if (m.t === "focusWidth" && w.current) {
        w.current.focus();
        w.current.select();
      }
    };
    chrome.runtime.onMessage.addListener(onMsg);
    return () => chrome.runtime.onMessage.removeListener(onMsg);
  }, []);

  const inner = () => ({ width: Math.round(tab?.width ?? 1280), height: Math.round(tab?.height ?? 800) });
  const run = async (op: ViewportOp) => {
    const r = await rpc<ViewportState & { error?: string }>({ t: "viewport", tabId, op });
    if (r) setVp({ emulated: r.emulated, mobile: r.mobile, width: r.width, height: r.height, fixedHeight: r.fixedHeight, scale: r.scale });
  };
  const apply = () => {
    const nw = Number(w.current?.value);
    if (!Number.isFinite(nw) || nw <= 0) return;
    void run({ kind: "set", width: nw, height: null, inner: inner() });
  };

  return (
    <div class="vp-bar" role="toolbar" aria-label="Viewport" data-viewport={vp.emulated ? (vp.mobile ? "device" : "emulated") : "native"}>
      <div class="vp-group">
        {DEVICE_PRESETS.map((p) => (
          <button
            key={p.label}
            class="btn icon"
            aria-label={p.label}
            aria-pressed={vp.emulated && vp.width === p.width}
            title={`${p.label} (${p.width}px)`}
            onClick={() => run({ kind: "set", width: p.width, height: null, device: p.device, inner: inner() })}
          >
            <Icon d={p.icon} />
          </button>
        ))}
      </div>
      <div class="vp-group" style={{ gap: "6px" }}>
        {vp.emulated && vp.scale !== undefined && vp.scale < 1 && <span class="vp-scale">{Math.round(vp.scale * 100)}%</span>}
        <label class="vp-w" title="Custom viewport width (W)">
          <input
            ref={w}
            type="number"
            min={200}
            max={4000}
            aria-label="Width"
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                apply();
                e.currentTarget.blur();
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.currentTarget.blur();
              }
            }}
          />
          <span>px</span>
        </label>
        {vp.emulated && (
          <button class="btn icon" aria-label="Reset" title="Reset to tab width (0)" onClick={() => run({ kind: "viewportRestore", inner: inner() })}>
            <Icon d={RESET} size={14} />
          </button>
        )}
      </div>
    </div>
  );
}

function NavRow({ label, detail, onClick }: { label: string; detail?: string; onClick: () => void }) {
  return (
    <button class="nav-row" onClick={onClick}>
      <span>{label}</span>
      <span class="muted small">
        {detail} <span aria-hidden="true">›</span>
      </span>
    </button>
  );
}

/** Always-present header pill covering Pending, Copy link, Connected, and Ended states. */
function SessionStatusPill({ snap, site }: { snap: Snapshot; site: string | null }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const se = snap.session;
  const siteSe = site ? se?.sites?.[site] : undefined;
  const link = site ? (siteSe?.link ?? "") : (se?.link ?? "");
  const connected = site ? !!siteSe?.agentConnected : !!se?.agentConnected;

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e: PointerEvent) => {
      if (wrap.current && !(e.target instanceof Node && wrap.current.contains(e.target))) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
      }
    };
    addEventListener("pointerdown", onDown, true);
    addEventListener("keydown", onKey, true);
    return () => {
      removeEventListener("pointerdown", onDown, true);
      removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  if (se?.ended) {
    return (
      <button class="btn session-pill" data-testid="session-indicator" onClick={() => rpc({ t: "connect" })}>
        New session
      </button>
    );
  }

  const pending = !se || snap.app === "connecting" || snap.app === "unknown" || !link || se.tunnel === "starting" || se.tunnel === "down";
  let text = "Opening link…";
  let cls = "pending";
  let label = "Opening review link";
  if (snap.app === "error") {
    text = "Bridge error";
    cls = "";
    label = snap.appError ?? "Bridge error";
  } else if (se?.tunnel === "down") {
    text = "Reconnecting…";
    cls = "pending";
    label = se.tunnelError ?? "Reconnecting tunnel";
  } else if (!pending && connected) {
    text = "Connected";
    cls = "on";
    label = "Agent connected";
  } else if (!pending) {
    text = "Copy link";
    cls = "";
    label = "Waiting for agent";
  }

  return (
    <span ref={wrap} class="session-ind" data-open={open ? "" : undefined}>
      <button
        class={`btn session-pill${cls ? ` ${cls}` : ""}`}
        data-testid="session-indicator"
        aria-label={`Review session: ${label}`}
        aria-expanded={open}
        title={label}
        onClick={() => setOpen((o) => !o)}
      >
        <span class="dot" />
        <span>{text}</span>
        <svg class="chev" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M4.5 6.5L8 10l3.5-3.5" />
        </svg>
        {se?.update && <span class="badge" aria-label="Update available" />}
      </button>
      <div class="session-pop">
        <SessionCard snap={snap} site={site} />
      </div>
    </span>
  );
}

function SessionCard({ snap, site }: { snap: Snapshot; site: string | null }) {
  const se = snap.session;
  const siteSe = site ? se?.sites?.[site] : undefined;
  const link = site ? (siteSe?.link ?? "") : (se?.link ?? "");
  const prompt = site ? (siteSe?.prompt ?? "") : (se?.prompt ?? "");
  const connected = site ? !!siteSe?.agentConnected : !!se?.agentConnected;
  const [copied, setCopied] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [updateErr, setUpdateErr] = useState("");
  const live = se && !se.ended;
  const host = site ? (() => { try { return new URL(site).host; } catch { return site; } })() : "";
  return (
    <div class="card" data-testid="session-card">
      <div class="row between">
        <h2>{host ? `Session · ${host}` : "Review session"}</h2>
        {live && (
          <span class="row" style={{ gap: "4px" }}>
            {site && link && (
              <button
                class="btn"
                title="Rotate this site's secret without restarting the tunnel"
                onClick={() => rpc({ t: "rotateSiteLink", site })}
              >
                New link
              </button>
            )}
            <button class="btn" onClick={() => rpc({ t: "endSession" })}>
              End session
            </button>
          </span>
        )}
      </div>
      {(!se || snap.app === "connecting") && <div class="muted small">Starting bridge…</div>}
      {snap.app === "error" && <div class="muted small">The app reported an error: {snap.appError}</div>}
      {se?.ended && (
        <div class="row between">
          <span class="muted small">Session ended{se.reason ? ` (${se.reason})` : ""}</span>
          <button class="btn primary" onClick={() => rpc({ t: "connect" })}>
            New session
          </button>
        </div>
      )}
      {live && se.tunnel === "starting" && (
        <div class="row between">
          <span class="muted small">Opening the temporary link…</span>
          <button class="btn" title="Switch to http://127.0.0.1 for local agents" onClick={() => rpc({ t: "useLocalLink" })}>
            Use local link
          </button>
        </div>
      )}
      {live && se.tunnel === "down" && (
        <>
          <div class="muted small">
            {se.tunnelError?.startsWith("gave up") ? `The link couldn't be opened: ${se.tunnelError}` : `Reconnecting… ${se.tunnelError ?? ""}`}
          </div>
          <div class="row">
            <button class="btn primary" onClick={() => rpc({ t: "useLocalLink" })}>
              Use local link
            </button>
            <button class="btn" title="Switch to localhost.run over built-in SSH" onClick={() => rpc({ t: "switchTunnel", mode: "ssh" })}>
              Try SSH tunnel
            </button>
          </div>
        </>
      )}
      {live && link && (
        <>
          <div class="prompt" data-testid="agent-prompt">
            {prompt}
          </div>
          <div class="row">
            <button
              class="btn primary"
              onClick={async () => {
                const ok = await navigator.clipboard.writeText(prompt).then(
                  () => true,
                  () => rpc<{ ok: boolean }>({ t: "copyPrompt", site: site ?? undefined }).then((r) => r?.ok ?? false),
                );
                if (!ok) return;
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
            >
              {copied ? "Copied" : "Copy agent prompt"}
            </button>
            <span class="small muted" data-testid="agent-status">
              {connected ? "Agent connected" : "Waiting for agent"}
            </span>
          </div>
          <div class="small muted">
            {se.localOnly
              ? "Local only (127.0.0.1) — private, never leaves your machine."
              : "Scoped to this site on a shared persistent tunnel. Traffic transits your tunnel provider."}
          </div>
        </>
      )}
      {se?.update && (
        <div class="notice" data-testid="update-notice">
          <div class="row between" style={{ gap: "8px" }}>
            <span>
              Fastmark {se.update.version} is available.{" "}
              <a href={se.update.url} target="_blank" rel="noreferrer">
                What's new
              </a>
            </span>
            <button
              class="btn primary"
              disabled={updating}
              title="Runs fastmark update in the background"
              onClick={async () => {
                setUpdating(true);
                setUpdateErr("");
                const r = await rpc<{ ok?: boolean; error?: string }>({ t: "updateApp" });
                if (r?.error) {
                  setUpdating(false);
                  setUpdateErr(r.error);
                }
              }}
            >
              {updating ? "Updating…" : "Update now"}
            </button>
          </div>
          {updateErr && <div class="small muted">{updateErr}</div>}
        </div>
      )}
    </div>
  );
}

function ItemCard({ item, pinNum, tabId }: { item: Item; pinNum?: number; tabId?: number }) {
  const [reopen, setReopen] = useState(false);
  const reply = useRef<HTMLTextAreaElement>(null);
  const note = useRef<HTMLTextAreaElement>(null);
  const send = async () => {
    const body = reply.current?.value.trim();
    if (!body) return;
    await rpc({ t: "reply", id: item.id, body });
    if (reply.current) {
      reply.current.value = "";
      reply.current.style.height = "";
    }
  };
  const canReply = ["sent", "claimed", "needs_input", "reopened"].includes(item.status);
  const canDelete = item.status !== "resolved" && item.status !== "accepted";
  const hasThread = item.thread.length > 0;
  const hasRes = !!item.resolution;
  const statusLabel = item.status === "claimed" ? "Working" : STATUS_LABEL[item.status];
  const loc = `${item.kind} · ${new URL(item.url).pathname}`;

  const inlineReply = canReply && (
    <div class="tl-reply" onClick={(e) => e.stopPropagation()}>
      <textarea
        ref={reply}
        class="field"
        rows={1}
        placeholder={item.status === "needs_input" ? "Or type a reply…" : "Note for the agent…"}
        onInput={(e) => autoSize(e.currentTarget)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            void send();
          }
        }}
      />
    </div>
  );

  return (
    <div
      class={`thread-item tone-${tone(item.status)}`}
      data-item={item.id}
      title="Click to focus this mark on the page"
      onClick={() => tabId !== undefined && rpc({ t: "focusItem", tabId, id: item.id })}
    >
      <div class="tl-row">
        <div class="tl-gutter">
          <span class={`tl-pin${item.status === "draft" ? " draft" : ""}`}>{pinNum ?? "•"}</span>
          {(hasThread || hasRes) && <span class="tl-stem" />}
        </div>
        <div class="tl-content">
          <div class="tl-top">
            <span class="tl-loc">{pinNum !== undefined ? `#${pinNum} · ${item.kind}` : loc}</span>
            <span class="row" style={{ gap: "4px", flexWrap: "nowrap" }}>
              {!hasThread && !hasRes && (
                <span class="status-pill">
                  <span class="dot" /> {statusLabel}
                </span>
              )}
              {canDelete && (
                <button
                  class="tl-del"
                  aria-label="Delete mark"
                  title="Delete mark"
                  onClick={(e) => {
                    e.stopPropagation();
                    void rpc({ t: "discard", id: item.id });
                  }}
                >
                  <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6" />
                  </svg>
                </button>
              )}
            </span>
          </div>
          <div class="tl-text">{item.comment}</div>
          {!hasThread && !hasRes && inlineReply}
        </div>
      </div>

      {item.thread.map((m, idx) => {
        const isLast = idx === item.thread.length - 1 && !hasRes;
        const isAgent = m.author === "agent";
        const isAsk = isAgent && m.kind === "question";
        const recIdx = m.choices ? recommendedChoiceIndex(m.choices) : -1;
        return (
          <div class="tl-row">
            <div class="tl-gutter">
              <span class={`tl-avatar${isAsk ? " agent-needs" : ""}`}>{isAgent ? "A" : "Y"}</span>
              {!isLast && <span class="tl-stem" />}
            </div>
            <div class="tl-content">
              <div class="tl-top">
                <span class={`tl-name${isAsk ? " needs" : ""}`}>{isAgent ? (isAsk ? "Agent asks" : "Agent") : "You"}</span>
                {isLast && (
                  <span class="status-pill">
                    <span class="dot" /> {statusLabel}
                  </span>
                )}
              </div>
              <div class="tl-text">{m.body}</div>
              {m.choices && m.choices.length > 0 && item.status === "needs_input" && (
                <div class="tl-actions" onClick={(e) => e.stopPropagation()}>
                  {m.choices.map((c, ci) => (
                    <button class={`btn${ci === recIdx ? " primary" : ""}`} onClick={() => rpc({ t: "reply", id: item.id, body: c })}>
                      {c}
                    </button>
                  ))}
                </div>
              )}
              {isLast && inlineReply}
            </div>
          </div>
        );
      })}

      {item.resolution && (
        <div class="tl-row">
          <div class="tl-gutter">
            <span class="tl-avatar agent-ok">A</span>
          </div>
          <div class="tl-content">
            <div class="tl-top">
              <span class="tl-name ok">Agent resolved</span>
              <span class="status-pill">
                <span class="dot" /> {statusLabel}
              </span>
            </div>
            <div class="tl-text">{item.resolution.summary}</div>
            {item.status === "resolved" && (
              <div class="tl-actions" onClick={(e) => e.stopPropagation()}>
                {reopen ? (
                  <div class="editor">
                    <textarea
                      ref={note}
                      class="field"
                      rows={1}
                      placeholder="What's still wrong? (optional)"
                      onInput={(e) => autoSize(e.currentTarget)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          void rpc({ t: "reopen", id: item.id, note: note.current?.value });
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          setReopen(false);
                        }
                      }}
                    />
                    <div class="row end">
                      <button class="btn" onClick={() => setReopen(false)}>
                        Cancel
                      </button>
                      <button class="btn primary" onClick={() => rpc({ t: "reopen", id: item.id, note: note.current?.value })}>
                        Reopen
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
        </div>
      )}
    </div>
  );
}

function SiteSettings({ site, settings, tabId }: { site: string; settings: Settings; tabId: number | null }) {
  const cur = settings.sites[site] ?? {};
  const patch = (p: Partial<NonNullable<Settings["sites"][string]>>) =>
    rpc({ t: "setSettings", patch: { sites: { ...settings.sites, [site]: { ...cur, ...p } } } });
  return (
    <section class="card page">
      <label class="opt check">
        <input
          type="checkbox"
          checked={!!cur.alwaysOn}
          onChange={async (e) => {
            const input = e.currentTarget;
            const on = input.checked;
            if (on) {
              const ok = await chrome.permissions.request({ origins: ["<all_urls>"] }).catch(() => null);
              if (ok === null) {
                input.checked = false;
                void chrome.tabs.create({ url: chrome.runtime.getURL(`sidepanel/index.html?tab=${tabId ?? ""}&menu=site`) });
                return;
              }
              if (!ok) return;
            }
            await rpc({ t: "alwaysOn", origin: site, on });
          }}
        />
        Always on for this site
      </label>
      <label class="opt check">
        <input type="checkbox" checked={screenshotsOn(settings, site)} onChange={(e) => patch({ screenshots: e.currentTarget.checked })} />
        Screenshots
      </label>
      <label class="opt check">
        <input type="checkbox" checked={errorCaptureOn(settings, site)} onChange={(e) => patch({ errorCapture: e.currentTarget.checked })} />
        Capture browser errors
      </label>
      <label class="opt check">
        <input type="checkbox" checked={!!cur.passKeysInMouse} onChange={(e) => patch({ passKeysInMouse: e.currentTarget.checked })} />
        Pass single keys to the page in Mouse mode
      </label>
    </section>
  );
}

function Shortcuts() {
  return (
    <section class="card page">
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
    </section>
  );
}

function GeneralSettings({ settings, live }: { settings: Settings; live: boolean }) {
  const [cmd, setCmd] = useState(settings.tunnelCommand);
  const [pubUrl, setPubUrl] = useState(settings.tunnelUrl);
  useEffect(() => {
    setCmd(settings.tunnelCommand);
    setPubUrl(settings.tunnelUrl);
  }, [settings.tunnelCommand, settings.tunnelUrl]);

  const check = (key: "allowQuestions" | "notifyQuestions" | "copyPromptOnStart" | "screenshots", label: string) => (
    <label class="opt check">
      <input
        type="checkbox"
        checked={settings[key]}
        onChange={(e) => {
          const patch: Partial<Settings> = {};
          patch[key] = e.currentTarget.checked;
          void updateSettings(patch);
        }}
      />
      {label}
    </label>
  );
  const connMode: "local" | "remote" | "custom" = settings.localOnly
    ? "local"
    : settings.tunnelMode === "custom"
      ? "custom"
      : "remote";
  const remoteProvider: "cloudflare" | "ssh" = settings.tunnelMode === "ssh" ? "ssh" : "cloudflare";

  const selectConn = (mode: "local" | "remote" | "custom") => {
    if (mode === "local") {
      void updateSettings({ localOnly: true });
      if (live) void rpc({ t: "useLocalLink" });
      return;
    }
    if (mode === "remote") {
      const next: TunnelMode = remoteProvider;
      void updateSettings({ localOnly: false, tunnelMode: next });
      if (live) void rpc({ t: "switchTunnel", mode: next });
      return;
    }
    void updateSettings({ localOnly: false, tunnelMode: "custom" });
    if (live && cmd.trim()) {
      void rpc({ t: "switchTunnel", mode: "custom", command: cmd.trim(), url: pubUrl.trim() });
    }
  };
  const selectRemote = (provider: "cloudflare" | "ssh") => {
    void updateSettings({ localOnly: false, tunnelMode: provider });
    if (live) void rpc({ t: "switchTunnel", mode: provider });
  };
  const applyCustom = () => {
    const command = cmd.trim();
    const url = pubUrl.trim();
    void updateSettings({ localOnly: false, tunnelMode: "custom", tunnelCommand: command, tunnelUrl: url });
    if (live && command) {
      void rpc({ t: "switchTunnel", mode: "custom", command, url });
    }
  };
  return (
    <section class="card page">
      {check("allowQuestions", "Agents may ask questions")}
      {check("notifyQuestions", "Desktop notification for questions")}
      {check("copyPromptOnStart", "Copy agent prompt on session start")}
      {check("screenshots", "Screenshots")}
      <div class="opt">
        <span>Connection</span>
        <div class="seg" role="radiogroup" aria-label="Connection mode">
          {([
            ["local", "Local"],
            ["remote", "Remote"],
            ["custom", "Custom"],
          ] as const).map(([m, label]) => (
            <button class="btn" aria-pressed={connMode === m} onClick={() => selectConn(m)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      {connMode === "local" && (
        <div class="small muted">127.0.0.1 only — private and instant, for agents on this computer.</div>
      )}
      {connMode === "remote" && (
        <>
          <div class="opt">
            <span>Tunnel</span>
            <div class="seg" role="radiogroup" aria-label="Remote tunnel provider">
              {([
                ["cloudflare", "Cloudflare"],
                ["ssh", "SSH"],
              ] as const).map(([m, label]) => (
                <button class="btn" aria-pressed={remoteProvider === m} onClick={() => selectRemote(m)}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div class="small muted">
            {remoteProvider === "ssh"
              ? "Zero-friction SSH tunnel via localhost.run. Traffic transits the tunnel provider."
              : "Zero-friction Cloudflare quick tunnel. Traffic transits Cloudflare; switch to SSH if rate-limited."}
          </div>
        </>
      )}
      {connMode === "custom" && (
        <div class="editor" style={{ gap: "6px" }}>
          <div class="small muted">Bring your own tunnel or private network (Tailscale, Cloudflare Named Tunnel, SSH).</div>
          <input
            class="field"
            type="text"
            placeholder="Command, e.g. tailscale funnel {port} or cloudflared tunnel run --token …"
            value={cmd}
            onInput={(e) => setCmd(e.currentTarget.value)}
          />
          <input
            class="field"
            type="text"
            placeholder="Public URL (optional, e.g. https://my-pc.tailnet.ts.net)"
            value={pubUrl}
            onInput={(e) => setPubUrl(e.currentTarget.value)}
          />
          <div class="row between">
            <span class="small muted">
              Placeholders: <code>{"{port}"}</code>, <code>{"{target}"}</code>
            </span>
            <button class="btn primary" disabled={!cmd.trim()} onClick={applyCustom}>
              Apply
            </button>
          </div>
        </div>
      )}
      <label class="opt">
        <span>Session idle timeout</span>
        <span class="row">
          <input
            class="field"
            style={{ width: "68px" }}
            type="number"
            min={2}
            max={480}
            value={settings.idleMinutes}
            onChange={(e) => void updateSettings({ idleMinutes: Math.max(2, Math.min(480, Number(e.currentTarget.value) || 60)) })}
          />
          <span class="muted small">min</span>
        </span>
      </label>
      <div class="opt">
        <span>Appearance</span>
        <div class="seg" role="radiogroup" aria-label="Appearance">
          {(["auto", "light", "dark"] as const).map((a) => (
            <button class="btn" aria-pressed={settings.appearance === a} onClick={() => void updateSettings({ appearance: a })}>
              {a[0].toUpperCase() + a.slice(1)}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

let escapeHandler: (() => boolean) | null = null;

addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || e.defaultPrevented) return;
  escapeHandler?.();
});

render(<Panel />, document.getElementById("app")!);
