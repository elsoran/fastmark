// Messages between the content script, panel, welcome page and service worker.
import type { Item, Point, Rect } from "./item";
import type { SessionState } from "./protocol";
import type { Settings } from "./settings";
import type { ViewportOp, ViewportState } from "../background/viewport";

export type AppStatus = "unknown" | "connecting" | "ready" | "missing" | "error";

export interface Snapshot {
  app: AppStatus;
  appError?: string;
  session: SessionState | null;
  settings: Settings;
}

/** Content / pages → service worker. */
export type Request =
  | { t: "snapshot" }
  | { t: "connect" }
  | { t: "items"; site?: string }
  | { t: "save"; item: Item; screenshots?: { role: "crop" | "before" | "after" | "viewport"; dataUrl: string; width: number; height: number }[] }
  | { t: "send"; site?: string }
  | { t: "reply"; id: string; body: string }
  | { t: "accept"; id: string }
  | { t: "reopen"; id: string; note?: string }
  | { t: "discard"; id: string }
  | { t: "activity" }
  | { t: "endSession" }
  | { t: "useLocalLink" }
  | { t: "switchTunnel"; mode: "cloudflare" | "ssh" | "custom"; command?: string; url?: string }
  | { t: "updateApp" }
  | { t: "setSettings"; patch: Partial<Settings> }
  | { t: "alwaysOn"; origin: string; on: boolean }
  | { t: "armTab"; tabId: number }
  | { t: "disarmTab"; tabId: number }
  | { t: "disarmSelf" }
  | { t: "capture"; req: { rect: Rect; viewportWidth: number; redact: Rect[]; mark?: Point; includeViewport?: boolean } }
  | { t: "zoom" }
  | { t: "viewport"; tabId?: number; op: ViewportOp }
  | { t: "viewportState"; tabId?: number }
  | { t: "focusWidth" }
  | { t: "toast"; text: string }
  | { t: "focusItem"; tabId: number; id: string }
  | { t: "copyPrompt"; site?: string }
  | { t: "siteLink"; site: string }
  | { t: "rotateSiteLink"; site: string }
  | { t: "shouldArm" };

/** Service worker → content / pages (broadcast). */
export type Broadcast =
  | { t: "state"; snapshot: Snapshot }
  | { t: "items"; items: Item[] }
  | { t: "item"; item: Item }
  | { t: "itemDeleted"; id: string }
  | { t: "toast"; text: string }
  | { t: "disarm" }
  | { t: "focusItem"; id: string }
  | { t: "focusWidth" }
  | { t: "command"; command: "send" }
  | { t: "viewport"; tabId?: number; state: ViewportState }
  | { t: "close" };
