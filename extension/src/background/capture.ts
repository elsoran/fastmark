// Screenshots (ARCHITECTURE.md: Captured data): captureVisibleTab in the service worker, queued to
// stay under Chrome's ~2 calls/second, cropped, redacted and scaled with
// OffscreenCanvas, encoded as PNG.
import type { Point, Rect } from "../shared/item";
import { captureEmulated, isEmulated } from "./viewport";

export interface CaptureRequest {
  rect: Rect; // crop, viewport CSS px
  viewportWidth: number; // CSS px, to map image pixels (covers DPR and zoom)
  redact: Rect[]; // viewport CSS px: password inputs
  mark?: Point; // viewport CSS px: ring this point (where a comment was clicked)
  includeViewport?: boolean; // also emit a scaled full-viewport PNG for spatial context
}

export interface CaptureResult {
  dataUrl?: string;
  width?: number;
  height?: number;
  viewport?: { dataUrl: string; width: number; height: number };
  error?: string;
}

export const MAX_EDGE = 1600;
const VIEWPORT_MAX_EDGE = 1000;
const MIN_INTERVAL = 550; // ms between captures

let chain: Promise<unknown> = Promise.resolve();
let last = 0;

function queued<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(async () => {
    const wait = last + MIN_INTERVAL - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    try {
      return await fn();
    } finally {
      last = Date.now();
    }
  });
  chain = run.catch(() => {});
  return run;
}

/** Map a viewport-CSS rect to image pixels, clamped to the image. */
export function toPixels(r: Rect, scale: number, imgW: number, imgH: number): Rect {
  const x = Math.max(0, Math.floor(r.x * scale));
  const y = Math.max(0, Math.floor(r.y * scale));
  const x2 = Math.min(imgW, Math.ceil((r.x + r.width) * scale));
  const y2 = Math.min(imgH, Math.ceil((r.y + r.height) * scale));
  return { x, y, width: Math.max(0, x2 - x), height: Math.max(0, y2 - y) };
}

/** Output size with the long edge capped. */
export function fit(w: number, h: number, max = MAX_EDGE): { width: number; height: number } {
  const k = Math.min(1, max / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) };
}

async function blobToDataUrl(b: Blob): Promise<string> {
  const buf = new Uint8Array(await b.arrayBuffer());
  let s = "";
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return `data:image/png;base64,${btoa(s)}`;
}

/** Pixelate a region so text and faces can't be recovered. */
function pixelate(ctx: OffscreenCanvasRenderingContext2D, r: Rect): void {
  if (r.width <= 0 || r.height <= 0) return;
  // Blocks of half the short side: no glyph survives, even at 2x pixel ratios.
  const block = Math.max(8, Math.round(Math.min(r.width, r.height) / 2));
  const sw = Math.max(1, Math.ceil(r.width / block));
  const sh = Math.max(1, Math.ceil(r.height / block));
  const small = new OffscreenCanvas(sw, sh);
  const sctx = small.getContext("2d")!;
  sctx.imageSmoothingEnabled = true;
  sctx.drawImage(ctx.canvas, r.x, r.y, r.width, r.height, 0, 0, sw, sh);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(small, 0, 0, sw, sh, r.x, r.y, r.width, r.height);
  ctx.imageSmoothingEnabled = true;
}

/** A viewport-CSS point in output-image pixels. */
export function markIn(p: Point, scale: number, crop: Rect, size: { width: number; height: number }): Point {
  return { x: ((p.x * scale - crop.x) * size.width) / crop.width, y: ((p.y * scale - crop.y) * size.height) / crop.height };
}

/** A hollow ring with a white halo, so it shows on light and dark pages without hiding what was clicked. */
function drawMark(ctx: OffscreenCanvasRenderingContext2D, p: Point, k: number): void {
  const r = 12 * k;
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, 2 * Math.PI);
  ctx.lineWidth = 5 * k;
  ctx.strokeStyle = "rgba(255,255,255,0.9)";
  ctx.stroke();
  ctx.lineWidth = 2.5 * k;
  ctx.strokeStyle = "#e5214e";
  ctx.stroke();
}

export async function capture(sender: chrome.tabs.Tab | undefined, req: CaptureRequest): Promise<CaptureResult> {
  // sender.tab is a snapshot from when the port/message was created; ask again.
  const tab = sender?.id !== undefined ? await chrome.tabs.get(sender.id).catch(() => undefined) : undefined;
  if (!tab?.windowId || !tab.active) return { error: "tab is not visible" };
  try {
    const url = isEmulated(tab.id) ? await captureEmulated(tab.id!) : await queued(() => chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" }));
    const bmp = await createImageBitmap(await (await fetch(url)).blob());
    const scale = bmp.width / Math.max(1, req.viewportWidth);
    const full = new OffscreenCanvas(bmp.width, bmp.height);
    const fctx = full.getContext("2d")!;
    fctx.drawImage(bmp, 0, 0);
    for (const r of req.redact) pixelate(fctx, toPixels(r, scale, bmp.width, bmp.height));
    const crop = toPixels(req.rect, scale, bmp.width, bmp.height);
    if (crop.width < 1 || crop.height < 1) return { error: "nothing to capture" };
    const size = fit(crop.width, crop.height);
    const outc = new OffscreenCanvas(size.width, size.height);
    const octx = outc.getContext("2d")!;
    octx.drawImage(full, crop.x, crop.y, crop.width, crop.height, 0, 0, size.width, size.height);
    if (req.mark) drawMark(octx, markIn(req.mark, scale, crop, size), scale * (size.width / crop.width));
    const blob = await outc.convertToBlob({ type: "image/png" });
    const res: CaptureResult = { dataUrl: await blobToDataUrl(blob), width: size.width, height: size.height };
    // Emit a scaled full-viewport shot from the same redacted bitmap when the crop is tighter than the viewport.
    if (req.includeViewport && crop.width * crop.height < bmp.width * bmp.height * 0.78) {
      const vpSize = fit(bmp.width, bmp.height, VIEWPORT_MAX_EDGE);
      const vpc = new OffscreenCanvas(vpSize.width, vpSize.height);
      const vpctx = vpc.getContext("2d")!;
      vpctx.drawImage(full, 0, 0, bmp.width, bmp.height, 0, 0, vpSize.width, vpSize.height);
      if (req.mark) {
        const fullRect = { x: 0, y: 0, width: bmp.width, height: bmp.height };
        drawMark(vpctx, markIn(req.mark, scale, fullRect, vpSize), scale * (vpSize.width / bmp.width));
      }
      const vpBlob = await vpc.convertToBlob({ type: "image/png" });
      res.viewport = { dataUrl: await blobToDataUrl(vpBlob), width: vpSize.width, height: vpSize.height };
    }
    return res;
  } catch (e) {
    return { error: String(e) };
  }
}
