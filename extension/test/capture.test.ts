import { describe, expect, it } from "vitest";
import { fit, markIn, toPixels } from "../src/background/capture";
import { cropRect } from "../src/content/evidence";

const at = (el: Element, left: number, top: number, width: number, height: number) => {
  el.getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() {} });
};

describe("password redaction", () => {
  it("finds password fields inside open shadow roots", async () => {
    const { redactions } = await import("../src/content/evidence");
    document.body.innerHTML = "";
    const host = document.createElement("div");
    document.body.append(host);
    const root = host.attachShadow({ mode: "open" });
    const input = document.createElement("input");
    input.type = "password";
    root.append(input);
    at(input, 100, 120, 30, 20);
    expect(redactions()).toContainEqual({ x: 98, y: 118, width: 34, height: 24 });
    host.remove();
  });
});

describe("screenshot geometry", () => {
  it("pads targets by 24px and clamps to the viewport", () => {
    expect(cropRect({ x: 100, y: 100, width: 50, height: 20 }, null, 1000, 800)).toEqual({ x: 76, y: 76, width: 98, height: 68 });
    expect(cropRect({ x: 0, y: 0, width: 50, height: 20 }, null, 1000, 800)).toEqual({ x: 0, y: 0, width: 74, height: 44 });
  });
  it("uses 600×400 around a comment point", () => {
    expect(cropRect(null, { x: 500, y: 400 }, 1280, 900)).toEqual({ x: 200, y: 200, width: 600, height: 400 });
    expect(cropRect(null, { x: 10, y: 10 }, 1280, 900)).toEqual({ x: 0, y: 0, width: 310, height: 210 });
  });
  it("maps CSS px to image px (DPR × zoom) and caps the long edge at 1600", () => {
    expect(toPixels({ x: 10, y: 10, width: 100, height: 50 }, 2, 4000, 4000)).toEqual({ x: 20, y: 20, width: 200, height: 100 });
    expect(toPixels({ x: 1900, y: 0, width: 200, height: 50 }, 1, 2000, 1000)).toEqual({ x: 1900, y: 0, width: 100, height: 50 });
    expect(fit(3200, 1000)).toEqual({ width: 1600, height: 500 });
    expect(fit(800, 600)).toEqual({ width: 800, height: 600 });
  });
});

describe("screenshot overlay", () => {
  it("keeps strokes but hides the rest of the UI while capturing", async () => {
    const { vi } = await import("vitest");
    const { screenshot } = await import("../src/content/evidence");
    const host = document.createElement("div");
    const keep = document.createElement("div");
    host.appendChild(keep);
    document.body.appendChild(host);
    let during: { host: string; keep: string } | null = null;
    vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => setTimeout(() => f(0), 0));
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: async () => {
          during = { host: host.style.visibility, keep: keep.style.visibility };
          return { dataUrl: "data:image/png;base64,", width: 1, height: 1 };
        },
      },
    });
    await screenshot(host, { x: 0, y: 0, width: 10, height: 10 }, { keep });
    expect(during).toEqual({ host: "hidden", keep: "visible" });
    expect(keep.style.visibility).toBe("");
    expect(host.style.visibility).toBe("");
    vi.unstubAllGlobals();
  });
});

describe("click mark", () => {
  it("maps a viewport point into the scaled crop", () => {
    // 2x screen, crop at (200,100) CSS → (400,200) px, 600×400 CSS → 1200×800 px, output fitted to 1200×800.
    expect(markIn({ x: 500, y: 300 }, 2, { x: 400, y: 200, width: 1200, height: 800 }, { width: 1200, height: 800 })).toEqual({ x: 600, y: 400 });
    // Output halved: the point halves too.
    expect(markIn({ x: 500, y: 300 }, 2, { x: 400, y: 200, width: 1200, height: 800 }, { width: 600, height: 400 })).toEqual({ x: 300, y: 200 });
  });
});

describe("drawing anchor", () => {
  it("follows and scales with an element about its size, else only follows a big container", async () => {
    const { drawingTransform } = await import("../src/content/modes");
    const bbox = { x: 100, y: 100, width: 200, height: 50 };
    // Element moved down 40px and doubled in width.
    expect(drawingTransform({ x: 100, y: 100, width: 200, height: 50 }, { left: 100, top: 140, width: 400, height: 50 }, bbox, 0, 0)).toBe("translate(100 140) scale(2 1) translate(-100 -100)");
    // A page-sized element: no scaling.
    expect(drawingTransform({ x: 0, y: 0, width: 1200, height: 4000 }, { left: 0, top: -300, width: 1200, height: 5000 }, bbox, 0, 300)).toBe("translate(0 -300) scale(1 1) translate(0 0)");
    // Element gone: document position.
    expect(drawingTransform({ x: 0, y: 0, width: 10, height: 10 }, null, bbox, 5, 300)).toBe("translate(-5 -300)");
  });
});

describe("screenshot with the overlay root", () => {
  it("hides only the overlay parts inside the crop, so the toolbar doesn't blink", async () => {
    const { vi } = await import("vitest");
    const { screenshot } = await import("../src/content/evidence");
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = host.attachShadow({ mode: "open" });
    const toolbar = document.createElement("div");
    const pins = document.createElement("div");
    const pin = document.createElement("button");
    pins.append(pin);
    root.append(toolbar, pins);
    at(toolbar, 400, 700, 200, 40);
    at(pins, 0, 0, innerWidth, innerHeight);
    at(pin, 110, 110, 20, 20);
    let during: Record<string, string> | null = null;
    vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => setTimeout(() => f(0), 0));
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: async () => {
          during = { host: host.style.visibility, toolbar: toolbar.style.visibility, pins: pins.style.visibility, pin: pin.style.visibility };
          return { dataUrl: "data:image/png;base64,", width: 1, height: 1 };
        },
      },
    });
    await screenshot(host, { x: 100, y: 100, width: 200, height: 100 }, { root });
    expect(during).toEqual({ host: "", toolbar: "", pins: "", pin: "hidden" });
    expect(pin.style.visibility).toBe("");
    vi.unstubAllGlobals();
  });
});
