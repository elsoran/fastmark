// Settings and defaults (ARCHITECTURE.md: Settings).
import { isBoolean, isFiniteNumber, isOneOf, isOptional, isRecord, isString } from "./guards";
import type { BridgeSettings } from "./protocol";

export type SendMode = "batch" | "live";
export type Appearance = "auto" | "light" | "dark";
export type TunnelMode = "opentunnel" | "custom";
export type PanelMode = "sidebar" | "popout";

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
  panelMode: PanelMode;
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
};

export const DEFAULT_SETTINGS: Settings = {
  idleMinutes: 60,
  allowQuestions: true,
  notifyQuestions: true,
  sendMode: "batch",
  copyPromptOnStart: true,
  localOnly: false,
  tunnelMode: "opentunnel",
  tunnelCommand: "",
  tunnelUrl: "",
  screenshots: true,
  appearance: "auto",
  panelMode: "sidebar",
  retentionDays: 30,
  keys: DEFAULT_KEYS,
  sites: {},
};

const SEND_MODES: readonly SendMode[] = ["batch", "live"];
const APPEARANCES: readonly Appearance[] = ["auto", "light", "dark"];
const PANEL_MODES: readonly PanelMode[] = ["sidebar", "popout"];
/** Legacy stored values "cloudflare" and "ssh" silently migrate to the managed OpenTunnel mode. */
function parseTunnelMode(value: unknown): TunnelMode | undefined {
  if (value === "custom") return "custom";
  if (value === "opentunnel" || value === "cloudflare" || value === "ssh") return "opentunnel";
  return undefined;
}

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
    ...(parseTunnelMode(s.tunnelMode) ? { tunnelMode: parseTunnelMode(s.tunnelMode) } : {}),
    ...(isString(s.tunnelCommand) ? { tunnelCommand: s.tunnelCommand } : {}),
    ...(isString(s.tunnelUrl) ? { tunnelUrl: s.tunnelUrl } : {}),
    ...(isBoolean(s.screenshots) ? { screenshots: s.screenshots } : {}),
    ...(isOneOf(s.appearance, APPEARANCES) ? { appearance: s.appearance } : {}),
    ...(isOneOf(s.panelMode, PANEL_MODES) ? { panelMode: s.panelMode } : {}),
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
  };
}

export function bridgeSettings(s: Settings): BridgeSettings {
  const out: BridgeSettings = {
    idleMinutes: s.idleMinutes,
    allowQuestions: s.allowQuestions,
    localOnly: s.localOnly,
    retentionDays: s.retentionDays,
    tunnelMode: s.tunnelMode === "custom" ? "custom" : "opentunnel",
  };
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
