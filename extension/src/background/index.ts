// Service worker: owns the bridge connection, the item cache, arming, commands,
// badges, notifications and clipboard. The open native port keeps it alive.
import { Bridge, type PortLike } from "./bridge";
import { capture, type CaptureRequest } from "./capture";
import { ready as viewportReady, setOnDetached, stateOf, stopEmulation, viewportOp, type ViewportOp } from "./viewport";
import type { Item } from "../shared/item";
import type { Broadcast, Request, Snapshot, AppStatus } from "../shared/messages";
import type { SessionState } from "../shared/protocol";
import { bridgeSettings, errorCaptureOn, withDefaults, type Settings } from "../shared/settings";
import { panelAllowed } from "../shared/panel";

const VERSION = chrome.runtime.getManifest().version;

let settings: Settings = withDefaults(undefined);
const items = new Map<string, Item>();
const armed = new Set<number>();
let appStatus: AppStatus = "unknown";
let appError: string | undefined;
let lastPromptSession = "";
let active = false;

const settingsReady = chrome.storage.local.get("settings").then((r) => {
  settings = withDefaults(r.settings as Partial<Settings> | undefined);
});
const armedReady = chrome.storage.session.get("armed").then((r) => {
  for (const id of (r.armed as number[] | undefined) ?? []) armed.add(id);
});

const bridge = new Bridge(
  (name) => chrome.runtime.connectNative(name) as unknown as PortLike,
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
  return { app: appStatus, appError, session: bridge.session, settings };
}

// ---------- broadcasting ----------

function broadcast(msg: Broadcast): void {
  chrome.runtime.sendMessage(msg).catch(() => {});
  for (const tabId of armed) chrome.tabs.sendMessage(tabId, msg).catch(() => {});
}

function broadcastState(): void {
  broadcast({ t: "state", snapshot: snapshot() });
}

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

async function startSession(): Promise<boolean> {
  await settingsReady;
  return bridge.connect({ version: VERSION, settings: bridgeSettings(settings) });
}

function onSession(state: SessionState | null): void {
  broadcastState();
  if (!state || state.ended || !state.link) return;
  if (state.sessionId !== lastPromptSession) {
    lastPromptSession = state.sessionId;
    if (settings.copyPromptOnStart) {
      copyText(state.prompt).then((ok) => {
        broadcast({ t: "toast", text: ok ? "Agent prompt copied" : "Session ready" });
      });
    }
  } else if ((state.deadLinks?.length ?? 0) > 0) {
    // The tunnel came back with a new address.
    broadcast({ t: "toast", text: "Link changed: copy the new agent prompt" });
  }
}

function endSession(): void {
  bridge.disconnect("ended");
  broadcast({ t: "toast", text: "Session ended" });
}

// Keepalive: tells the bridge whether the reviewer was active since last time.
setInterval(() => {
  if (!bridge.connected) return;
  bridge.request("keepalive", { active });
  active = false;
}, 20000);

// ---------- arming ----------

function originOf(url?: string): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return u.origin;
  } catch {
    return null;
  }
}

async function persistArmed(): Promise<void> {
  await chrome.storage.session.set({ armed: [...armed] });
}

async function arm(tab: chrome.tabs.Tab): Promise<void> {
  if (tab.id === undefined) return;
  const origin = originOf(tab.url);
  if (!origin) {
    chrome.notifications?.create({ type: "basic", iconUrl: "icons/128.png", title: "Fastmark", message: "Fastmark works on http and https pages." });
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
  startSession();
}

// ---------- viewport ----------

let pendingViewport: { tabId: number; op: ViewportOp } | null = null;

/** The debugger permission needs a click on an extension page: open a small window for it. */
async function askForDebugger(tabId: number, op: ViewportOp): Promise<void> {
  pendingViewport = { tabId, op };
  await chrome.windows.create({ url: chrome.runtime.getURL("permit/index.html"), type: "popup", width: 440, height: 260 });
}

async function permitDone(granted: boolean): Promise<object> {
  const p = pendingViewport;
  pendingViewport = null;
  if (!granted || !p) return {};
  const tab = await chrome.tabs.get(p.tabId).catch(() => undefined);
  if (!tab) return {};
  await chrome.tabs.update(p.tabId, { active: true });
  const state = await viewportOp(tab, p.op, settings.presets);
  chrome.tabs.sendMessage(p.tabId, { t: "viewport", state } satisfies Broadcast).catch(() => {});
  return {};
}

setOnDetached((tabId) => {
  chrome.tabs.sendMessage(tabId, { t: "viewport", state: stateOf(tabId) } satisfies Broadcast).catch(() => {});
});

async function disarm(tabId: number): Promise<void> {
  stopEmulation(tabId);
  chrome.tabs.sendMessage(tabId, { t: "disarm" } satisfies Broadcast).catch(() => {});
  armed.delete(tabId);
  await persistArmed();
  await dropPanelToken(tabId);
  updateBadge();
}

async function dropPanelToken(tabId: number): Promise<void> {
  const tokens = await panelTokens();
  if (!(tabId in tokens)) return;
  delete tokens[tabId];
  await chrome.storage.session.set({ panelTokens: tokens });
}

async function toggleArm(tab: chrome.tabs.Tab): Promise<void> {
  await armedReady;
  if (tab.id !== undefined && armed.has(tab.id)) await disarm(tab.id);
  else await arm(tab);
}

chrome.tabs.onRemoved.addListener((tabId) => {
  if (armed.delete(tabId)) persistArmed();
  dropPanelToken(tabId);
});

// After a reload or same-tab navigation, re-arm if we still may inject.
chrome.tabs.onUpdated.addListener(async (tabId, info, tab) => {
  await armedReady;
  if (info.status !== "complete" || !armed.has(tabId)) return;
  const origin = originOf(tab.url);
  if (origin && settings.sites[origin]?.alwaysOn) return; // registered scripts handle it
  try {
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId }, func: () => !!(window as unknown as { __fastmark?: boolean }).__fastmark });
    if (!result) await arm(tab);
  } catch {
    armed.delete(tabId);
    persistArmed();
  }
});

// ---------- "always on for this site" ----------

function scriptIds(origin: string): { content: string; errors: string } {
  const key = btoa(origin).replace(/[^A-Za-z0-9]/g, "");
  return { content: `gm-content-${key}`, errors: `gm-errors-${key}` };
}

async function setAlwaysOn(origin: string, on: boolean): Promise<boolean> {
  const ids = scriptIds(origin);
  const pattern = `${origin}/*`;
  await chrome.scripting.unregisterContentScripts({ ids: [ids.content, ids.errors] }).catch(() => {});
  if (on) {
    const granted = await chrome.permissions.contains({ origins: [pattern] });
    if (!granted) return false;
    const scripts: chrome.scripting.RegisteredContentScript[] = [
      { id: ids.content, matches: [pattern], js: ["content.js"], runAt: "document_idle", persistAcrossSessions: true },
    ];
    if (errorCaptureOn(settings, origin)) {
      scripts.unshift({ id: ids.errors, matches: [pattern], js: ["errors.js"], runAt: "document_start", world: "MAIN", persistAcrossSessions: true });
    }
    await chrome.scripting.registerContentScripts(scripts);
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
  settings = withDefaults({ ...settings, ...patch });
  await chrome.storage.local.set({ settings });
  if (bridge.connected) bridge.request("settings.sync", bridgeSettings(settings));
  broadcastState();
}

// ---------- items ----------

function itemsFor(site?: string): Item[] {
  return [...items.values()].filter((i) => !site || i.site === site);
}

async function save(req: Extract<Request, { t: "save" }>): Promise<{ item?: Item; error?: string }> {
  if (!(await startSession())) return { error: "The Fastmark app is not running" };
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
  const saved = r.item as Item;
  upsertCache(saved);
  return { item: saved };
}

async function sendDrafts(site?: string): Promise<{ sent: number; error?: string }> {
  if (!(await startSession())) return { sent: 0, error: "The Fastmark app is not running" };
  const ids = itemsFor(site).filter((i) => i.status === "draft").map((i) => i.id);
  if (!ids.length) return { sent: 0 };
  const r = await bridge.request("item.send", { ids });
  return { sent: ((r.sent as string[] | null) ?? []).length, error: r.error };
}

async function setStatus(id: string, status: Item["status"]): Promise<{ error?: string }> {
  const it = items.get(id);
  if (!it) return { error: "no such item" };
  if (!(await startSession())) return { error: "The Fastmark app is not running" };
  const r = await bridge.request("item.upsert", { ...it, status });
  if (r.error) return { error: r.error };
  upsertCache(r.item as Item);
  return {};
}

async function reply(id: string, body: string): Promise<{ error?: string }> {
  if (!(await startSession())) return { error: "The Fastmark app is not running" };
  const r = await bridge.request("thread.append", { id, body });
  return { error: r.error };
}

// ---------- badge and notifications ----------

function updateBadge(): void {
  const n = [...items.values()].filter((i) => i.status === "needs_input").length;
  chrome.action.setBadgeBackgroundColor({ color: "#8b5cf6" });
  chrome.action.setBadgeText({ text: n ? String(n) : "" });
}

function notifyQuestion(item: Item): void {
  if (!settings.notifyQuestions) return;
  const q = [...item.thread].reverse().find((m) => m.kind === "question");
  chrome.notifications?.create(`q-${item.id}`, {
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

// ---------- panel (in-page slide-over) ----------

/** Tabs whose overlay should open the panel as soon as it starts. */
const panelPending = new Set<number>();

/** Tokens the overlays registered for their panel frames, by tab (ARCHITECTURE.md: Panel and threads). */
async function panelTokens(): Promise<Record<string, string>> {
  return ((await chrome.storage.session.get("panelTokens")).panelTokens as Record<string, string> | undefined) ?? {};
}

/** Open the panel on a tab: tell its overlay, or arm the tab and open it on start. */
async function openPanelOn(tab: chrome.tabs.Tab): Promise<boolean> {
  if (tab.id === undefined) return false;
  if (armed.has(tab.id)) {
    return chrome.tabs.sendMessage(tab.id, { t: "panel", open: true } satisfies Broadcast).then(
      () => true,
      () => false,
    );
  }
  panelPending.add(tab.id);
  await arm(tab);
  if (armed.has(tab.id)) return true;
  panelPending.delete(tab.id);
  return false;
}

/** A question notification was clicked: show the item's site with the panel open. */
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
  if (await openPanelOn(tab)) {
    chrome.tabs.sendMessage(tab.id, { t: "focusItem", id: item.id } satisfies Broadcast).catch(() => {});
    return;
  }
  // No access to the page (not armed, no host permission): show the panel as a tab.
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
  if (d.reason === "install") chrome.tabs.create({ url: chrome.runtime.getURL("welcome/index.html") });
});

// The toolbar icon arms the tab; on an armed tab it opens or closes the panel.
// Alt+Shift+G (and the panel's "Turn off") disarm.
chrome.action.onClicked.addListener(async (tab) => {
  await armedReady;
  if (tab.id !== undefined && armed.has(tab.id)) chrome.tabs.sendMessage(tab.id, { t: "panel" } satisfies Broadcast).catch(() => {});
  else await arm(tab);
});

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command === "arm" && tab) await toggleArm(tab);
  if (command === "send") {
    const r = await sendDrafts();
    broadcast({ t: "toast", text: r.error ?? (r.sent ? `Sent ${r.sent} item${r.sent === 1 ? "" : "s"}` : "No drafts to send") });
  }
  if (command === "end-session") endSession();
});

chrome.runtime.onMessage.addListener((msg: Request & { t: string }, sender, respond) => {
  if ((msg.t as string) === "offscreen-copy") return false;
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
      return { ok: await startSession(), snapshot: snapshot() };
    case "shouldArm": {
      // Registered ("always on") content scripts ask whether to start.
      const tab = sender.tab;
      if (!tab?.id) return { arm: false };
      const origin = originOf(tab.url);
      const on = !!(origin && settings.sites[origin]?.alwaysOn) || armed.has(tab.id);
      if (on && !armed.has(tab.id)) {
        armed.add(tab.id);
        await persistArmed();
        startSession();
      }
      const panel = panelPending.delete(tab.id);
      return { arm: on, panel };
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
        if ((n as { error?: string }).error) return n;
      }
      return setStatus(msg.id, "reopened");
    }
    case "activity":
      active = true;
      return {};
    case "endSession":
      endSession();
      return {};
    case "setSettings":
      await saveSettings(msg.patch);
      return snapshot();
    case "alwaysOn":
      return { ok: await setAlwaysOn(msg.origin, msg.on) };
    case "errorCapture": {
      // The overlay's answer to "record this site's errors?" for the sender's site.
      const tab = sender.tab;
      if (!tab?.id || !tab.url) return {};
      const origin = new URL(tab.url).origin;
      await saveSettings({ sites: { ...settings.sites, [origin]: { ...settings.sites[origin], errorCapture: msg.on } } });
      if (msg.on) await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["errors.js"], world: "MAIN", injectImmediately: true }).catch(() => {});
      if (settings.sites[origin]?.alwaysOn) await setAlwaysOn(origin, true);
      return {};
    }
    case "armTab": {
      const tab = await chrome.tabs.get(msg.tabId);
      await arm(tab);
      return {};
    }
    case "panelToken": {
      // The overlay registers its panel frame's token; only that frame renders.
      const tabId = sender.tab?.id;
      if (tabId === undefined || !armed.has(tabId)) return { error: "not armed" };
      const tokens = await panelTokens();
      await chrome.storage.session.set({ panelTokens: { ...tokens, [tabId]: msg.token } });
      return { tabId };
    }
    case "panelCheck": {
      const p = { tabId: msg.tabId, token: msg.token, framed: msg.framed };
      const tokens = await panelTokens();
      return { ok: panelAllowed(p, p.tabId === null ? undefined : tokens[p.tabId]) };
    }
    case "disarmTab":
      await disarm(msg.tabId);
      return {};
    case "focusItem":
      chrome.tabs.sendMessage(msg.tabId, { t: "focusItem", id: msg.id } satisfies Broadcast).catch(() => {});
      return {};
    case "copyPrompt":
      return { ok: bridge.session?.prompt ? await copyText(bridge.session.prompt) : false };
    case "capture":
      return capture(sender.tab, msg.req as CaptureRequest);
    case "zoom":
      return sender.tab?.id !== undefined ? chrome.tabs.getZoom(sender.tab.id) : 1;
    case "viewport": {
      const r = await viewportOp(sender.tab, msg.op, settings.presets);
      if (r.needsPermission && sender.tab?.id !== undefined) askForDebugger(sender.tab.id, msg.op);
      return r;
    }
    case "viewportState":
      await viewportReady();
      return stateOf(sender.tab?.id);
    case "permitDone":
      return permitDone(msg.granted);
    case "toast":
      broadcast({ t: "toast", text: msg.text });
      return {};
    default:
      return { error: "unknown request" };
  }
}

// Panel and welcome pages connect a port while open; opening them starts a session.
chrome.runtime.onConnect.addListener((port) => {
  if (port.name === "panel") {
    startSession();
    port.postMessage({ t: "state", snapshot: snapshot() } satisfies Broadcast);
  }
});

// Test seam for e2e builds only (Playwright can't click the toolbar or press
// browser-level shortcuts). Compiled out of release builds.
if (__E2E__) {
  (self as unknown as { fastmarkTest: unknown }).fastmarkTest = {
    toggleArm: async (tabId: number) => toggleArm(await chrome.tabs.get(tabId)),
    command: async (name: string) => {
      if (name === "send") return sendDrafts();
      if (name === "end-session") return endSession();
    },
    session: () => bridge.session,
    settings: (patch: Partial<Settings>) => saveSettings(patch),
    status: () => appStatus,
  };
}
