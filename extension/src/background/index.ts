// Service worker: owns the bridge connection, the item cache, arming, commands,
// badges, notifications and clipboard. The open native port keeps it alive.
import { Bridge } from "./bridge";
import { capture } from "./capture";
import { isItem, isRecord, isStringArray } from "../shared/guards";
import type { Item } from "../shared/item";
import type { Broadcast, Request, Snapshot, AppStatus } from "../shared/messages";
import type { SessionState } from "../shared/protocol";
import { bridgeSettings, errorCaptureOn, parseSettings, withDefaults, type PanelMode, type Settings } from "../shared/settings";
import { originOf } from "../shared/url";

const VERSION = chrome.runtime.getManifest().version;
const BUILD_ID = __BUILD_ID__;

chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => {});

let storeUpdateVersion: string | undefined;
chrome.runtime.onUpdateAvailable?.addListener((details) => {
  storeUpdateVersion = details.version;
  broadcastState();
});

let settings: Settings = withDefaults(undefined);
const items = new Map<string, Item>();
const armed = new Set<number>();
interface PanelEntry {
  port: chrome.runtime.Port;
  popout: boolean;
  windowId?: number;
}
/** Open panel ports (native side panel or popout window), keyed by tabId. */
const panelPorts = new Map<number, Set<PanelEntry>>();
/** Popout window ids keyed by their target tabId. */
const popoutWindows = new Map<number, number>();
/** Tabs whose old panel is closing during a sidebar/popout switch (must stay armed). */
const switchingPanels = new Set<number>();
/** Tabs whose side panel is being auto-closed because the user activated an unarmed tab. */
const autoClosedSidePanels = new Set<number>();
let appStatus: AppStatus = "unknown";
let appError: string | undefined;
let extensionFilesUpdate = false;
let lastPromptSession = "";
let lastDeadLink = "";
let lastArmedSite: string | null = null;
let active = false;

const settingsReady = chrome.storage.local.get("settings").then(
  (r) => {
    settings = parseSettings(r.settings);
  },
  (e) => console.warn("fastmark: reading settings failed", e),
);
const armedReady = chrome.storage.session.get("armed").then(
  (r) => {
    const stored: unknown = r.armed;
    if (!Array.isArray(stored)) return;
    for (const id of stored) {
      if (typeof id === "number" && Number.isInteger(id)) armed.add(id);
    }
  },
  (e) => console.warn("fastmark: reading armed tabs failed", e),
);

const bridge = new Bridge(
  (name) => chrome.runtime.connectNative(name),
  {
    onStatus(s, err) {
      appStatus = s;
      appError = err;
      broadcastState();
    },
    onSession(state) {
      onSession(state);
    },
    onItem(item) {
      upsertCache(item);
    },
  },
  () => chrome.runtime.lastError?.message,
);

function snapshot(): Snapshot {
  return {
    app: appStatus,
    appError,
    session: bridge.session,
    settings,
    ...(extensionFilesUpdate ? { extensionFilesUpdate: true } : {}),
    ...(storeUpdateVersion ? { extensionUpdate: storeUpdateVersion } : {}),
  };
}

// ---------- broadcasting ----------

function broadcast(msg: Broadcast): void {
  chrome.runtime.sendMessage(msg).catch(() => {});
  for (const tabId of armed) chrome.tabs.sendMessage(tabId, msg).catch(() => {});
}

function broadcastState(): void {
  broadcast({ t: "state", snapshot: snapshot() });
}

/**
 * For unpacked extensions, Chrome reads files from whatever directory the user loaded.
 * Comparing the loaded build ID with this extension's own build.json detects on-disk
 * rebuilds regardless of where that directory lives; store/CRX builds update via Chrome.
 */
async function checkExtensionFiles(): Promise<void> {
  let changed = false;
  try {
    const self = await chrome.management.getSelf();
    if (self.installType === "development") {
      const resp = await fetch(chrome.runtime.getURL("build.json"), { cache: "no-store" });
      if (resp.ok) {
        const info: unknown = await resp.json();
        const id = isRecord(info) && typeof info.id === "string" ? info.id : "";
        changed = !!id && id !== BUILD_ID;
      }
    }
  } catch {
    changed = false;
  }
  if (changed !== extensionFilesUpdate) {
    extensionFilesUpdate = changed;
    broadcastState();
  }
}

void settingsReady.then(checkExtensionFiles);
setInterval(() => void checkExtensionFiles(), 2000);

function upsertCache(item: Item): void {
  const prev = items.get(item.id);
  // Updates can arrive out of order (a pushed thread change after our own status change): keep the newest.
  if (prev && item.updatedAt && prev.updatedAt && item.updatedAt < prev.updatedAt) return;
  if (item.status === "accepted") items.delete(item.id);
  else items.set(item.id, item);
  broadcast({ t: "item", item });
  if (item.status === "needs_input" && prev?.status !== "needs_input") notifyQuestion(item);
  updateBadge();
}

// ---------- session ----------

/** Connect the native bridge, which opens the tunnel without starting a review session yet. */
async function connectBridge(): Promise<boolean> {
  await settingsReady;
  return bridge.connect({ version: VERSION, settings: bridgeSettings(settings) });
}

/** Explicitly start the review session on one site (creates its link and agent prompt). */
async function startReview(site: string): Promise<boolean> {
  if (!(await connectBridge())) return false;
  lastArmedSite = site;
  const r = await bridge.request("session.start", { site });
  if (r.error) {
    console.warn("fastmark: starting session failed", r.error);
    return false;
  }
  return true;
}

async function ensureSiteLink(site: string): Promise<void> {
  if (!(await connectBridge())) return;
  if (!bridge.session?.started) return;
  if (!bridge.session.sites?.[site]) {
    await bridge.request("site.link", { site });
  }
}

function onSession(state: SessionState | null): void {
  broadcastState();
  if (!state || state.ended) {
    lastPromptSession = "";
    lastDeadLink = "";
  }
  if (!state || state.ended || !state.started || !state.link) return;
  // The bridge caps deadLinks history, so compare the newest entry rather than a count.
  const deadLink = state.deadLinks?.at(-1) ?? "";
  if (state.sessionId !== lastPromptSession) {
    // Wait for the active site's scoped prompt when we know which site was just armed.
    if (lastArmedSite && !state.sites?.[lastArmedSite]?.prompt) return;
    const promptText = (lastArmedSite && state.sites?.[lastArmedSite]?.prompt) || state.prompt;
    lastPromptSession = state.sessionId;
    lastDeadLink = deadLink;
    if (settings.copyPromptOnStart) {
      void copyText(promptText).then((ok) => {
        broadcast({ t: "toast", text: ok ? "Agent prompt copied" : "Session ready" });
      });
    }
  } else {
    // A retired link means the tunnel (or this site's link) moved to a new address.
    if (deadLink && deadLink !== lastDeadLink) broadcast({ t: "toast", text: "Link changed: copy the new agent prompt" });
    lastDeadLink = deadLink;
  }
}

function endSession(): void {
  lastPromptSession = "";
  bridge.disconnect("ended");
  broadcast({ t: "toast", text: "Session ended" });
}

// Keepalive: tells the bridge whether the reviewer was active since last time.
setInterval(() => {
  if (!bridge.connected) return;
  void bridge.request("keepalive", { active });
  active = false;
}, 20000);

// ---------- arming ----------

async function persistArmed(): Promise<void> {
  await chrome.storage.session.set({ armed: [...armed] });
}

function afterArm(origin: string): void {
  lastArmedSite = origin;
  void connectBridge().then(() => {
    if (bridge.session?.started && !bridge.session.ended) return ensureSiteLink(origin);
    return undefined;
  });
}

async function arm(tab: chrome.tabs.Tab): Promise<void> {
  if (tab.id === undefined) return;
  const origin = originOf(tab.url);
  if (!origin) {
    void chrome.notifications?.create({ type: "basic", iconUrl: "icons/128.png", title: "Fastmark", message: "Fastmark works on http and https pages." });
    return;
  }
  await settingsReady;
  // Mark armed first: the injected script asks "shouldArm" as soon as it runs.
  armed.add(tab.id);
  await persistArmed();
  try {
    if (errorCaptureOn(settings, origin)) {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["errors.js"], world: "MAIN", injectImmediately: true });
    }
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] });
  } catch (e) {
    console.warn("fastmark: inject failed", e);
    armed.delete(tab.id);
    await persistArmed();
    return;
  }
  updateBadge();
  afterArm(origin);
}

async function disarm(tabId: number): Promise<void> {
  chrome.tabs.sendMessage(tabId, { t: "disarm" } satisfies Broadcast).catch(() => {});
  armed.delete(tabId);
  await persistArmed();
  updateBadge();
}

function postClose(entry: PanelEntry): void {
  try {
    // chrome.runtime.Port.postMessage takes only the message; it is not window.postMessage.
    // oxlint-disable-next-line unicorn/require-post-message-target-origin
    entry.port.postMessage({ t: "close" } satisfies Broadcast);
  } catch {
    /* port closing */
  }
}

function closePanel(tabId: number): void {
  const entries = panelPorts.get(tabId);
  panelPorts.delete(tabId);
  if (entries) for (const entry of entries) postClose(entry);
  const winId = popoutWindows.get(tabId);
  if (winId !== undefined) {
    popoutWindows.delete(tabId);
    chrome.windows.remove(winId).catch(() => {});
  }
}

const panelPath = (tabId: number, popout = false) => `sidepanel/index.html?tab=${tabId}${popout ? "&popout=1" : ""}`;

function openSidebar(tabId: number): void {
  chrome.sidePanel?.setOptions({ tabId, path: panelPath(tabId), enabled: true }).catch(() => {});
  chrome.sidePanel?.open({ tabId }).catch(() => {});
}

function openPopout(tabId: number): void {
  void chrome.windows
    .create({ url: chrome.runtime.getURL(panelPath(tabId, true)), type: "popup", width: 420, height: 820 })
    .then((win) => {
      if (win?.id !== undefined) popoutWindows.set(tabId, win.id);
    })
    .catch((e) => console.warn("fastmark: opening panel window failed", e));
}

async function switchPanelMode(tabId: number, mode: PanelMode): Promise<void> {
  await settingsReady;
  await saveSettings({ panelMode: mode });
  switchingPanels.add(tabId);
  closePanel(tabId);
  if (mode === "popout") openPopout(tabId);
  else openSidebar(tabId);
  setTimeout(() => {
    switchingPanels.delete(tabId);
    if (!panelPorts.get(tabId)?.size && armed.has(tabId)) void disarm(tabId);
  }, 3000);
}

function openChosenPanel(tabId: number): void {
  // Open the chosen panel mode synchronously inside the user-gesture turn (before any await).
  if (settings.panelMode === "popout") openPopout(tabId);
  else openSidebar(tabId);
}

function toggleFastmark(tab: chrome.tabs.Tab): void {
  if (tab.id === undefined) return;
  const tabId = tab.id;
  if (panelPorts.get(tabId)?.size) {
    closePanel(tabId);
    void disarm(tabId);
    return;
  }
  if (armed.has(tabId)) {
    // Fastmark stayed armed on a tab whose native side panel auto-closed when
    // switching to an unarmed tab: reopening the panel keeps the tab armed.
    openChosenPanel(tabId);
    return;
  }
  openChosenPanel(tabId);
  void arm(tab);
}

chrome.tabs.onRemoved.addListener((tabId) => {
  closePanel(tabId);
  autoClosedSidePanels.delete(tabId);
  if (armed.delete(tabId)) void persistArmed();
});

// Switching to a tab that hasn't opened Fastmark must not leave its native
// side panel showing on that tab. Remember armed tabs whose side panel was
// auto-closed so their port disconnect does not disarm them.
chrome.tabs.onActivated.addListener(async ({ tabId, windowId }) => {
  await armedReady;
  const sideEntries = [...panelPorts.entries()].flatMap(([targetTabId, entries]) =>
    [...entries].filter((e) => !e.popout).map(() => targetTabId),
  );
  // Switching tabs hides the other tabs' side panels. Suppress those port
  // disconnects so the tab stays armed and its overlay survives a panel return.
  for (const targetTabId of sideEntries) {
    if (targetTabId === tabId) continue;
    autoClosedSidePanels.add(targetTabId);
    setTimeout(() => autoClosedSidePanels.delete(targetTabId), 2000);
  }
  if (armed.has(tabId) || !sideEntries.length) return;
  const closeSidePanel = chrome.sidePanel?.close;
  if (typeof closeSidePanel !== "function") return;
  try {
    await chrome.sidePanel.close({ tabId, windowId }).catch(() => chrome.sidePanel.close({ windowId }).catch(() => undefined));
  } catch {
    /* older Chrome or panel already closed */
  }
});

// After a reload or same-tab navigation, re-arm if we still may inject.
// content.js and errors.js are both idempotent, so injecting directly avoids a
// racy probe-then-inject round-trip while a reload is settling.
chrome.tabs.onUpdated.addListener(async (tabId, info, tab) => {
  await armedReady;
  if (info.status !== "complete" || !armed.has(tabId)) return;
  const origin = originOf(tab.url);
  if (!origin) {
    armed.delete(tabId);
    void persistArmed();
    return;
  }
  if (settings.sites[origin]?.alwaysOn) return; // registered scripts handle it
  await arm(tab);
});

// ---------- "always on for this site" ----------

function scriptIds(origin: string): { content: string; errors: string } {
  const key = btoa(origin).replace(/[^A-Za-z0-9]/g, "");
  return { content: `fm-content-${key}`, errors: `fm-errors-${key}` };
}

async function unregisterSiteScripts(origin: string): Promise<void> {
  const ids = scriptIds(origin);
  await chrome.scripting.unregisterContentScripts({ ids: [ids.content, ids.errors] }).catch(() => {});
}

async function registerSiteScripts(origin: string): Promise<void> {
  const ids = scriptIds(origin);
  const pattern = `${origin}/*`;
  await unregisterSiteScripts(origin);
  const scripts: chrome.scripting.RegisteredContentScript[] = [
    { id: ids.content, matches: [pattern], js: ["content.js"], runAt: "document_idle", persistAcrossSessions: true },
  ];
  if (errorCaptureOn(settings, origin)) {
    scripts.unshift({ id: ids.errors, matches: [pattern], js: ["errors.js"], runAt: "document_start", world: "MAIN", persistAcrossSessions: true });
  }
  await chrome.scripting.registerContentScripts(scripts);
}

async function setAlwaysOn(origin: string, on: boolean): Promise<boolean> {
  if (on) {
    const granted = await chrome.permissions.contains({ origins: [`${origin}/*`] });
    if (!granted) return false;
    await registerSiteScripts(origin);
  } else {
    await unregisterSiteScripts(origin);
  }
  const sites = { ...settings.sites, [origin]: { ...settings.sites[origin], alwaysOn: on } };
  await saveSettings({ sites });
  // The last Always-on site gives the all-site access back.
  if (!on && !Object.values(sites).some((s) => s.alwaysOn)) await chrome.permissions.remove({ origins: ["<all_urls>"] }).catch(() => {});
  return true;
}

// ---------- settings ----------

async function saveSettings(patch: Partial<Settings>): Promise<void> {
  await settingsReady;
  const prev = settings;
  settings = withDefaults({ ...settings, ...patch });
  await chrome.storage.local.set({ settings });
  if (bridge.connected) void bridge.request("settings.sync", bridgeSettings(settings));
  broadcastState();
  if (patch.sites) {
    for (const origin of new Set([...Object.keys(prev.sites), ...Object.keys(settings.sites)])) {
      if (!settings.sites[origin]?.alwaysOn) continue;
      if (errorCaptureOn(prev, origin) !== errorCaptureOn(settings, origin)) {
        await registerSiteScripts(origin).catch((e) => console.warn("fastmark: updating site scripts failed", e));
      }
    }
  }
}

// ---------- items ----------

function itemsFor(site?: string): Item[] {
  return [...items.values()].filter((i) => !site || i.site === site);
}

async function save(req: Extract<Request, { t: "save" }>): Promise<{ item?: Item; error?: string }> {
  if (!(await connectBridge())) return { error: "The Fastmark app is not running" };
  const item: Item = { ...req.item, screenshots: [...(req.item.screenshots ?? [])] };
  for (const s of req.screenshots ?? []) {
    const name = `${item.id}-${s.role}.png`;
    const data = s.dataUrl.slice(s.dataUrl.indexOf(",") + 1);
    const r = await bridge.request("blob.put", { name, data });
    if (r.error) return { error: `screenshot: ${r.error}` };
    item.screenshots = item.screenshots.filter((x) => x.role !== s.role);
    item.screenshots.push({ role: s.role, blob: name, width: s.width, height: s.height });
  }
  if (item.status === "draft" && settings.sendMode === "live") item.status = "sent";
  const r = await bridge.request("item.upsert", item);
  if (r.error) return { error: r.error };
  if (!isItem(r.item)) return { error: "The Fastmark app returned an invalid item" };
  upsertCache(r.item);
  return { item: r.item };
}

async function sendDrafts(site?: string): Promise<{ sent: number; error?: string }> {
  if (!(await connectBridge())) return { sent: 0, error: "The Fastmark app is not running" };
  const ids = itemsFor(site).filter((i) => i.status === "draft").map((i) => i.id);
  if (!ids.length) return { sent: 0 };
  const r = await bridge.request("item.send", { ids });
  return { sent: isStringArray(r.sent) ? r.sent.length : 0, error: r.error };
}

async function setStatus(id: string, status: Item["status"]): Promise<{ error?: string }> {
  const it = items.get(id);
  if (!it) return { error: "no such item" };
  if (!(await connectBridge())) return { error: "The Fastmark app is not running" };
  const r = await bridge.request("item.upsert", { ...it, status });
  if (r.error) return { error: r.error };
  if (!isItem(r.item)) return { error: "The Fastmark app returned an invalid item" };
  upsertCache(r.item);
  return {};
}

async function deleteItem(id: string): Promise<{ error?: string }> {
  const it = items.get(id);
  if (!it) return {};
  if (it.status === "resolved" || it.status === "accepted") return { error: "resolved items cannot be deleted" };
  if (!(await connectBridge())) return { error: "The Fastmark app is not running" };
  const r = await bridge.request("item.delete", { id });
  if (r.error) return { error: r.error };
  items.delete(id);
  broadcast({ t: "itemDeleted", id });
  updateBadge();
  return {};
}

async function reply(id: string, body: string): Promise<{ error?: string }> {
  if (!(await connectBridge())) return { error: "The Fastmark app is not running" };
  const r = await bridge.request("thread.append", { id, body });
  return { error: r.error };
}

// ---------- badge and notifications ----------

function updateBadge(): void {
  const n = [...items.values()].filter((i) => i.status === "needs_input").length;
  void chrome.action.setBadgeBackgroundColor({ color: "#8b5cf6" });
  void chrome.action.setBadgeText({ text: n ? String(n) : "" });
}

function notifyQuestion(item: Item): void {
  if (!settings.notifyQuestions) return;
  const q = item.thread.toReversed().find((m) => m.kind === "question");
  void chrome.notifications?.create(`q-${item.id}`, {
    type: "basic",
    iconUrl: "icons/128.png",
    title: "Your agent has a question",
    message: (q?.body ?? item.comment).slice(0, 200),
  });
}

chrome.notifications?.onClicked.addListener(async (nid) => {
  if (!nid.startsWith("q-")) return;
  await armedReady;
  const item = items.get(nid.slice(2));
  if (item) await showQuestion(item);
});

// ---------- question notifications ----------

/** A question notification was clicked: focus the item's tab and item. */
async function showQuestion(item: Item): Promise<void> {
  const tabs = await chrome.tabs.query({});
  const onSite = tabs.filter((t) => originOf(t.url) === item.site);
  let tab = onSite.find((t) => t.id !== undefined && armed.has(t.id)) ?? onSite[0];
  if (!tab) {
    tab = await chrome.tabs.create({ url: item.url });
  } else if (tab.id !== undefined) {
    await chrome.tabs.update(tab.id, { active: true });
    if (tab.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true });
  }
  if (tab.id === undefined) return;
  if (tab.status !== "complete") await loaded(tab.id);
  if (armed.has(tab.id)) {
    chrome.tabs.sendMessage(tab.id, { t: "focusItem", id: item.id } satisfies Broadcast).catch(() => {});
    return;
  }
  await chrome.tabs.create({ url: chrome.runtime.getURL(`sidepanel/index.html?tab=${tab.id}`), windowId: tab.windowId });
}

function loaded(tabId: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      chrome.tabs.onUpdated.removeListener(onUpd);
      clearTimeout(timer);
      resolve();
    };
    const onUpd = (id: number, info: chrome.tabs.OnUpdatedInfo) => id === tabId && info.status === "complete" && done();
    const timer = setTimeout(done, 15000);
    chrome.tabs.onUpdated.addListener(onUpd);
  });
}

// ---------- clipboard (offscreen document) ----------

async function copyText(text: string): Promise<boolean> {
  try {
    const has = await chrome.offscreen.hasDocument?.();
    if (!has) {
      await chrome.offscreen.createDocument({ url: "offscreen/index.html", reasons: [chrome.offscreen.Reason.CLIPBOARD], justification: "Copy the agent prompt" });
    }
    const r = await chrome.runtime.sendMessage({ t: "offscreen-copy", text });
    return !!r?.ok;
  } catch (e) {
    console.warn("fastmark: copy failed", e);
    return false;
  }
}

// ---------- entry points ----------

chrome.runtime.onInstalled.addListener((d) => {
  if (d.reason === "install") void chrome.tabs.create({ url: chrome.runtime.getURL("welcome/index.html") });
});

// One toggle (toolbar icon or Alt+Shift+M): opens or closes Fastmark + Side Panel together.
chrome.action.onClicked.addListener((tab) => {
  toggleFastmark(tab);
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === "arm" && tab) toggleFastmark(tab);
});

type IncomingMessage = Request | { t: "offscreen-copy"; text?: unknown };

chrome.runtime.onMessage.addListener((msg: IncomingMessage, sender, respond) => {
  if (msg.t === "offscreen-copy") return false;
  handle(msg, sender).then(respond, (e) => respond({ error: String(e) }));
  return true;
});

async function handle(msg: Request, sender: chrome.runtime.MessageSender): Promise<unknown> {
  await settingsReady;
  await armedReady;
  switch (msg.t) {
    case "snapshot":
      return snapshot();
    case "connect":
      return { ok: await connectBridge(), snapshot: snapshot() };
    case "startSession":
      active = true;
      if (!(await startReview(msg.site))) return { error: "Could not start the review session" };
      return { ok: true };
    case "setPanelMode":
      await switchPanelMode(msg.tabId, msg.mode);
      return {};
    case "shouldArm": {
      // Registered ("always on") content scripts ask whether to start.
      const tab = sender.tab;
      if (!tab?.id) return { arm: false };
      const origin = originOf(tab.url);
      const on = !!(origin && settings.sites[origin]?.alwaysOn) || armed.has(tab.id);
      if (on && !armed.has(tab.id)) {
        armed.add(tab.id);
        await persistArmed();
        if (origin) afterArm(origin);
        else void connectBridge();
      }
      return { arm: on };
    }
    case "items":
      return itemsFor(msg.site);
    case "save":
      active = true;
      return save(msg);
    case "send":
      active = true;
      return sendDrafts(msg.site);
    case "reply":
      active = true;
      return reply(msg.id, msg.body);
    case "accept":
      active = true;
      return setStatus(msg.id, "accepted");
    case "reopen": {
      active = true;
      // Note first, so an agent woken by the status change already sees it.
      if (msg.note?.trim()) {
        const n = await reply(msg.id, msg.note.trim());
        if (n.error) return n;
      }
      return setStatus(msg.id, "reopened");
    }
    case "discard":
      active = true;
      return deleteItem(msg.id);
    case "activity":
      active = true;
      return {};
    case "endSession":
      endSession();
      return {};
    case "useLocalLink":
      active = true;
      if (!(await connectBridge())) return { error: "The Fastmark app is not running" };
      return bridge.request("session.local", {});
    case "switchTunnel":
      active = true;
      if (!(await connectBridge())) return { error: "The Fastmark app is not running" };
      return bridge.request("session.tunnel", {
        mode: msg.mode,
        ...(msg.command ? { command: msg.command } : {}),
        ...(msg.url ? { url: msg.url } : {}),
      });
    case "updateApp":
      active = true;
      if (!(await connectBridge())) return { error: "The Fastmark app is not running" };
      return bridge.request("app.update", {});
    case "restartExtension":
      active = true;
      setTimeout(() => {
        try {
          chrome.runtime.reload();
        } catch (e) {
          console.warn("fastmark: extension reload failed", e);
        }
      }, 100);
      return { ok: true };
    case "setSettings":
      await saveSettings(msg.patch);
      return snapshot();
    case "alwaysOn":
      return { ok: await setAlwaysOn(msg.origin, msg.on) };
    case "armTab": {
      const tab = await chrome.tabs.get(msg.tabId);
      await arm(tab);
      return {};
    }
    case "disarmTab": {
      closePanel(msg.tabId);
      await disarm(msg.tabId);
      return {};
    }
    case "disarmSelf": {
      const tabId = sender.tab?.id;
      if (tabId !== undefined) {
        closePanel(tabId);
        await disarm(tabId);
      }
      return {};
    }
    case "focusItem":
      chrome.tabs.sendMessage(msg.tabId, { t: "focusItem", id: msg.id } satisfies Broadcast).catch(() => {});
      return {};
    case "copyPrompt": {
      const p = (msg.site && bridge.session?.sites?.[msg.site]?.prompt) || bridge.session?.prompt;
      return { ok: p ? await copyText(p) : false };
    }
    case "siteLink":
      active = true;
      if (!(await connectBridge())) return { error: "The Fastmark app is not running" };
      return bridge.request("site.link", { site: msg.site });
    case "rotateSiteLink":
      active = true;
      if (!(await connectBridge())) return { error: "The Fastmark app is not running" };
      return bridge.request("site.rotate", { site: msg.site });
    case "capture":
      return capture(sender.tab, msg.req);
    case "zoom":
      return sender.tab?.id !== undefined ? chrome.tabs.getZoom(sender.tab.id) : 1;
    case "toast":
      broadcast({ t: "toast", text: msg.text });
      return {};
    default:
      return { error: "unknown request" };
  }
}

// Native Side Panel / popout window connects as "panel:<tabId>" (or "panel" as a standalone tab).
chrome.runtime.onConnect.addListener((port) => {
  if (port.name === "panel" || port.name.startsWith("panel:")) {
    void connectBridge();
    port.postMessage({ t: "state", snapshot: snapshot() } satisfies Broadcast);
    if (port.name.startsWith("panel:")) {
      const tabId = Number(port.name.slice(6));
      if (Number.isInteger(tabId) && tabId > 0) {
        const popout = !!port.sender?.url?.includes("popout=1");
        const windowId = port.sender?.tab?.windowId;
        const entry: PanelEntry = { port, popout, windowId };
        let entries = panelPorts.get(tabId);
        if (!entries) {
          entries = new Set();
          panelPorts.set(tabId, entries);
        }
        entries.add(entry);
        switchingPanels.delete(tabId);
        if (popout && windowId !== undefined) popoutWindows.set(tabId, windowId);
        port.onDisconnect.addListener(() => {
          const current = panelPorts.get(tabId);
          if (current) {
            current.delete(entry);
            if (current.size === 0) panelPorts.delete(tabId);
          }
          if (popout && windowId !== undefined && popoutWindows.get(tabId) === windowId) popoutWindows.delete(tabId);
          if (!switchingPanels.has(tabId) && !autoClosedSidePanels.has(tabId) && !panelPorts.get(tabId)?.size && armed.has(tabId)) {
            void disarm(tabId);
          }
        });
      }
    }
  }
});

// Test seam for e2e builds only (Playwright can't click the toolbar or press
// browser-level shortcuts). Compiled out of release builds.
if (__E2E__) {
  Object.assign(globalThis, {
    fastmarkTest: {
      toggleArm: async (tabId: number) => {
        const tab = await chrome.tabs.get(tabId);
        await armedReady;
        if (armed.has(tabId)) await disarm(tabId);
        else await arm(tab);
      },
      start: async (tabId: number) => {
        const tab = await chrome.tabs.get(tabId);
        const origin = originOf(tab.url);
        if (origin) await startReview(origin);
      },
      command: async (name: string): Promise<void> => {
        if (name === "send") await sendDrafts();
        else if (name === "end-session") endSession();
      },
      session: () => bridge.session,
      settings: (patch: Partial<Settings>) => saveSettings(patch),
      status: () => appStatus,
    },
  });
}
