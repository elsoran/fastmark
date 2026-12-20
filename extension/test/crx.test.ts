import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packScript = path.join(root, "scripts", "pack-crx.mjs");

function appId(publicKeyDer: Buffer): string {
  const hash = createHash("sha256").update(publicKeyDer).digest();
  let id = "";
  for (const byte of hash.subarray(0, 16)) id += String.fromCharCode(97 + (byte >> 4), 97 + (byte & 15));
  return id;
}

function makeKey() {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "der" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  return { publicKey, privateKey };
}

/** Minimal zip reader for the CRX payload: local file headers until the central directory. */
function unzip(buf: Buffer): Record<string, Buffer> {
  const out: Record<string, Buffer> = {};
  let i = 0;
  while (i + 30 <= buf.length && buf.readUInt32LE(i) === 0x04034b50) {
    const method = buf.readUInt16LE(i + 8);
    const size = buf.readUInt32LE(i + 18);
    const nameLen = buf.readUInt16LE(i + 26);
    const extraLen = buf.readUInt16LE(i + 28);
    const name = buf.subarray(i + 30, i + 30 + nameLen).toString();
    const start = i + 30 + nameLen + extraLen;
    const data = buf.subarray(start, start + size);
    out[name] = method === 8 ? inflateRawSync(data) : Buffer.from(data);
    i = start + size;
  }
  return out;
}

function runPack(args: string[], env: Record<string, string> = {}) {
  return spawnSync(process.execPath, [packScript, ...args], {
    cwd: root,
    env: {
      ...process.env,
      CRX_PRIVATE_KEY: "",
      CRX_PRIVATE_KEY_FILE: "",
      FASTMARK_VERSION: "",
      FASTMARK_CRX_CODEBASE: "",
      ...env,
    },
    encoding: "utf8",
  });
}

describe("CRX packaging", () => {
  it("signs a CRX3 package and writes the matching update.xml", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fastmark-crx-test-"));
    try {
      const { publicKey, privateKey } = makeKey();
      const keyId = appId(publicKey);
      const extDir = path.join(tmp, "dist-crx");
      const outDir = path.join(tmp, "out");
      const keyFile = path.join(tmp, "key.pem");
      const pinnedKeyFile = path.join(tmp, "manifest-key.txt");
      fs.mkdirSync(extDir);
      fs.writeFileSync(keyFile, privateKey);
      fs.writeFileSync(pinnedKeyFile, publicKey.toString("base64"));
      fs.writeFileSync(
        path.join(extDir, "manifest.json"),
        JSON.stringify({
          manifest_version: 3,
          name: "Fastmark",
          version: "9.8.7",
          minimum_chrome_version: "116",
          key: publicKey.toString("base64"),
          update_url: "https://github.com/elsoran/fastmark/releases/latest/download/update.xml",
        }),
      );
      fs.writeFileSync(path.join(extDir, "background.js"), "// test\n");

      const result = runPack([
        "--dir",
        extDir,
        "--out-dir",
        outDir,
        "--key-file",
        keyFile,
        "--pinned-key-file",
        pinnedKeyFile,
        "--codebase",
        "https://example.test/fastmark-extension-9.8.7.crx",
      ]);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain(keyId);

      const crxFile = path.join(outDir, "fastmark-extension-9.8.7.crx");
      const xmlFile = path.join(outDir, "update.xml");
      const crx = fs.readFileSync(crxFile);
      expect(crx.toString("latin1", 0, 4)).toBe("Cr24");
      expect(crx.readUInt32LE(4)).toBe(3);
      const headerSize = crx.readUInt32LE(8);
      const header = crx.subarray(12, 12 + headerSize);
      expect(header.includes(publicKey)).toBe(true);
      expect(header.includes(createHash("sha256").update(publicKey).digest().subarray(0, 16))).toBe(true);
      const zipStart = 12 + headerSize;
      expect(crx.subarray(zipStart, zipStart + 4).toString("latin1")).toBe("PK\u0003\u0004");
      // The signed payload is a normal zip: names, contents and compression round-trip.
      const files = unzip(crx.subarray(zipStart));
      expect(files["manifest.json"].toString()).toBe(fs.readFileSync(path.join(extDir, "manifest.json"), "utf8"));
      expect(files["background.js"].toString()).toBe("// test\n");

      const xml = fs.readFileSync(xmlFile, "utf8");
      expect(xml).toContain(`<app appid='${keyId}'>`);
      expect(xml).toContain("<updatecheck codebase='https://example.test/fastmark-extension-9.8.7.crx' version='9.8.7' prodversionmin='116' />");
      expect(xml.endsWith("\n")).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("signs the Chrome Web Store build without key/update_url for Verified CRX Uploads", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fastmark-crx-test-"));
    try {
      const { publicKey, privateKey } = makeKey();
      const extDir = path.join(tmp, "dist-cws");
      const outDir = path.join(tmp, "out");
      const keyFile = path.join(tmp, "key.pem");
      const pinnedKeyFile = path.join(tmp, "manifest-key.txt");
      fs.mkdirSync(extDir);
      fs.writeFileSync(keyFile, privateKey);
      fs.writeFileSync(pinnedKeyFile, publicKey.toString("base64"));
      fs.writeFileSync(
        path.join(extDir, "manifest.json"),
        JSON.stringify({ manifest_version: 3, name: "Fastmark", version: "9.8.7", minimum_chrome_version: "116" }),
      );
      fs.writeFileSync(path.join(extDir, "background.js"), "// test\n");

      const result = runPack([
        "--cws",
        "--dir",
        extDir,
        "--out-dir",
        outDir,
        "--key-file",
        keyFile,
        "--pinned-key-file",
        pinnedKeyFile,
      ]);
      expect(result.status, result.stderr).toBe(0);
      const crxFile = path.join(outDir, "fastmark-extension-cws-9.8.7.crx");
      const crx = fs.readFileSync(crxFile);
      expect(crx.toString("latin1", 0, 4)).toBe("Cr24");
      expect(crx.readUInt32LE(4)).toBe(3);
      const headerSize = crx.readUInt32LE(8);
      expect(crx.subarray(12, 12 + headerSize).includes(publicKey)).toBe(true);
      expect(fs.existsSync(path.join(outDir, "update.xml"))).toBe(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("rejects a key that does not match manifest-key.txt and a missing key", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fastmark-crx-test-"));
    try {
      const { publicKey } = makeKey();
      const { privateKey: otherKey } = makeKey();
      const extDir = path.join(tmp, "dist-crx");
      const outDir = path.join(tmp, "out");
      const wrongKeyFile = path.join(tmp, "wrong.pem");
      const pinnedKeyFile = path.join(tmp, "manifest-key.txt");
      fs.mkdirSync(extDir);
      fs.writeFileSync(wrongKeyFile, otherKey);
      fs.writeFileSync(pinnedKeyFile, publicKey.toString("base64"));
      fs.writeFileSync(
        path.join(extDir, "manifest.json"),
        JSON.stringify({
          manifest_version: 3,
          name: "Fastmark",
          version: "9.8.7",
          key: publicKey.toString("base64"),
          update_url: "https://github.com/elsoran/fastmark/releases/latest/download/update.xml",
        }),
      );

      const wrong = runPack([
        "--dir",
        extDir,
        "--out-dir",
        outDir,
        "--key-file",
        wrongKeyFile,
        "--pinned-key-file",
        pinnedKeyFile,
      ]);
      expect(wrong.status).not.toBe(0);
      expect(wrong.stderr).toContain("does not match extension/manifest-key.txt");
      expect(fs.existsSync(path.join(outDir, "update.xml"))).toBe(false);

      const missing = runPack(["--dir", extDir, "--out-dir", outDir, "--pinned-key-file", pinnedKeyFile]);
      expect(missing.status).not.toBe(0);
      expect(missing.stderr).toContain("CRX private key not configured");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
