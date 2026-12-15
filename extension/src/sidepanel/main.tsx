// Panel: session indicator, Batch/Live, marks for the current site; ☰ opens menu pages (This site, Shortcuts, Settings, Turn off) with a back button.
// Shown in the overlay's slide-over (framed, see ../shared/panel.ts) or as a tab (?tab=<id>).
import { render } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { themeCSS } from "../ui/theme.css";
import { pageCSS } from "../ui/page.css";
import { InstallApp } from "../ui/install";
import { STATUS_LABEL, recommendedChoiceIndex, sortForList, tone, type Item } from "../shared/item";
import type { Broadcast, PanelMessage, Request, Snapshot } from "../shared/messages";
import { errorCaptureOn, screenshotsOn, withDefaults, type Settings } from "../shared/settings";
import { HELP } from "../shared/help";
import { panelParams } from "../shared/panel";

const style = document.createElement("style");
style.textContent = themeCSS + pageCSS;
document.head.append(style);

const BrandIcon = () => (
  <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
    <rect x="0.5" y="0.5" width="19" height="19" rx="4" fill="#161616" stroke="currentColor" stroke-opacity="0.22" />
    <path d="M5.5 5h9v2.4H8.2v2.1h4.6v2.2H8.2V15H5.5V5z" fill="#f5f5f5" />
    <rect x="11.8" y="12.2" width="2.8" height="2.8" rx="0.5" fill="#5181c7" />
  </svg>
);

function autoSize(el: HTMLTextAreaElement | null): void {
  if (!el) return;
  el.style.height = "auto";
  el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
}

const rpc = <T,>(r: Request) => chrome.runtime.sendMessage(r) as Promise<T>;

const params = panelParams(location, window.top !== window);
/** Opened as a tab to ask for "Always on": start on the This site page. */
const askSite = new URLSearchParams(location.search).get("menu") === "site";

/** Close the slide-over this panel is framed in. */
function closePanel(): void {
  if (params.framed && params.tabId !== null) chrome.tabs.sendMessage(params.tabId, { t: "panel", open: false } satisfies PanelMessage).catch(() => {});
}

/** Menu pages; the panel shows the last one of the stack, or the marks when it is empty. */
type View = "menu" | "site" | "shortcuts" | "settings" | "advanced" | "keys";
const VIEW_TITLE: Record<View, string> = {
  menu: "Menu",
  site: "This site",
  shortcuts: "Shortcuts",
  settings: "Settings",
  advanced: "Advanced",
  keys: "Keys",
};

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
  const [views, setViews] = useState<View[]>(askSite ? ["menu", "site"] : []);
  const tab = useActiveTab();
  const site = originOf(tab?.url);
  const view = views[views.length - 1];
  const go = (v: View) => setViews((vs) => [...vs, v]);
  const back = () => setViews((vs) => vs.slice(0, -1));

  useEffect(() => {
    if (!view) return;
    // Esc goes back one page before it can close the panel.
    escapeHandler = () => (back(), true);
    return () => {
      escapeHandler = null;
    };
  }, [view]);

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
  // Once the link is up the session folds into a small indicator, leaving room for the marks.
  const connected = snap.app !== "missing" && isConnected(snap);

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
              {connected && <SessionIndicator snap={snap} />}
              <div class="seg" role="radiogroup" aria-label="Send mode">
                <button class="btn" aria-pressed={s.sendMode === "batch"} onClick={() => setSettings({ sendMode: "batch" })}>
                  Batch
                </button>
                <button class="btn" aria-pressed={s.sendMode === "live"} onClick={() => setSettings({ sendMode: "live" })}>
                  Live
                </button>
              </div>
            </span>
          </div>
        )}
      </div>

      {view === "menu" && (
        <nav class="menu-page" data-testid="panel-menu">
          {site && <NavRow label="This site" detail={new URL(site).host} onClick={() => go("site")} />}
          <NavRow label="Shortcuts" onClick={() => go("shortcuts")} />
          <NavRow label="Settings" onClick={() => go("settings")} />
          {params.framed && params.tabId !== null && (
            <button class="nav-row danger" title="Turn Fastmark off on this tab (Alt+Shift+G)" onClick={() => rpc({ t: "disarmTab", tabId: params.tabId! })}>
              <span>Turn off on this tab</span>
            </button>
          )}
        </nav>
      )}
      {view === "site" && (site ? <SiteSettings site={site} settings={s} /> : <div class="muted small">No website open</div>)}
      {view === "shortcuts" && <Shortcuts />}
      {view === "settings" && <GeneralSettings settings={s} go={go} />}
      {view === "advanced" && <AdvancedSettings settings={s} go={go} />}
      {view === "keys" && <KeyMap settings={s} set={setSettings} />}
      {!view && mainView()}
    </div>
  );

  function mainView() {
    return (
      <>
        {siteItems.some((i) => i.status === "draft") && (
          <div class="row end">
            <button class="btn primary" onClick={() => rpc({ t: "send", site: site ?? undefined })}>
              Send drafts
            </button>
          </div>
        )}

        {snap.app === "missing" ? <InstallApp /> : !connected && <SessionCard snap={snap} />}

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
                <div class="muted small" style={{ padding: "16px 14px" }}>
                  No marks yet
                </div>
              )}
              {shown.map((it) => (
                <ItemCard key={it.id} item={it} tabId={tab?.id} />
              ))}
            </div>
          </>
        ) : (
          <div class="muted small">No website open</div>
        )}
      </>
    );
  }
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

function isConnected(snap: Snapshot): boolean {
  const se = snap.session;
  return !!se && !se.ended && !!se.link && se.tunnel !== "down" && se.tunnel !== "starting";
}

/** Labeled session status pill; clicking (or hovering) shows the session & agent prompt card. */
function SessionIndicator({ snap }: { snap: Snapshot }) {
  const [open, setOpen] = useState(false);
  const se = snap.session!;
  const label = se.agentConnected ? "Agent connected" : "Waiting for agent";
  const text = se.agentConnected ? "Connected" : "Copy link";
  return (
    <span class="session-ind" data-open={open ? "" : undefined} onMouseLeave={() => setOpen(false)}>
      <button
        class={`btn session-pill${se.agentConnected ? " on" : ""}`}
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
        {se.update && <span class="badge" aria-label="Update available" />}
      </button>
      <div class="session-pop">
        <SessionCard snap={snap} />
      </div>
    </span>
  );
}

function SessionCard({ snap }: { snap: Snapshot }) {
  const se = snap.session;
  const [copied, setCopied] = useState(false);
  const live = se && !se.ended;
  return (
    <div class="card" data-testid="session-card">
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
      {live && se.tunnel === "down" && (
        <div class="muted">
          {se.tunnelError?.startsWith("gave up") ? `The link couldn't be opened: ${se.tunnelError}` : `Reconnecting… ${se.tunnelError ?? ""}`}
        </div>
      )}
      {live && se.link && (
        <>
          <div class="prompt" data-testid="agent-prompt">
            {se.prompt}
          </div>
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
        <div class="notice" data-testid="update-notice">
          Fastmark {se.update.version} is available: run <code>fastmark update</code>.{" "}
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
    if (reply.current) {
      reply.current.value = "";
      reply.current.style.height = "";
    }
  };
  const canReply = ["sent", "claimed", "needs_input", "reopened"].includes(item.status);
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
        onInput={(e) => autoSize(e.target as HTMLTextAreaElement)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            send();
          }
        }}
      />
    </div>
  );

  return (
    <div
      class={`thread-item tone-${tone(item.status)}`}
      data-item={item.id}
      onClick={() => tabId !== undefined && rpc({ t: "focusItem", tabId, id: item.id })}
    >
      <div class="tl-row">
        <div class="tl-gutter">
          <span class="tl-avatar">Y</span>
          {(hasThread || hasRes) && <span class="tl-stem" />}
        </div>
        <div class="tl-content">
          <div class="tl-top">
            <span class="tl-name">You</span>
            {!hasThread && !hasRes ? (
              <span class="status-pill">
                <span class="dot" /> {statusLabel}
              </span>
            ) : (
              <span class="tl-loc">{loc}</span>
            )}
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
                    <button
                      class={`btn${ci === recIdx ? " primary" : ""}`}
                      onClick={() => rpc({ t: "reply", id: item.id, body: c })}
                    >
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
                <span class="dot" /> Resolved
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
                      onInput={(e) => autoSize(e.target as HTMLTextAreaElement)}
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

function SiteSettings({ site, settings }: { site: string; settings: Settings }) {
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
      <label class="opt check">
        <input type="checkbox" checked={screenshotsOn(settings, site)} onChange={(e) => patch({ screenshots: (e.target as HTMLInputElement).checked })} />
        Screenshots
      </label>
      <label class="opt check">
        <input type="checkbox" checked={errorCaptureOn(settings, site)} onChange={(e) => patch({ errorCapture: (e.target as HTMLInputElement).checked })} />
        Capture browser errors
      </label>
      <label class="opt check">
        <input type="checkbox" checked={!!cur.passKeysInMouse} onChange={(e) => patch({ passKeysInMouse: (e.target as HTMLInputElement).checked })} />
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

function GeneralSettings({ settings, go }: { settings: Settings; go: (v: View) => void }) {
  const set = (patch: Partial<Settings>) => rpc({ t: "setSettings", patch });
  const check = (key: keyof Settings, label: string) => (
    <label class="opt check">
      <input type="checkbox" checked={!!settings[key]} onChange={(e) => set({ [key]: (e.target as HTMLInputElement).checked } as Partial<Settings>)} />
      {label}
    </label>
  );
  return (
    <>
      <section class="card page">
        {check("allowQuestions", "Agents may ask questions")}
        {check("notifyQuestions", "Desktop notification for questions")}
        {check("copyPromptOnStart", "Copy agent prompt on session start")}
        {check("screenshots", "Screenshots")}
        <label class="opt">
          <span>Session idle timeout</span>
          <span class="row">
            <input
              class="field"
              style={{ width: "68px" }}
              type="number"
              min={2}
              max={120}
              value={settings.idleMinutes}
              onChange={(e) => set({ idleMinutes: Math.max(2, Math.min(120, Number((e.target as HTMLInputElement).value) || 10)) })}
            />
            <span class="muted small">min</span>
          </span>
        </label>
        <div class="opt">
          <span>Appearance</span>
          <div class="seg" role="radiogroup" aria-label="Appearance">
            {(["auto", "light", "dark"] as const).map((a) => (
              <button class="btn" aria-pressed={settings.appearance === a} onClick={() => set({ appearance: a })}>
                {a[0].toUpperCase() + a.slice(1)}
              </button>
            ))}
          </div>
        </div>
      </section>
      <nav class="menu-page">
        <NavRow label="Advanced" onClick={() => go("advanced")} />
      </nav>
    </>
  );
}

function AdvancedSettings({ settings, go }: { settings: Settings; go: (v: View) => void }) {
  const set = (patch: Partial<Settings>) => rpc({ t: "setSettings", patch });
  return (
    <>
      <section class="card page">
        <label class="opt check">
          <input type="checkbox" checked={settings.localOnly} onChange={(e) => set({ localOnly: (e.target as HTMLInputElement).checked })} />
          Local only (no tunnel; agents on this computer only). Applies to the next session.
        </label>
        <label class="opt">
          <span>Viewport presets</span>
          <input
            class="field"
            style={{ width: "180px" }}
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
        <label class="opt">
          <span>Keep resolved items</span>
          <span class="row">
            <input
              class="field"
              style={{ width: "68px" }}
              type="number"
              min={1}
              value={settings.retentionDays}
              onChange={(e) => set({ retentionDays: Math.max(1, Number((e.target as HTMLInputElement).value) || 30) })}
            />
            <span class="muted small">days</span>
          </span>
        </label>
      </section>
      <nav class="menu-page">
        <NavRow label="Keys" onClick={() => go("keys")} />
      </nav>
    </>
  );
}

const KEY_LABELS: Record<string, string> = {
  mouse: "Mouse",
  comment: "Comment",
  pick: "Pick",
  draw: "Draw",
  text: "Text",
  send: "Send drafts",
  panel: "Panel",
  hide: "Hide markup",
  help: "Key help",
  passthrough: "Pass next key",
  viewportRestore: "Restore viewport",
  narrow10: "Narrower 10 px",
  widen10: "Wider 10 px",
  narrow100: "Narrower 100 px",
  widen100: "Wider 100 px",
  swap: "Swap width and height",
  exactWidth: "Viewport toolbar",
};

/** Remap single-key shortcuts. A key already used by another action is refused. */
function KeyMap({ settings, set }: { settings: Settings; set: (p: Partial<Settings>) => void }) {
  const [err, setErr] = useState("");
  return (
    <section class="card page">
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
      {err && (
        <div class="small muted" role="alert">
          {err}
        </div>
      )}
    </section>
  );
}

/** Set while a menu page is open: Esc goes back instead of closing the panel. */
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
