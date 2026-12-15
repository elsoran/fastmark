// Draws the Fastmark toolbar icon (Anomaly-inspired dark charcoal geometric tile
// with a crisp white F-bracket mark and steel-blue beacon) as PNGs without deps.
import zlib from "node:zlib";

const CRC = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(buf) {
  let c = -1;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function roundedRectSDF(x, y, cx, cy, hx, hy, r) {
  const dx = Math.abs(x - cx) - hx + r;
  const dy = Math.abs(y - cy) - hy + r;
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r;
}

export function iconPNG(size) {
  const px = Buffer.alloc(size * (size * 4 + 1));
  const c = (size - 1) / 2;
  const half = size * 0.46;
  const radius = size * 0.2;
  const rimW = Math.max(1, size * 0.045);

  const bg = [0x16, 0x16, 0x16];
  const rim = [0x38, 0x38, 0x38];
  const fg = [0xf5, 0xf5, 0xf5];
  const accent = [0x51, 0x81, 0xc7];

  // Normalized glyph geometry inside [0, 1] tile coords:
  // Bold architectural geometric 'F' + bottom-right accent beacon square.
  const inGlyph = (u, v) => {
    const leftBar = u >= 0.26 && u <= 0.41 && v >= 0.24 && v <= 0.76;
    const topBar = u >= 0.26 && u <= 0.74 && v >= 0.24 && v <= 0.37;
    const midBar = u >= 0.26 && u <= 0.62 && v >= 0.45 && v <= 0.57;
    return leftBar || topBar || midBar;
  };
  const inBeacon = (u, v) => u >= 0.59 && u <= 0.74 && v >= 0.61 && v <= 0.76;

  // 4x4 supersampling for razor-sharp edges at every icon size (16..128).
  const ss = 4;
  for (let y = 0; y < size; y++) {
    px[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let aSum = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const pxX = x + (sx + 0.5) / ss - 0.5;
          const pxY = y + (sy + 0.5) / ss - 0.5;
          const d = roundedRectSDF(pxX, pxY, c, c, half, half, radius);
          if (d > 0) continue;
          const u = (pxX - (c - half)) / (2 * half);
          const v = (pxY - (c - half)) / (2 * half);
          let col = d > -rimW ? rim : bg;
          if (inGlyph(u, v)) col = fg;
          else if (inBeacon(u, v)) col = accent;
          rSum += col[0];
          gSum += col[1];
          bSum += col[2];
          aSum += 1;
        }
      }
      const i = y * (size * 4 + 1) + 1 + x * 4;
      if (aSum > 0) {
        px[i] = Math.round(rSum / aSum);
        px[i + 1] = Math.round(gSum / aSum);
        px[i + 2] = Math.round(bSum / aSum);
        px[i + 3] = Math.round((aSum / (ss * ss)) * 255);
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(px)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
