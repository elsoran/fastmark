// Service worker: owns the bridge connection, the item cache, arming, commands,
// badges, notifications and clipboard. The open native port keeps it alive.
import { Bridge } from "./bridge";
import { capture } from "./capture";
import { ready as viewportReady, setOnDetached, stateOf, stopEmulation, viewportOp } from "./viewport";
import { isItem, isStringArray } from "../shared/guards";
import type { Item } from "../shared/item";
import type { Broadcast, Request, Snapshot, AppStatus } from "../shared/messages";
import type { SessionState } from "../shared/protocol";
import { bridgeSettings, errorCaptureOn, parseSettings, withDefaults, type Settings } from "../shared/settings";

const VERSION = chrome.runtime.getManifest().version;

chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => {});

let settings: Settings = withDefaults(undefined);
const items = new Map<string, Item>();
const armed = new Set<number>();
/** Open native side panel ports keyed by tabId (synchronous source of truth for toggle). */
const panelPorts = new Map<number, chrome.runtime.Port>();
let appStatus: AppStatus = "unknown";
let appError: string | undefined;
let lastPromptSession = "";
let lastArmedSite: string | null = null;
let active = false;

const settingsReady = chrome.storage.local.get("settings").then((r) => {
  settings = parseSettings(r.settings);
});
const armedReady = chrome.storage.session.get("armed").then((r) => {
  const stored: unknown = r.armed;
  if (!Array.isArray(stored)) return;
  for (const id of stored) {
    if (typeof id === "number" && Number.isInteger(id)) armed.add(id);
  }
});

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

async function ensureSiteLink(site: string): Promise<void> {
  if (!(await startSession())) return;
  if (!bridge.session?.sites?.[site]) {
    await bridge.request("site.link", { site });
  }
}

function onSession(state: SessionState | null): void {
  broadcastState();
  if (!state || state.ended || !state.link) return;
  if (state.sessionId !== lastPromptSession) {
    // Wait for the active site's scoped prompt when we know which site was just armed.
    if (lastArmedSite && !state.sites?.[lastArmedSite]?.prompt) return;
    const promptText = (lastArmedSite && state.sites?.[lastArmedSite]?.prompt) || state.prompt;
    lastPromptSession = state.sessionId;
    if (settings.copyPromptOnStart) {
      void copyText(promptText).then((ok) => {
        broadcast({ t: "toast", text: ok ? "Agent prompt copied" : "Session ready" });
      });
    }
  } else if ((state.deadLinks?.length ?? 0) > 0) {
    // The tunnel came back with a new address.
    broadcast({ t: "toast", text: "Link changed: copy the new agent prompt" });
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
  lastArmedSite = origin;
  void ensureSiteLink(origin);
}

// ---------- viewport ----------

setOnDetached((tabId) => {
  const msg = { t: "viewport", tabId, state: stateOf(tabId) } satisfies Broadcast;
  chrome.tabs.sendMessage(tabId, msg).catch(() => {});
  chrome.runtime.sendMessage(msg).catch(() => {});
});

async function disarm(tabId: number): Promise<void> {
  void stopEmulation(tabId);
  chrome.tabs.sendMessage(tabId, { t: "disarm" } satisfies Broadcast).catch(() => {});
  armed.delete(tabId);
  await persistArmed();
  updateBadge();
}

function toggleFastmark(tab: chrome.tabs.Tab): void {
  if (tab.id === undefined) return;
  const tabId = tab.id;
  const existing = panelPorts.get(tabId);
  if (existing || armed.has(tabId)) {
    panelPorts.delete(tabId);
    try {
      // chrome.runtime.Port.postMessage takes only the message; it is not window.postMessage.
      // oxlint-disable-next-line unicorn/require-post-message-target-origin
      existing?.postMessage({ t: "close" } satisfies Broadcast);
    } catch {
      /* port closing */
    }
    void disarm(tabId);
    return;
  }
  // Open native Side Panel synchronously inside the user-gesture turn (before any await).
  const path = `sidepanel/index.html?tab=${tabId}`;
  chrome.sidePanel?.setOptions({ tabId, path, enabled: true }).catch(() => {});
  chrome.sidePanel?.open({ tabId }).catch(() => {});
  void arm(tab);
}

chrome.tabs.onRemoved.addListener((tabId) => {
  panelPorts.delete(tabId);
  if (armed.delete(tabId)) void persistArmed();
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
  if (bridge.connected) void bridge.request("settings.sync", bridgeSettings(settings));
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
  if (!isItem(r.item)) return { error: "The Fastmark app returned an invalid item" };
  upsertCache(r.item);
  return { item: r.item };
}

async function sendDrafts(site?: string): Promise<{ sent: number; error?: string }> {
  if (!(await startSession())) return { sent: 0, error: "The Fastmark app is not running" };
  const ids = itemsFor(site).filter((i) => i.status === "draft").map((i) => i.id);
  if (!ids.length) return { sent: 0 };
  const r = await bridge.request("item.send", { ids });
  return { sent: isStringArray(r.sent) ? r.sent.length : 0, error: r.error };
}

async function setStatus(id: string, status: Item["status"]): Promise<{ error?: string }> {
  const it = items.get(id);
  if (!it) return { error: "no such item" };
  if (!(await startSession())) return { error: "The Fastmark app is not running" };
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
  if (!(await startSession())) return { error: "The Fastmark app is not running" };
  const r = await bridge.request("item.delete", { id });
  if (r.error) return { error: r.error };
  items.delete(id);
  broadcast({ t: "itemDeleted", id });
  updateBadge();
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
        if (origin) {
          lastArmedSite = origin;
          void ensureSiteLink(origin);
        } else {
          void startSession();
        }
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
      if (!(await startSession())) return { error: "The Fastmark app is not running" };
      return bridge.request("session.local", {});
    case "switchTunnel":
      active = true;
      if (!(await startSession())) return { error: "The Fastmark app is not running" };
      return bridge.request("session.tunnel", {
        mode: msg.mode,
        ...(msg.command ? { command: msg.command } : {}),
        ...(msg.url ? { url: msg.url } : {}),
      });
    case "updateApp":
      active = true;
      if (!(await startSession())) return { error: "The Fastmark app is not running" };
      return bridge.request("app.update", {});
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
      const port = panelPorts.get(msg.tabId);
      panelPorts.delete(msg.tabId);
      try {
        port?.postMessage({ t: "close" } satisfies Broadcast);
      } catch {
        /* closing */
      }
      await disarm(msg.tabId);
      return {};
    }
    case "disarmSelf": {
      const tabId = sender.tab?.id;
      if (tabId !== undefined) {
        const port = panelPorts.get(tabId);
        panelPorts.delete(tabId);
        try {
          port?.postMessage({ t: "close" } satisfies Broadcast);
        } catch {
          /* closing */
        }
        await disarm(tabId);
      }
      return {};
    }
    case "focusItem":
      chrome.tabs.sendMessage(msg.tabId, { t: "focusItem", id: msg.id } satisfies Broadcast).catch(() => {});
      return {};
    case "focusWidth":
      chrome.runtime.sendMessage({ t: "focusWidth" } satisfies Broadcast).catch(() => {});
      return {};
    case "copyPrompt": {
      const p = (msg.site && bridge.session?.sites?.[msg.site]?.prompt) || bridge.session?.prompt;
      return { ok: p ? await copyText(p) : false };
    }
    case "siteLink":
      active = true;
      if (!(await startSession())) return { error: "The Fastmark app is not running" };
      return bridge.request("site.link", { site: msg.site });
    case "rotateSiteLink":
      active = true;
      if (!(await startSession())) return { error: "The Fastmark app is not running" };
      return bridge.request("site.rotate", { site: msg.site });
    case "capture":
      return capture(sender.tab, msg.req);
    case "zoom":
      return sender.tab?.id !== undefined ? chrome.tabs.getZoom(sender.tab.id) : 1;
    case "viewport": {
      const targetTab = msg.tabId !== undefined ? await chrome.tabs.get(msg.tabId).catch(() => undefined) : sender.tab;
      const res = await viewportOp(targetTab, msg.op, settings.presets);
      if (targetTab?.id !== undefined) {
        const b = { t: "viewport", tabId: targetTab.id, state: stateOf(targetTab.id) } satisfies Broadcast;
        chrome.tabs.sendMessage(targetTab.id, b).catch(() => {});
        chrome.runtime.sendMessage(b).catch(() => {});
      }
      return res;
    }
    case "viewportState": {
      await viewportReady();
      const tabId = msg.tabId ?? sender.tab?.id;
      return stateOf(tabId);
    }
    case "toast":
      broadcast({ t: "toast", text: msg.text });
      return {};
    default:
      return { error: "unknown request" };
  }
}

// Native Side Panel connects as "panel:<tabId>" (or "panel" when opened as a standalone tab).
chrome.runtime.onConnect.addListener((port) => {
  if (port.name === "panel" || port.name.startsWith("panel:")) {
    void startSession();
    port.postMessage({ t: "state", snapshot: snapshot() } satisfies Broadcast);
    if (port.name.startsWith("panel:")) {
      const tabId = Number(port.name.slice(6));
      if (Number.isInteger(tabId) && tabId > 0) {
        panelPorts.set(tabId, port);
        port.onDisconnect.addListener(() => {
          if (panelPorts.get(tabId) === port) {
            panelPorts.delete(tabId);
            if (armed.has(tabId)) void disarm(tabId);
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
