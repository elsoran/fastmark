import { describe, expect, it } from "vitest";
import { isULID, ulid } from "../src/shared/ulid";
import { DEFAULT_SETTINGS, errorCaptureOn, parseSettings, withDefaults } from "../src/shared/settings";
import { sortForList, type Item } from "../src/shared/item";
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
      presets: [1, 2],
      sites: { "https://staging.example.dev": { screenshots: false } },
    });
    expect(s.idleMinutes).toBe(15);
    expect(s.allowQuestions).toBe(false);
    expect(s.appearance).toBe(DEFAULT_SETTINGS.appearance);
    expect(s.presets).toEqual(DEFAULT_SETTINGS.presets);
    expect(s.sites).toEqual({ "https://staging.example.dev": { screenshots: false } });
    expect(parseSettings("not an object")).toEqual(DEFAULT_SETTINGS);
  });
});

describe("list order", () => {
  it("puts questions first", () => {
    expect(sortForList([mk("A", "sent"), mk("B", "needs_input"), mk("C", "sent")]).map((i) => i.id)).toEqual(["B", "C", "A"]);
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
