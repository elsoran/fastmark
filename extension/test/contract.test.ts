// Contract test: every protocol fixture matches the extension's types.
// Key lists are checked for completeness at compile time (tsc), and fixtures
// against them at run time.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Anchor, ElementContext, Item, Screenshot, ThreadMessage, Viewport, CapturedError } from "../src/shared/item";
import type { BridgeSettings, Requests, SessionState } from "../src/shared/protocol";

type Exact<T, K extends readonly (keyof T)[]> = Exclude<keyof T, K[number]> extends never ? K : never;
const keys = <T,>() => <K extends readonly (keyof T)[]>(k: Exact<T, K>) => k as readonly string[];

const ITEM = keys<Item>()(["id", "kind", "status", "comment", "site", "url", "title", "viewport", "targets", "anchor", "textEdit", "drawing", "screenshots", "errors", "thread", "resolution", "createdAt", "updatedAt"] as const);
const VIEWPORT = keys<Viewport>()(["width", "height", "dpr", "zoom", "emulated", "mobile", "colorScheme", "scrollX", "scrollY", "scrollWidth", "scrollHeight"] as const);
const TARGET = keys<ElementContext>()(["selector", "tag", "name", "role", "text", "attributes", "rect", "shadowHosts", "frame", "styles", "outerHTML", "ancestors"] as const);
const ANCHOR = keys<Anchor>()(["selector", "offsetPct", "docPoint", "textQuote"] as const);
const SHOT = keys<Screenshot>()(["role", "blob", "width", "height"] as const);
const ERR = keys<CapturedError>()(["type", "message", "source", "status", "at"] as const);
const MSG = keys<ThreadMessage>()(["author", "agent", "body", "kind", "choices", "at"] as const);
const SESSION = keys<SessionState>()(["sessionId", "link", "prompt", "tunnel", "tunnelError", "localOnly", "agentConnected", "deadLinks", "ended", "reason", "update", "sites"] as const);
const SETTINGS = keys<BridgeSettings>()(["idleMinutes", "allowQuestions", "localOnly", "retentionDays", "tunnelMode", "tunnelCommand", "tunnelUrl"] as const);
const HELLO = keys<Requests["hello"]>()(["version", "settings", "check"] as const);
const SEND = keys<Requests["item.send"]>()(["ids"] as const);
const BLOB = keys<Requests["blob.put"]>()(["name", "data"] as const);
const THREAD = keys<Requests["thread.append"]>()(["id", "body"] as const);
const KEEPALIVE = keys<Requests["keepalive"]>()(["active"] as const);

function only(obj: Record<string, unknown>, allowed: readonly string[], where: string) {
  for (const k of Object.keys(obj)) expect(allowed, `${where}: unknown field "${k}"`).toContain(k);
}

function checkItem(it: Record<string, unknown>) {
  only(it, ITEM, "item");
  only(it.viewport as Record<string, unknown>, VIEWPORT, "viewport");
  only(it.anchor as Record<string, unknown>, ANCHOR, "anchor");
  for (const t of it.targets as Record<string, unknown>[]) only(t, TARGET, "target");
  for (const s of it.screenshots as Record<string, unknown>[]) only(s, SHOT, "screenshot");
  for (const e of it.errors as Record<string, unknown>[]) only(e, ERR, "error");
  for (const m of it.thread as Record<string, unknown>[]) only(m, MSG, "thread");
}

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../protocol/fixtures");
const read = (d: string, f: string) => JSON.parse(fs.readFileSync(path.join(dir, d, f), "utf8"));

describe("protocol fixtures", () => {
  const checks: Record<string, (p: Record<string, unknown>) => void> = {
    "ext-to-bridge/hello.json": (p) => {
      only(p, HELLO, "hello");
      only(p.settings as Record<string, unknown>, SETTINGS, "settings");
    },
    "ext-to-bridge/hello.check.json": (p) => {
      only(p, HELLO, "hello");
      expect(p.check).toBe(true);
    },
    "ext-to-bridge/item.upsert.json": checkItem,
    "ext-to-bridge/item.send.json": (p) => only(p, SEND, "item.send"),
    "ext-to-bridge/blob.put.json": (p) => only(p, BLOB, "blob.put"),
    "ext-to-bridge/thread.append.json": (p) => only(p, THREAD, "thread.append"),
    "ext-to-bridge/settings.sync.json": (p) => only(p, SETTINGS, "settings.sync"),
    "ext-to-bridge/keepalive.json": (p) => only(p, KEEPALIVE, "keepalive"),
    "bridge-to-ext/item.update.json": checkItem,
    "bridge-to-ext/session.state.json": (p) => only(p, SESSION, "session.state"),
    "bridge-to-ext/session.state.ended.json": (p) => only(p, SESSION, "session.state"),
    "bridge-to-ext/hello.reply.json": (p) => expect(p.ok).toBe(true),
    "bridge-to-ext/error.reply.json": (p) => expect(typeof p.error).toBe("string"),
  };
  for (const d of ["ext-to-bridge", "bridge-to-ext"]) {
    for (const f of fs.readdirSync(path.join(dir, d))) {
      it(`${d}/${f}`, () => {
        const env = read(d, f);
        expect(env.v).toBe(1);
        const check = checks[`${d}/${f}`];
        expect(check, "fixture has no TS check").toBeDefined();
        check(env.payload);
      });
    }
  }
});
