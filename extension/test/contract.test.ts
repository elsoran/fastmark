// Contract test: every protocol fixture matches the extension's types.
// Key lists are checked for completeness at compile time (tsc), and fixtures
// against them at run time.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Anchor, CapturedError, ElementContext, Item, Screenshot, ThreadMessage, Viewport } from "../src/shared/item";
import { isEnvelope, isItem, isRecord, isReply, isSessionState } from "../src/shared/guards";
import type { BridgeSettings, Requests, SessionState } from "../src/shared/protocol";

type Exact<T, K extends readonly (keyof T & string)[]> = Exclude<keyof T, K[number]> extends never ? K : never;
const keys = <T,>() => <K extends readonly (keyof T & string)[]>(k: Exact<T, K>) => k;

const ITEM = keys<Item>()(["id", "kind", "status", "comment", "site", "url", "title", "viewport", "targets", "anchor", "textEdit", "drawing", "screenshots", "errors", "thread", "resolution", "createdAt", "updatedAt"] as const);
const VIEWPORT = keys<Viewport>()(["width", "height", "dpr", "zoom", "emulated", "mobile", "colorScheme", "scrollX", "scrollY", "scrollWidth", "scrollHeight"] as const);
const TARGET = keys<ElementContext>()(["selector", "tag", "name", "role", "text", "attributes", "rect", "shadowHosts", "frame", "styles", "outerHTML", "ancestors"] as const);
const ANCHOR = keys<Anchor>()(["selector", "offsetPct", "docPoint", "textQuote"] as const);
const SHOT = keys<Screenshot>()(["role", "blob", "width", "height"] as const);
const ERR = keys<CapturedError>()(["type", "message", "source", "status", "at"] as const);
const MSG = keys<ThreadMessage>()(["author", "agent", "body", "kind", "choices", "at"] as const);
const SESSION = keys<SessionState>()(["sessionId", "started", "link", "prompt", "tunnel", "tunnelError", "localOnly", "agentConnected", "deadLinks", "ended", "reason", "update", "bridgeUpdate", "sites"] as const);
const SETTINGS = keys<BridgeSettings>()(["idleMinutes", "allowQuestions", "localOnly", "retentionDays", "tunnelMode", "tunnelCommand", "tunnelUrl"] as const);
const HELLO = keys<Requests["hello"]>()(["version", "settings", "check"] as const);
const START = keys<Requests["session.start"]>()(["site"] as const);
const SEND = keys<Requests["item.send"]>()(["ids"] as const);
const BLOB = keys<Requests["blob.put"]>()(["name", "data"] as const);
const THREAD = keys<Requests["thread.append"]>()(["id", "body"] as const);
const KEEPALIVE = keys<Requests["keepalive"]>()(["active"] as const);
const DELETE = keys<Requests["item.delete"]>()(["id"] as const);
const SITE = keys<Requests["site.link"]>()(["site"] as const);
const TUNNEL = keys<Requests["session.tunnel"]>()(["mode", "command", "url"] as const);

function record(value: unknown, where: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`${where} must be an object`);
  return value;
}

function records(value: unknown, where: string): Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new Error(`${where} must be an array`);
  return value.map((entry, i) => record(entry, `${where}[${i}]`));
}

function only(obj: Record<string, unknown>, allowed: readonly string[], where: string) {
  for (const k of Object.keys(obj)) expect(allowed, `${where}: unknown field "${k}"`).toContain(k);
}

function checkItem(value: unknown) {
  const item = record(value, "item");
  only(item, ITEM, "item");
  only(record(item.viewport, "item.viewport"), VIEWPORT, "viewport");
  only(record(item.anchor, "item.anchor"), ANCHOR, "anchor");
  for (const t of records(item.targets, "item.targets")) only(t, TARGET, "target");
  for (const s of records(item.screenshots, "item.screenshots")) only(s, SHOT, "screenshot");
  for (const e of records(item.errors, "item.errors")) only(e, ERR, "error");
  for (const m of records(item.thread, "item.thread")) only(m, MSG, "thread");
}

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../protocol/fixtures");
const read = (d: string, f: string): unknown => JSON.parse(fs.readFileSync(path.join(dir, d, f), "utf8"));

describe("protocol fixtures", () => {
  const checks: Record<string, (p: unknown) => void> = {
    "ext-to-bridge/hello.json": (p) => {
      const hello = record(p, "hello");
      only(hello, HELLO, "hello");
      only(record(hello.settings, "hello.settings"), SETTINGS, "settings");
    },
    "ext-to-bridge/hello.check.json": (p) => {
      const hello = record(p, "hello");
      only(hello, HELLO, "hello");
      expect(hello.check).toBe(true);
    },
    "ext-to-bridge/session.start.json": (p) => only(record(p, "session.start"), START, "session.start"),
    "ext-to-bridge/session.local.json": (p) =>
      expect(Object.keys(record(p, "session.local"))).toHaveLength(0),
    "ext-to-bridge/session.tunnel.json": (p) => only(record(p, "session.tunnel"), TUNNEL, "session.tunnel"),
    "ext-to-bridge/app.update.json": (p) =>
      expect(Object.keys(record(p, "app.update"))).toHaveLength(0),
    "ext-to-bridge/site.link.json": (p) => only(record(p, "site.link"), SITE, "site.link"),
    "ext-to-bridge/site.rotate.json": (p) => only(record(p, "site.rotate"), SITE, "site.rotate"),
    "ext-to-bridge/item.delete.json": (p) => only(record(p, "item.delete"), DELETE, "item.delete"),
    "ext-to-bridge/item.upsert.json": checkItem,
    "ext-to-bridge/item.send.json": (p) => only(record(p, "item.send"), SEND, "item.send"),
    "ext-to-bridge/blob.put.json": (p) => only(record(p, "blob.put"), BLOB, "blob.put"),
    "ext-to-bridge/thread.append.json": (p) => only(record(p, "thread.append"), THREAD, "thread.append"),
    "ext-to-bridge/settings.sync.json": (p) => only(record(p, "settings.sync"), SETTINGS, "settings.sync"),
    "ext-to-bridge/keepalive.json": (p) => only(record(p, "keepalive"), KEEPALIVE, "keepalive"),
    "bridge-to-ext/item.update.json": checkItem,
    "bridge-to-ext/session.state.json": (p) => only(record(p, "session.state"), SESSION, "session.state"),
    "bridge-to-ext/session.state.provisioning.json": (p) => {
      const state = record(p, "session.state");
      only(state, SESSION, "session.state");
      expect(state.tunnel).toBe("provisioning");
    },
    "bridge-to-ext/session.state.ended.json": (p) => only(record(p, "session.state"), SESSION, "session.state"),
    "bridge-to-ext/hello.reply.json": (p) => expect(record(p, "hello.reply").ok).toBe(true),
    "bridge-to-ext/error.reply.json": (p) => expect(typeof record(p, "error.reply").error).toBe("string"),
  };
  const guards: Record<string, (p: unknown) => boolean> = {
    "ext-to-bridge/item.upsert.json": isItem,
    "bridge-to-ext/item.update.json": isItem,
    "bridge-to-ext/session.state.json": isSessionState,
    "bridge-to-ext/session.state.provisioning.json": isSessionState,
    "bridge-to-ext/session.state.ended.json": isSessionState,
    "bridge-to-ext/hello.reply.json": isReply,
    "bridge-to-ext/error.reply.json": isReply,
  };
  for (const d of ["ext-to-bridge", "bridge-to-ext"]) {
    for (const f of fs.readdirSync(path.join(dir, d))) {
      it(`${d}/${f}`, () => {
        const env = record(read(d, f), "envelope");
        expect(env.v).toBe(1);
        expect(isEnvelope(env), "envelope fails runtime guard").toBe(true);
        const check = checks[`${d}/${f}`];
        expect(check, "fixture has no TS check").toBeDefined();
        check(env.payload);
        const guard = guards[`${d}/${f}`];
        if (guard) expect(guard(env.payload), "payload fails runtime guard").toBe(true);
      });
    }
  }
});

describe("runtime guards", () => {
  it("rejects malformed payloads", () => {
    expect(isItem({})).toBe(false);
    expect(isItem({ id: "I" })).toBe(false);
    expect(isSessionState({ sessionId: "s" })).toBe(false);
    expect(isEnvelope({ v: 2, type: "hello" })).toBe(false);
    expect(isReply({ ok: "yes" })).toBe(false);
  });
});
