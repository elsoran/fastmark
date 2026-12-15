// Settings and defaults (ARCHITECTURE.md: Settings).
import type { BridgeSettings } from "./protocol";

export type SendMode = "batch" | "live";
export type Appearance = "auto" | "light" | "dark";
export type TunnelMode = "cloudflare" | "ssh" | "custom";

export interface SiteSettings {
  alwaysOn?: boolean;
  screenshots?: boolean; // default on
  errorCapture?: boolean; // default: on for localhost, ask for other sites
  passKeysInMouse?: boolean;
}

export interface Settings {
  idleMinutes: number;
  allowQuestions: boolean;
  notifyQuestions: boolean;
  sendMode: SendMode;
  copyPromptOnStart: boolean;
  localOnly: boolean;
  tunnelMode: TunnelMode;
  tunnelCommand: string;
  tunnelUrl: string;
  screenshots: boolean;
  appearance: Appearance;
  presets: number[];
  retentionDays: number;
  keys: Record<string, string>;
  sites: Record<string, SiteSettings>;
}

export const DEFAULT_KEYS: Record<string, string> = {
  mouse: "m",
  comment: "c",
  pick: "p",
  draw: "d",
  text: "t",
  send: "s",
  panel: "l",
  hide: "h",
  help: "?",
  passthrough: "`",
  viewportRestore: "0",
  narrow10: "[",
  widen10: "]",
  narrow100: "{",
  widen100: "}",
  swap: "o",
  exactWidth: "w",
};

export const DEFAULT_SETTINGS: Settings = {
  idleMinutes: 60,
  allowQuestions: true,
  notifyQuestions: true,
  sendMode: "batch",
  copyPromptOnStart: true,
  localOnly: false,
  tunnelMode: "cloudflare",
  tunnelCommand: "",
  tunnelUrl: "",
  screenshots: true,
  appearance: "auto",
  presets: [375, 430, 768, 1024, 1280, 1440],
  retentionDays: 30,
  keys: DEFAULT_KEYS,
  sites: {},
};

export function withDefaults(s: Partial<Settings> | undefined): Settings {
  return {
    ...DEFAULT_SETTINGS,
    ...s,
    keys: { ...DEFAULT_KEYS, ...(s?.keys ?? {}) },
    sites: { ...(s?.sites ?? {}) },
    presets: s?.presets?.length === 6 ? s.presets : DEFAULT_SETTINGS.presets,
  };
}

export function bridgeSettings(s: Settings): BridgeSettings {
  const out: BridgeSettings = {
    idleMinutes: s.idleMinutes,
    allowQuestions: s.allowQuestions,
    localOnly: s.localOnly,
    retentionDays: s.retentionDays,
  };
  if (s.tunnelMode && s.tunnelMode !== "cloudflare") out.tunnelMode = s.tunnelMode;
  if (s.tunnelCommand?.trim()) out.tunnelCommand = s.tunnelCommand.trim();
  if (s.tunnelUrl?.trim()) out.tunnelUrl = s.tunnelUrl.trim();
  return out;
}

export function isLocalhost(origin: string): boolean {
  try {
    const h = new URL(origin).hostname;
    return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h.endsWith(".localhost");
  } catch {
    return false;
  }
}

/** Error capture: on by default on armed tabs; opt out per site in Menu → This site. */
export function errorCaptureOn(s: Settings, origin: string): boolean {
  return s.sites[origin]?.errorCapture !== false;
}

export function screenshotsOn(s: Settings, origin: string): boolean {
  return s.screenshots && s.sites[origin]?.screenshots !== false;
}
