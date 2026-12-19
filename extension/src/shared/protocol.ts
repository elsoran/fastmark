// Extension ⇄ bridge native messaging protocol (ARCHITECTURE.md: Protocol).
import type { Item } from "./item";

export const HOST_NAME = "dev.fastmark.bridge";
export const PROTOCOL_VERSION = 1;

export const MESSAGE_TYPES = [
  "hello",
  "item.upsert",
  "item.delete",
  "item.send",
  "blob.put",
  "item.update",
  "thread.append",
  "session.state",
  "session.start",
  "session.local",
  "session.tunnel",
  "app.update",
  "settings.sync",
  "site.link",
  "site.rotate",
  "keepalive",
] as const;

export type MessageType = (typeof MESSAGE_TYPES)[number];

export interface Envelope<T = unknown> {
  v: 1;
  type: MessageType;
  id?: string;
  payload?: T;
}

export interface BridgeSettings {
  idleMinutes: number;
  allowQuestions: boolean;
  localOnly: boolean;
  retentionDays: number;
  tunnelMode?: "opentunnel" | "custom";
  tunnelCommand?: string;
  tunnelUrl?: string;
}

export interface SiteSession {
  link: string;
  prompt: string;
  agentConnected: boolean;
}

export interface SessionState {
  sessionId: string;
  /** Whether the reviewer has explicitly started a review session on a site. */
  started: boolean;
  link: string;
  prompt: string;
  tunnel: "provisioning" | "starting" | "up" | "down" | "off";
  tunnelError?: string;
  localOnly: boolean;
  agentConnected: boolean;
  deadLinks?: string[];
  ended: boolean;
  reason?: string;
  /** A newer release, when one is out (checked at most once a day). */
  update?: { version: string; url: string };
  /** Extension files on disk differ from the loaded build (restart to apply). */
  extensionUpdate?: boolean;
  /** Bridge binary on disk changed while running (restart to apply). */
  bridgeUpdate?: boolean;
  /** Per-site unique secret links sharing the active tunnel. */
  sites?: Record<string, SiteSession>;
}

export interface Requests {
  /** `check: true` only asks whether the app is installed: the bridge replies and exits without a session. */
  hello: { version: string; buildId?: string; settings?: BridgeSettings; check?: boolean };
  "item.upsert": Item;
  "item.delete": { id: string };
  "item.send": { ids: string[] };
  "blob.put": { name: string; data: string };
  "thread.append": { id: string; body: string };
  "settings.sync": BridgeSettings;
  "session.start": { site: string };
  "session.local": Record<string, never>;
  "session.tunnel": { mode?: string; command?: string; url?: string };
  "app.update": Record<string, never>;
  "site.link": { site: string };
  "site.rotate": { site: string };
  keepalive: { active: boolean };
}

export type Reply = { ok?: boolean; error?: string; [k: string]: unknown };

export function envelope<T>(type: MessageType, id: string | undefined, payload: T): Envelope<T> {
  return { v: PROTOCOL_VERSION, type, id, payload };
}

/** A reply from the bridge reuses the request's type and id. */
export function isReplyTo(e: Envelope, id: string): boolean {
  return e.id === id;
}
