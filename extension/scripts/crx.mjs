// Dependency-free CRX3 packaging: zip writer, RSA signing, update.xml and the
// extension id. Used by pack-crx.mjs both locally and in the release publish
// job, which runs no repository dependencies.
//
// Format: https://chromium.googlesource.com/chromium/src/+/main/components/crx_file/crx3.proto
import { createHash, createPrivateKey, createPublicKey, createSign } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { crc32, deflateRawSync } from "node:zlib";

const SIGNATURE_CONTEXT = Buffer.from("CRX3 SignedData\x00", "latin1");
const CRX_ID_SIZE = 16;

/** Chrome extension id: 32 letters a-p from the first 16 bytes of sha256(public key). */
export function extensionId(publicKeyDer) {
  const hash = createHash("sha256").update(publicKeyDer).digest();
  let id = "";
  for (const byte of hash.subarray(0, CRX_ID_SIZE)) id += String.fromCharCode(97 + (byte >> 4), 97 + (byte & 0x0f));
  return id;
}

/** Reads every file under `dir` (skipping VCS, deps and keys) as zip entries. */
export function readTree(dir) {
  const out = [];
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true }).toSorted((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, entry.name);
      const rel = path.relative(dir, p).split(path.sep).join("/");
      if (entry.isDirectory()) {
        if (["node_modules", ".git"].includes(entry.name)) continue;
        walk(p);
      } else if (entry.isFile() && !/\.(pem|crx)$/.test(entry.name)) {
        out.push({ path: rel, content: fs.readFileSync(p) });
      }
    }
  };
  walk(dir);
  return out;
}

/** Builds a zip archive with fixed timestamps (reproducible output). */
export function zip(entries) {
  const { time, date } = dosDateTime(new Date(Date.UTC(1980, 0, 1)));
  const files = [...entries].toSorted((a, b) => a.path.localeCompare(b.path));
  const local = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.path, "utf8");
    const checksum = crc32(f.content);
    const deflated = deflateRawSync(f.content, { level: 9 });
    const useDeflate = deflated.length < f.content.length;
    const data = useDeflate ? deflated : f.content;
    const method = useDeflate ? 8 : 0;

    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(0x0800, 6); // UTF-8 names
    head.writeUInt16LE(method, 8);
    head.writeUInt16LE(time, 10);
    head.writeUInt16LE(date, 12);
    head.writeUInt32LE(checksum, 14);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt32LE(f.content.length, 22);
    head.writeUInt16LE(name.length, 26);
    local.push(head, name, data);

    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt16LE(method, 10);
    cen.writeUInt16LE(time, 12);
    cen.writeUInt16LE(date, 14);
    cen.writeUInt32LE(checksum, 16);
    cen.writeUInt32LE(data.length, 20);
    cen.writeUInt32LE(f.content.length, 24);
    cen.writeUInt16LE(name.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, name);
    offset += head.length + name.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

function dosDateTime(d) {
  return {
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1),
    date: ((d.getUTCFullYear() - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
  };
}

/** Signs a zip into a CRX3 package. Returns { crx, appId, publicKey }. */
export function packCrx(privateKeyPem, zipContents) {
  const privateKey = createPrivateKey(privateKeyPem);
  const publicKey = Buffer.from(createPublicKey(privateKey).export({ type: "spki", format: "der" }));
  const signedHeaderData = Buffer.concat(bytesField(1, createHash("sha256").update(publicKey).digest().subarray(0, CRX_ID_SIZE)));

  const signature = createSign("sha256")
    .update(SIGNATURE_CONTEXT)
    .update(uint32le(signedHeaderData.length))
    .update(signedHeaderData)
    .update(zipContents)
    .sign(privateKey);

  const proof = Buffer.concat([...bytesField(1, publicKey), ...bytesField(2, signature)]);
  const header = Buffer.concat([...bytesField(2, proof), ...bytesField(10000, signedHeaderData)]);
  const crx = Buffer.concat([Buffer.from("Cr24", "latin1"), Buffer.from([3, 0, 0, 0]), uint32le(header.length), header, zipContents]);
  return { crx, appId: extensionId(publicKey), publicKey };
}

/** Chrome's update feed for a self-hosted CRX. */
export function updateXml({ appId, codebase, version, minimumChromeVersion }) {
  return Buffer.from(`<?xml version='1.0' encoding='UTF-8'?>
<gupdate xmlns='http://www.google.com/update2/response' protocol='2.0'>
  <app appid='${appId}'>
    <updatecheck codebase='${codebase}' version='${version}' prodversionmin='${minimumChromeVersion || "64.0.3242"}' />
  </app>
</gupdate>`);
}

function uint32le(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
}

/** Protobuf length-delimited field: varint key, varint length, bytes. */
function bytesField(fieldNumber, value) {
  return [varint(fieldNumber * 8 + 2), varint(value.length), value];
}

function varint(n) {
  const out = [];
  while (n > 0x7f) {
    out.push((n % 0x80) | 0x80);
    n = Math.floor(n / 0x80);
  }
  out.push(n);
  return Uint8Array.from(out);
}
