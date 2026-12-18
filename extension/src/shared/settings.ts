// Settings and defaults (ARCHITECTURE.md: Settings).
import { isBoolean, isFiniteNumber, isOneOf, isOptional, isRecord, isString } from "./guards";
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

const SEND_MODES: readonly SendMode[] = ["batch", "live"];
const APPEARANCES: readonly Appearance[] = ["auto", "light", "dark"];
const TUNNEL_MODES: readonly TunnelMode[] = ["cloudflare", "ssh", "custom"];

function isSiteSettings(value: unknown): value is SiteSettings {
  return (
    isRecord(value) &&
    isOptional(value.alwaysOn, isBoolean) &&
    isOptional(value.screenshots, isBoolean) &&
    isOptional(value.errorCapture, isBoolean) &&
    isOptional(value.passKeysInMouse, isBoolean)
  );
}

function isSiteSettingsMap(value: unknown): value is Record<string, SiteSettings> {
  return isRecord(value) && Object.values(value).every(isSiteSettings);
}

function isKeyMap(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every(isString);
}

function isPresetList(value: unknown): value is number[] {
  return Array.isArray(value) && value.length === 6 && value.every(isFiniteNumber);
}

/** Validate settings loaded from storage, keeping valid fields and filling the rest with defaults. */
export function parseSettings(raw: unknown): Settings {
  const s = isRecord(raw) ? raw : {};
  return withDefaults({
    ...(isFiniteNumber(s.idleMinutes) ? { idleMinutes: s.idleMinutes } : {}),
    ...(isBoolean(s.allowQuestions) ? { allowQuestions: s.allowQuestions } : {}),
    ...(isBoolean(s.notifyQuestions) ? { notifyQuestions: s.notifyQuestions } : {}),
    ...(isOneOf(s.sendMode, SEND_MODES) ? { sendMode: s.sendMode } : {}),
    ...(isBoolean(s.copyPromptOnStart) ? { copyPromptOnStart: s.copyPromptOnStart } : {}),
    ...(isBoolean(s.localOnly) ? { localOnly: s.localOnly } : {}),
    ...(isOneOf(s.tunnelMode, TUNNEL_MODES) ? { tunnelMode: s.tunnelMode } : {}),
    ...(isString(s.tunnelCommand) ? { tunnelCommand: s.tunnelCommand } : {}),
    ...(isString(s.tunnelUrl) ? { tunnelUrl: s.tunnelUrl } : {}),
    ...(isBoolean(s.screenshots) ? { screenshots: s.screenshots } : {}),
    ...(isOneOf(s.appearance, APPEARANCES) ? { appearance: s.appearance } : {}),
    ...(isPresetList(s.presets) ? { presets: s.presets } : {}),
    ...(isFiniteNumber(s.retentionDays) ? { retentionDays: s.retentionDays } : {}),
    ...(isKeyMap(s.keys) ? { keys: s.keys } : {}),
    ...(isSiteSettingsMap(s.sites) ? { sites: s.sites } : {}),
  });
}

export function withDefaults(s: Partial<Settings> | undefined): Settings {
  return {
    ...DEFAULT_SETTINGS,
    ...s,
    keys: { ...DEFAULT_KEYS, ...s?.keys },
    sites: { ...s?.sites },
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
