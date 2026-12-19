// Runtime guards for data crossing extension, page and bridge boundaries.
import type {
  Anchor,
  CapturedError,
  ElementContext,
  Item,
  Point,
  Rect,
  Screenshot,
  Stroke,
  ThreadMessage,
  Viewport,
} from "./item";
import { MESSAGE_TYPES, type Envelope, type Reply, type SessionState, type SiteSession } from "./protocol";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isString(value: unknown): value is string {
  return typeof value === "string";
}

export function isBoolean(value: unknown): value is boolean {
  return typeof value === "boolean";
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function isOptional<T>(value: unknown, guard: (item: unknown) => item is T): value is T | undefined {
  return value === undefined || guard(value);
}

export function isArrayOf<T>(value: unknown, guard: (item: unknown) => item is T): value is T[] {
  return Array.isArray(value) && value.every(guard);
}

export function isStringArray(value: unknown): value is string[] {
  return isArrayOf(value, isString);
}

export function isOneOf<T extends string>(value: unknown, values: readonly T[]): value is T {
  return values.some((v) => v === value);
}

function isRecordOf<T>(value: unknown, guard: (item: unknown) => item is T): value is Record<string, T> {
  return isRecord(value) && Object.values(value).every(guard);
}

export function isPoint(value: unknown): value is Point {
  return isRecord(value) && isFiniteNumber(value.x) && isFiniteNumber(value.y);
}

export function isRect(value: unknown): value is Rect {
  return isRecord(value) && isFiniteNumber(value.x) && isFiniteNumber(value.y) && isFiniteNumber(value.width) && isFiniteNumber(value.height);
}

const VIEWPORT_COLORS = ["light", "dark"] as const;

function isViewport(value: unknown): value is Viewport {
  return (
    isRecord(value) &&
    isFiniteNumber(value.width) &&
    isFiniteNumber(value.height) &&
    isFiniteNumber(value.dpr) &&
    isFiniteNumber(value.zoom) &&
    isBoolean(value.emulated) &&
    isBoolean(value.mobile) &&
    isOneOf(value.colorScheme, VIEWPORT_COLORS) &&
    isOptional(value.scrollX, isFiniteNumber) &&
    isOptional(value.scrollY, isFiniteNumber) &&
    isOptional(value.scrollWidth, isFiniteNumber) &&
    isOptional(value.scrollHeight, isFiniteNumber)
  );
}

function isElementContext(value: unknown): value is ElementContext {
  return (
    isRecord(value) &&
    isString(value.selector) &&
    isString(value.tag) &&
    isOptional(value.name, isString) &&
    isOptional(value.role, isString) &&
    isOptional(value.text, isString) &&
    isOptional(value.attributes, (v): v is Record<string, string> => isRecordOf(v, isString)) &&
    isRect(value.rect) &&
    isOptional(value.shadowHosts, isStringArray) &&
    isOptional(value.frame, isString) &&
    isOptional(value.styles, (v): v is Record<string, string> => isRecordOf(v, isString)) &&
    isOptional(value.outerHTML, isString) &&
    isOptional(value.ancestors, isStringArray)
  );
}

function isTextQuote(value: unknown): value is NonNullable<Anchor["textQuote"]> {
  return isRecord(value) && isString(value.exact) && isString(value.prefix) && isString(value.suffix);
}

function isTextEdit(value: unknown): value is NonNullable<Item["textEdit"]> {
  return isRecord(value) && isString(value.original) && isString(value.replacement) && isOptional(value.stale, isBoolean);
}

function isDrawing(value: unknown): value is NonNullable<Item["drawing"]> {
  return isRecord(value) && isRect(value.bbox) && isArrayOf(value.strokes, isStroke);
}

function isResolution(value: unknown): value is NonNullable<Item["resolution"]> {
  return isRecord(value) && isString(value.summary) && isOptional(value.files, isStringArray) && isOptional(value.commit, isString) && isString(value.at);
}

function isAnchor(value: unknown): value is Anchor {
  return isRecord(value) && isString(value.selector) && isOptional(value.offsetPct, isPoint) && isPoint(value.docPoint) && isOptional(value.textQuote, isTextQuote);
}

const STROKE_TOOLS = ["pen", "rect", "arrow"] as const;

function isCoordinatePair(value: unknown): value is [number, number] {
  return Array.isArray(value) && value.length === 2 && isFiniteNumber(value[0]) && isFiniteNumber(value[1]);
}

function isStroke(value: unknown): value is Stroke {
  return isRecord(value) && isOneOf(value.tool, STROKE_TOOLS) && isArrayOf(value.points, isCoordinatePair);
}

const SHOT_ROLES = ["crop", "before", "after", "viewport"] as const;

function isScreenshot(value: unknown): value is Screenshot {
  return isRecord(value) && isOneOf(value.role, SHOT_ROLES) && isString(value.blob) && isFiniteNumber(value.width) && isFiniteNumber(value.height);
}

const ERROR_TYPES = ["console", "exception", "rejection", "request"] as const;

export function isCapturedError(value: unknown): value is CapturedError {
  return (
    isRecord(value) &&
    isOneOf(value.type, ERROR_TYPES) &&
    isString(value.message) &&
    isOptional(value.source, isString) &&
    isOptional(value.status, isFiniteNumber) &&
    isString(value.at)
  );
}

const THREAD_AUTHORS = ["reviewer", "agent"] as const;
const MESSAGE_KINDS = ["question", "note"] as const;

function isThreadMessage(value: unknown): value is ThreadMessage {
  return (
    isRecord(value) &&
    isOneOf(value.author, THREAD_AUTHORS) &&
    isOptional(value.agent, isString) &&
    isString(value.body) &&
    isOptional(value.kind, (v): v is ThreadMessage["kind"] => isOneOf(v, MESSAGE_KINDS)) &&
    isOptional(value.choices, isStringArray) &&
    isString(value.at)
  );
}

const ITEM_KINDS = ["comment", "pick", "draw", "text"] as const;
const ITEM_STATUSES = ["draft", "sent", "claimed", "needs_input", "resolved", "accepted", "reopened"] as const;

export function isItem(value: unknown): value is Item {
  return (
    isRecord(value) &&
    isString(value.id) &&
    isOneOf(value.kind, ITEM_KINDS) &&
    isOneOf(value.status, ITEM_STATUSES) &&
    isString(value.comment) &&
    isString(value.site) &&
    isString(value.url) &&
    isString(value.title) &&
    isViewport(value.viewport) &&
    isArrayOf(value.targets, isElementContext) &&
    isAnchor(value.anchor) &&
    isOptional(value.textEdit, isTextEdit) &&
    isOptional(value.drawing, isDrawing) &&
    isArrayOf(value.screenshots, isScreenshot) &&
    isArrayOf(value.errors, isCapturedError) &&
    isArrayOf(value.thread, isThreadMessage) &&
    isOptional(value.resolution, isResolution) &&
    isString(value.createdAt) &&
    isString(value.updatedAt)
  );
}

export function isReply(value: unknown): value is Reply {
  return isRecord(value) && isOptional(value.ok, isBoolean) && isOptional(value.error, isString);
}

export function isEnvelope(value: unknown): value is Envelope {
  return isRecord(value) && value.v === 1 && isOneOf(value.type, MESSAGE_TYPES) && isOptional(value.id, isString);
}

const TUNNEL_STATES = ["provisioning", "starting", "up", "down", "off"] as const;

function isSiteSession(value: unknown): value is SiteSession {
  return isRecord(value) && isString(value.link) && isString(value.prompt) && isBoolean(value.agentConnected);
}

function isSessionUpdate(value: unknown): value is NonNullable<SessionState["update"]> {
  return isRecord(value) && isString(value.version) && isString(value.url);
}

export function isSessionState(value: unknown): value is SessionState {
  return (
    isRecord(value) &&
    isString(value.sessionId) &&
    isBoolean(value.started) &&
    isString(value.link) &&
    isString(value.prompt) &&
    isOneOf(value.tunnel, TUNNEL_STATES) &&
    isOptional(value.tunnelError, isString) &&
    isBoolean(value.localOnly) &&
    isBoolean(value.agentConnected) &&
    isOptional(value.deadLinks, isStringArray) &&
    isBoolean(value.ended) &&
    isOptional(value.reason, isString) &&
    isOptional(value.update, isSessionUpdate) &&
    isOptional(value.extensionUpdate, isBoolean) &&
    isOptional(value.bridgeUpdate, isBoolean) &&
    isOptional(value.sites, (v): v is Record<string, SiteSession> => isRecordOf(v, isSiteSession))
  );
}
