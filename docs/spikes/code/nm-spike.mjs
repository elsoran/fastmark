// Spike harness: load the spike extension in Chrome with a throwaway profile,
// register the host in <user-data-dir>/NativeMessagingHosts, and exercise it.
// Usage: node nm-spike.mjs <path-to-host-binary> [--wrong-id] [--register=udd|user|win-chrome|win-cft]
import { chromium } from "playwright-core";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const host = path.resolve(process.argv[2]);
const wrongId = process.argv.includes("--wrong-id");
const ext = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "ext");
const udd = fs.mkdtempSync(path.join(os.tmpdir(), "nm-udd-"));
const log = path.join(udd, "host.log");
process.env.SPIKE_LOG = log;

const ctx = await chromium.launchPersistentContext(udd, {
  executablePath: process.env.CHROME || "/usr/bin/google-chrome",
  headless: true,
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
});
let [sw] = ctx.serviceWorkers();
sw ??= await ctx.waitForEvent("serviceworker");
const id = new URL(sw.url()).host;
const origin = wrongId ? "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/" : `chrome-extension://${id}/`;
const where = (process.argv.find((a) => a.startsWith("--register=")) ?? "--register=udd").split("=")[1];
const manifest = JSON.stringify({ name: "dev.fastmark.spike", description: "spike", path: host, type: "stdio", allowed_origins: [origin] });
const home = os.homedir();
const userDirs = {
  linux: path.join(home, ".config/google-chrome-for-testing/NativeMessagingHosts"),
  darwin: path.join(home, "Library/Application Support/Google/ChromeForTesting/NativeMessagingHosts"),
};
let dir = where === "udd" ? path.join(udd, "NativeMessagingHosts") : where === "user" ? userDirs[process.platform] : udd;
fs.mkdirSync(dir, { recursive: true });
const manifestPath = path.join(dir, "dev.fastmark.spike.json");
fs.writeFileSync(manifestPath, manifest);
const regKeys = { "win-chrome": "HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\dev.fastmark.spike", "win-cft": "HKCU\\Software\\Google\\Chrome for Testing\\NativeMessagingHosts\\dev.fastmark.spike" };
for (const k of Object.values(regKeys)) if (process.platform === "win32") try { execFileSync("reg", ["delete", k, "/f"], { stdio: "ignore" }); } catch {}
if (regKeys[where]) execFileSync("reg", ["add", regKeys[where], "/ve", "/t", "REG_SZ", "/d", manifestPath, "/f"]);
const t0 = Date.now();
const r1 = await sw.evaluate(() => globalThis.spike({ hello: 1 }));
const launchMs = Date.now() - t0;
const big = await sw.evaluate(() => globalThis.spike({ blob: "x".repeat(8 * 1024 * 1024) }));
const tooBig = await sw.evaluate(() => globalThis.spike({ tooBig: 1 }));
await sw.evaluate(() => globalThis.closePort());
await new Promise((r) => setTimeout(r, 500));
const r2 = await sw.evaluate(() => globalThis.spike({ again: 1 }));
await ctx.close();
await new Promise((r) => setTimeout(r, 500));
const hostLog0 = fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n") : ["(host never started)"];
if (where === "user") fs.rmSync(manifestPath);
console.log(JSON.stringify({ platform: process.platform, where, wrongId, id, launchMs, first: r1, bigOk: big.ok, big: big.m?.echo, tooBig, afterReconnect: r2.ok, hostLog: hostLog0 }, null, 1));
