import { describe, expect, it } from "vitest";
import { isULID, ulid } from "../src/shared/ulid";
import { DEFAULT_SETTINGS, bridgeSettings, errorCaptureOn, parseSettings, withDefaults } from "../src/shared/settings";
import { sortForList, filterItems, type Item } from "../src/shared/item";
import { originOf } from "../src/shared/url";
import { detectOS, installCommand } from "../src/ui/install";

const mk = (id: string, status: Item["status"]): Item => ({
  id,
  kind: "comment",
  status,
  comment: "",
  site: "https://example.test",
  url: "https://example.test/",
  title: "Example",
  viewport: { width: 1280, height: 800, dpr: 1, zoom: 1, emulated: false, mobile: false, colorScheme: "light" },
  targets: [],
  anchor: { selector: "body", docPoint: { x: 0, y: 0 } },
  screenshots: [],
  errors: [],
  thread: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

describe("ulid", () => {
  it("is 26 Crockford chars and time-ordered", () => {
    const a = ulid(1000);
    const b = ulid(2000);
    expect(isULID(a)).toBe(true);
    expect(a < b).toBe(true);
    expect(ulid(0, () => new Uint8Array(10))).toBe("0".repeat(26));
  });
});

describe("settings", () => {
  it("captures errors by default on armed tabs with per-site opt-out", () => {
    const s = withDefaults(undefined);
    expect(errorCaptureOn(s, "http://localhost:3000")).toBe(true);
    expect(errorCaptureOn(s, "https://staging.example.dev")).toBe(true);
    expect(errorCaptureOn({ ...s, sites: { "https://staging.example.dev": { errorCapture: false } } }, "https://staging.example.dev")).toBe(false);
    expect(s.appearance).toBe("auto");
  });

  it("parses stored settings and keeps valid fields", () => {
    const s = parseSettings({
      idleMinutes: 15,
      allowQuestions: false,
      appearance: "neon",
      panelMode: "popout",
      sites: { "https://staging.example.dev": { screenshots: false } },
    });
    expect(s.idleMinutes).toBe(15);
    expect(s.allowQuestions).toBe(false);
    expect(s.appearance).toBe(DEFAULT_SETTINGS.appearance);
    expect(s.panelMode).toBe("popout");
    expect(parseSettings({ panelMode: "floating" }).panelMode).toBe(DEFAULT_SETTINGS.panelMode);
    expect(s.sites).toEqual({ "https://staging.example.dev": { screenshots: false } });
    expect(parseSettings("not an object")).toEqual(DEFAULT_SETTINGS);
  });

  it("defaults to OpenTunnel and migrates legacy tunnel modes", () => {
    expect(DEFAULT_SETTINGS.tunnelMode).toBe("opentunnel");
    expect(withDefaults(undefined).tunnelMode).toBe("opentunnel");
    expect(parseSettings({ tunnelMode: "cloudflare" }).tunnelMode).toBe("opentunnel");
    expect(parseSettings({ tunnelMode: "ssh" }).tunnelMode).toBe("opentunnel");
    expect(parseSettings({ tunnelMode: "unknown" }).tunnelMode).toBe("opentunnel");
    expect(parseSettings({ tunnelMode: "custom" }).tunnelMode).toBe("custom");
  });

  it("always includes tunnelMode in bridge settings", () => {
    const local = withDefaults({ localOnly: true, tunnelMode: "opentunnel" });
    expect(bridgeSettings(local).tunnelMode).toBe("opentunnel");
    const custom = withDefaults({ tunnelMode: "custom" });
    expect(bridgeSettings(custom).tunnelMode).toBe("custom");
  });
});

describe("list order", () => {
  it("puts questions first", () => {
    expect(sortForList([mk("A", "sent"), mk("B", "needs_input"), mk("C", "sent")]).map((i) => i.id)).toEqual(["B", "C", "A"]);
  });
});

describe("panel filters", () => {
  it("groups items by tab", () => {
    const items = [mk("A", "sent"), mk("B", "needs_input"), mk("C", "resolved"), mk("D", "accepted"), mk("E", "draft")];
    const ids = (f: Parameters<typeof filterItems>[1]) => filterItems(items, f).map((i) => i.id).toSorted();
    expect(ids("open")).toEqual(["A", "B", "E"]);
    expect(ids("needs")).toEqual(["B"]);
    expect(ids("resolved")).toEqual(["C"]);
    expect(ids("all")).toEqual(["A", "B", "C", "E"]);
  });
});

describe("originOf", () => {
  it("returns http(s) origins only", () => {
    expect(originOf("https://example.com/a?b=1")).toBe("https://example.com");
    expect(originOf("http://localhost:3000/x")).toBe("http://localhost:3000");
    expect(originOf("chrome://extensions")).toBeNull();
    expect(originOf("not a url")).toBeNull();
    expect(originOf(undefined)).toBeNull();
  });
});

describe("install command", () => {
  it("picks the OS command", () => {
    expect(detectOS("Mozilla/5.0 (Windows NT 10.0)", "Win32")).toBe("windows");
    expect(detectOS("Mozilla/5.0 (Macintosh)", "MacIntel")).toBe("mac");
    expect(detectOS("Mozilla/5.0 (X11; Linux x86_64)", "Linux x86_64")).toBe("linux");
    expect(installCommand("windows")).toMatch(/^irm https:\/\/.+\/install\.ps1 \| iex$/);
    expect(installCommand("linux")).toMatch(/^curl -fsSL https:\/\/.+\/install\.sh \| sh$/);
  });
});
