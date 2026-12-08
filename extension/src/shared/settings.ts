// Settings and defaults (ARCHITECTURE.md: Settings).
import type { BridgeSettings } from "./protocol";

export type SendMode = "batch" | "live";
export type Theme = "glass" | "solid";
export type Appearance = "auto" | "light" | "dark";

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
  screenshots: boolean;
  theme: Theme;
  appearance: Appearance;
  accent: string;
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
  idleMinutes: 10,
  allowQuestions: true,
  notifyQuestions: true,
  sendMode: "batch",
  copyPromptOnStart: true,
  localOnly: false,
  screenshots: true,
  theme: "glass",
  appearance: "auto",
  accent: "#2f80ed",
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
  return { idleMinutes: s.idleMinutes, allowQuestions: s.allowQuestions, localOnly: s.localOnly, retentionDays: s.retentionDays };
}

export function isLocalhost(origin: string): boolean {
  try {
    const h = new URL(origin).hostname;
    return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h.endsWith(".localhost");
  } catch {
    return false;
  }
}

/** Error capture: per-site toggle; default on for localhost, otherwise off until the reviewer allows it. */
export function errorCaptureOn(s: Settings, origin: string): boolean {
  const v = s.sites[origin]?.errorCapture;
  return v ?? isLocalhost(origin);
}

export function screenshotsOn(s: Settings, origin: string): boolean {
  return s.screenshots && s.sites[origin]?.screenshots !== false;
}
