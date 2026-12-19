// Packages a CRX build into a signed CRX3 package. By default it packs the
// self-hosted build (dist-crx, from `npm run build:crx`) plus its update.xml
// feed; with --cws it signs the store build (dist-cws, from
// `npm run build:cws`) for Chrome Web Store Verified CRX Uploads. The signing
// key is never stored in the repo; pass it with --key-file /
// CRX_PRIVATE_KEY_FILE, or provide its PEM contents in CRX_PRIVATE_KEY.
import { parseArgs } from "node:util";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ChromeExtension from "crx";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function readPrivateKey(keyFileOption) {
  const file = keyFileOption || process.env.CRX_PRIVATE_KEY_FILE;
  if (file) return fs.readFileSync(path.resolve(file), "utf8").replace(/^\uFEFF/, "").trim();
  const inline = process.env.CRX_PRIVATE_KEY;
  if (inline && inline.trim()) return inline.replace(/^\uFEFF/, "").trim();
  throw new Error("CRX private key not configured: pass --key-file, set CRX_PRIVATE_KEY_FILE, or set CRX_PRIVATE_KEY");
}

async function main() {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      dir: { type: "string" },
      "out-dir": { type: "string" },
      "key-file": { type: "string" },
      "pinned-key-file": { type: "string" },
      codebase: { type: "string" },
      cws: { type: "boolean", default: false },
    },
  });
  const cws = values.cws;
  const buildCommand = cws ? "build:cws" : "build:crx";
  const inputDir = path.resolve(process.cwd(), values.dir || path.join(root, cws ? "dist-cws" : "dist-crx"));
  const outputDir = path.resolve(process.cwd(), values["out-dir"] || path.join(root, cws ? "dist-cws-pkg" : "dist-crx-pkg"));
  const manifestPath = path.join(inputDir, "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`missing ${manifestPath}; run \`npm run ${buildCommand}\` first`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const pinnedKeyPath = path.resolve(process.cwd(), values["pinned-key-file"] || path.join(root, "manifest-key.txt"));
  const pinnedKey = fs.readFileSync(pinnedKeyPath, "utf8").trim();
  const manifestKey = typeof manifest.key === "string" ? manifest.key.trim() : "";
  if (cws) {
    if (manifestKey) throw new Error("Chrome Web Store manifest must not contain key; rebuild with `npm run build:cws`");
    if (manifest.update_url) throw new Error("Chrome Web Store manifest must not contain update_url; rebuild with `npm run build:cws`");
  } else {
    if (!manifestKey) throw new Error("dist-crx manifest is missing the pinned key; rebuild with `npm run build:crx`");
    if (manifestKey !== pinnedKey) {
      throw new Error("dist-crx manifest key does not match extension/manifest-key.txt; rebuild with `npm run build:crx`");
    }
    if (typeof manifest.update_url !== "string" || !manifest.update_url) {
      throw new Error("dist-crx manifest is missing update_url; rebuild with `npm run build:crx`");
    }
  }

  const version = process.env.FASTMARK_VERSION || manifest.version_name || manifest.version;
  if (typeof version !== "string" || !/^[0-9A-Za-z.+_-]+$/.test(version)) {
    throw new Error(`invalid extension version for CRX filename: ${String(version)}`);
  }
  const crxName = `${cws ? "fastmark-extension-cws" : "fastmark-extension"}-${version}.crx`;
  const codebase = cws
    ? undefined
    : values.codebase ||
      process.env.FASTMARK_CRX_CODEBASE ||
      `https://github.com/elsoran/fastmark/releases/download/v${version}/${crxName}`;

  const privateKey = readPrivateKey(values["key-file"]);
  const crx = new ChromeExtension({ privateKey, ...(codebase ? { codebase } : {}) });
  const publicKey = await crx.generatePublicKey();
  if (publicKey.toString("base64") !== pinnedKey) {
    throw new Error("CRX private key does not match extension/manifest-key.txt; refusing to sign with the wrong key");
  }
  const appId = crx.generateAppId();
  await crx.load(inputDir);
  const contents = await crx.loadContents();
  const crxBuffer = await crx.pack(contents);
  if (crxBuffer.length < 12 || crxBuffer.toString("latin1", 0, 4) !== "Cr24" || crxBuffer.readUInt32LE(4) !== 3) {
    throw new Error("packer produced an unexpected CRX header");
  }

  const crxPath = path.join(outputDir, crxName);
  if (cws) {
    fs.mkdirSync(outputDir, { recursive: true });
    fs.writeFileSync(crxPath, crxBuffer);
    console.log(`packed Fastmark ${version} Chrome Web Store CRX → ${path.relative(process.cwd(), crxPath)}`);
    console.log("  signed with extension/manifest-key.txt");
    return;
  }

  const updateXml = Buffer.concat([crx.generateUpdateXML(), Buffer.from("\n")]);
  const xmlPath = path.join(outputDir, "update.xml");
  fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(crxPath, crxBuffer);
  fs.writeFileSync(xmlPath, updateXml);

  console.log(`packed Fastmark ${version} → ${path.relative(process.cwd(), crxPath)}`);
  console.log(`  extension id: ${appId}`);
  console.log(`  update feed:  ${path.relative(process.cwd(), xmlPath)}`);
  console.log(`  update_url:   ${manifest.update_url}`);
  console.log(`  codebase:     ${codebase}`);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    await main();
  } catch (err) {
    console.error(`fastmark crx: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}
