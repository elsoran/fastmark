// Messages between the content script, panel, welcome page and service worker.
import type { Item, Point, Rect } from "./item";
import type { SessionState } from "./protocol";
import type { PanelMode, Settings } from "./settings";

export type AppStatus = "unknown" | "connecting" | "ready" | "missing" | "error";

export interface Snapshot {
  app: AppStatus;
  appError?: string;
  session: SessionState | null;
  settings: Settings;
  /** Unpacked extension files on disk differ from the loaded build (restart to apply). */
  extensionFilesUpdate?: boolean;
  /** Version of a Chrome Web Store extension update waiting for a restart. */
  extensionUpdate?: string;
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
  | { t: "startSession"; site: string }
  | { t: "endSession" }
  | { t: "setPanelMode"; tabId: number; mode: PanelMode }
  | { t: "useLocalLink" }
  | { t: "switchTunnel"; mode: "opentunnel" | "custom"; command?: string; url?: string }
  | { t: "updateApp" }
  | { t: "restartExtension" }
  | { t: "setSettings"; patch: Partial<Settings> }
  | { t: "alwaysOn"; origin: string; on: boolean }
  | { t: "armTab"; tabId: number }
  | { t: "disarmTab"; tabId: number }
  | { t: "disarmSelf" }
  | { t: "capture"; req: { rect: Rect; viewportWidth: number; redact: Rect[]; mark?: Point; includeViewport?: boolean } }
  | { t: "zoom" }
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
  | { t: "command"; command: "send" }
  | { t: "close" };
