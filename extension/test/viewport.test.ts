import { describe, expect, it } from "vitest";
import { deviceDpr, fit, target } from "../src/background/viewport";

const presets = [375, 430, 768, 1024, 1280, 1440];
const inner = { width: 1280, height: 800 };
const cur = { ...inner, fixedHeight: false, mobile: false };

describe("viewport targets", () => {
  it("maps presets, steps and swap", () => {
    expect(target({ kind: "preset1", inner }, presets, cur)).toEqual({ width: 375, height: null, device: false });
    expect(target({ kind: "preset6", inner }, presets, cur)).toEqual({ width: 1440, height: null, device: false });
    expect(target({ kind: "narrow10", inner }, presets, cur)).toEqual({ width: 1270, height: null, device: false });
    expect(target({ kind: "widen100", inner }, presets, cur)).toEqual({ width: 1380, height: null, device: false });
    expect(target({ kind: "swap", inner }, presets, cur)).toEqual({ width: 800, height: 1280, device: false });
    expect(target({ kind: "viewportRestore", inner }, presets, cur)).toBe("restore");
  });
  it("clamps widths and honours exact device", () => {
    expect(target({ kind: "set", width: 50, inner }, presets, cur)).toEqual({ width: 200, height: null, device: false });
    expect(target({ kind: "set", width: 390, device: true, inner }, presets, cur)).toEqual({ width: 390, height: null, device: true });
    const small = { width: 250, height: 800, fixedHeight: false, mobile: false };
    expect(target({ kind: "narrow100", inner }, presets, small)).toEqual({ width: 200, height: null, device: false });
    expect(target({ kind: "preset4", inner }, [375, 430, 768], cur)).toBeNull();
  });
  it("sets, keeps and clears an explicit height", () => {
    expect(target({ kind: "set", width: 375, height: 667, device: true, inner }, presets, cur)).toEqual({ width: 375, height: 667, device: true });
    const phone = { width: 375, height: 667, fixedHeight: true, mobile: true };
    expect(target({ kind: "set", width: 400, inner }, presets, phone)).toEqual({ width: 400, height: 667, device: true });
    expect(target({ kind: "widen10", inner }, presets, phone)).toEqual({ width: 385, height: 667, device: true });
    expect(target({ kind: "drag", width: 500, inner }, presets, phone)).toEqual({ width: 500, height: 667, device: true });
    expect(target({ kind: "swap", inner }, presets, phone)).toEqual({ width: 667, height: 375, device: true });
    expect(target({ kind: "set", width: 400, height: null, device: false, inner }, presets, phone)).toEqual({ width: 400, height: null, device: false });
  });
  it("uses phone and tablet pixel ratios", () => {
    expect(deviceDpr(390)).toBe(3);
    expect(deviceDpr(820)).toBe(2);
  });
  it("fits sizes into the tab by scaling", () => {
    const real = { width: 1000, height: 700 };
    expect(fit({ width: 375, height: null, device: false }, real)).toEqual({ width: 375, height: 700, fixedHeight: false, mobile: false, dpr: 0, scale: 1 });
    expect(fit({ width: 1440, height: null, device: false }, real)).toEqual({ width: 1440, height: 1008, fixedHeight: false, mobile: false, dpr: 0, scale: 1000 / 1440 });
    expect(fit({ width: 390, height: null, device: true }, real)).toMatchObject({ mobile: true, dpr: 3, scale: 1 });
    expect(fit({ width: 700, height: 1000, device: false }, real)).toMatchObject({ width: 700, height: 1000, fixedHeight: true, scale: 0.7 });
    expect(fit({ width: 1280, height: 800, device: false }, real)).toMatchObject({ height: 800, scale: 0.78125 });
    expect(fit({ width: 375, height: 667, device: true }, real)).toMatchObject({ height: 667, scale: 1 });
  });
});
