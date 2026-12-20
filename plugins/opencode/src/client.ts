import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface DiscoveredSite {
  origin: string;
  localLink: string;
  link: string;
  openItems: number;
  agentConnected: boolean;
}

export interface LocalStatus {
  active: boolean;
  pid?: number;
  openItems?: number;
  localBaseUrl?: string;
  localLink?: string;
  allowQuestions?: boolean;
  sites?: DiscoveredSite[];
}

export interface OpenItemSummary {
  id: string;
  kind: string;
  status: string;
  path?: string;
  comment?: string;
}

export interface WaitReply {
  id: string;
  question: string;
  reply: string;
}

export interface WaitResponse {
  items: OpenItemSummary[];
  replies: WaitReply[];
  cursor: number;
}

export class FastmarkError extends Error {
  readonly status: number;
  readonly ended: boolean;

  constructor(message: string, status: number) {
    super(message);
    this.name = "FastmarkError";
    this.status = status;
    this.ended = status === 410;
  }
}

export interface DiscoverOptions {
  /** Explicit CLI path (plugin option `bin`); wins over `FASTMARK_BIN`. */
  bin?: string;
  /** Fastmark data dir to query (plugin option `home`); sets `FASTMARK_HOME`. */
  home?: string;
  env?: NodeJS.ProcessEnv;
}

function binaryCandidates(
  env: NodeJS.ProcessEnv,
  explicitBin?: string,
  explicitHome?: string,
): string[] {
  const explicit = explicitBin?.trim() || env.FASTMARK_BIN?.trim();
  if (explicit) return [explicit];

  const isWin = process.platform === "win32";
  const exe = isWin ? "fastmark.exe" : "fastmark";
  const customHome = explicitHome?.trim() || env.FASTMARK_HOME?.trim();
  const fromHome = customHome
    ? isWin
      ? [join(customHome, exe), join(customHome, "bin", exe)]
      : [join(customHome, "bin", exe), join(customHome, exe)]
    : [];
  const localAppData = env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local");
  const installed = isWin
    ? [join(localAppData, "Fastmark", exe), join(localAppData, "Fastmark", "bin", exe)]
    : [join(homedir(), ".fastmark", "bin", exe)];
  // In this repo checkout, fall back to locally built bridges (debug first).
  // In a published package these sibling paths do not exist and are ignored.
  const devBuilds = ["debug", "release"].map((profile) =>
    fileURLToPath(new URL(`../../../bridge/target/${profile}/${exe}`, import.meta.url)),
  );
  const existing = [...new Set([...fromHome, ...installed, ...devBuilds])].filter((candidate) =>
    existsSync(candidate),
  );
  return [...existing, exe];
}

export function resolveFastmarkBinary(options?: {
  bin?: string;
  home?: string;
  env?: NodeJS.ProcessEnv;
}): string {
  const env = options?.env ?? process.env;
  const candidates = binaryCandidates(env, options?.bin, options?.home);
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[candidates.length - 1]!;
}

export type DiscoverFn = () => Promise<LocalStatus>;

export async function discoverLocalSession(options?: DiscoverOptions): Promise<LocalStatus> {
  const env = options?.env ?? process.env;
  const runEnv = options?.home ? { ...env, FASTMARK_HOME: options.home } : env;
  const candidates = binaryCandidates(env, options?.bin, options?.home);
  const tried: string[] = [];
  let invalid: { bin: string; output: string } | null = null;
  let legacyNoSession = false;

  for (const bin of candidates) {
    let stdout = "";
    let stderr = "";
    let code: string | number | undefined;
    try {
      const result = await execFileAsync(bin, ["status", "--json"], {
        timeout: 5_000,
        windowsHide: true,
        env: runEnv,
      });
      stdout = result.stdout;
    } catch (err: unknown) {
      const e = err as { stdout?: string; stderr?: string; code?: string | number };
      if (e.code === "ENOENT") continue;
      stdout = typeof e.stdout === "string" ? e.stdout : "";
      stderr = typeof e.stderr === "string" ? e.stderr : "";
      code = e.code;
    }
    tried.push(bin);
    const parsed = parseLocalStatus(stdout);
    if (parsed) return parsed;
    const output = `${stdout}\n${stderr}`;
    if (/no review session is running/i.test(output)) {
      // Legacy CLI without `status --json`. Keep checking newer candidates
      // (e.g. a repo dev build) before settling on "inactive".
      legacyNoSession = true;
      continue;
    }
    invalid = {
      bin,
      output: (stdout || stderr || `exit ${String(code ?? 0)}`).trim().slice(0, 120),
    };
  }

  if (legacyNoSession && invalid === null) return { active: false };
  if (tried.length === 0) {
    throw new Error(
      `Could not find the \`fastmark\` binary (checked ${candidates.join(", ")}). Install Fastmark, set FASTMARK_BIN, or pass the plugin's \`bin\` option.`,
    );
  }
  const bad = invalid ?? { bin: tried[0]!, output: "" };
  throw new Error(
    `Fastmark CLI at ${bad.bin} did not return JSON for \`status --json\` (${bad.output || "no output"}). Update Fastmark, set FASTMARK_BIN, or pass the plugin's \`bin\` option.`,
  );
}

/** Parses `fastmark status --json`; legacy human-readable output returns null. */
export function parseLocalStatus(raw: string): LocalStatus | null {
  const text = raw.trim();
  if (!text.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(text) as Partial<LocalStatus>;
    if (!parsed || typeof parsed.active !== "boolean") return null;
    return parsed as LocalStatus;
  } catch {
    return null;
  }
}

/**
 * Accepts either a direct Fastmark session URL (`https://.../s/<secret>/` or
 * `http://127.0.0.1:<port>/s/<secret>/`) or a pasted Fastmark handoff prompt
 * containing that URL, and normalizes it to end with `/`.
 */
export function normalizeSessionUrl(input: string): string {
  const trimmed = input.trim();
  const match = trimmed.match(/https?:\/\/[^\s"'<>]+\/s\/[A-Za-z0-9_-]+\/?/);
  const candidate = match ? match[0] : trimmed;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error(`Invalid Fastmark session URL: ${input}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported Fastmark URL protocol: ${parsed.protocol}`);
  }
  if (!/\/s\/[A-Za-z0-9_-]+\/?$/.test(parsed.pathname)) {
    throw new Error(`Fastmark session URL must end with /s/<secret>/: ${candidate}`);
  }
  const normalized = `${parsed.origin}${parsed.pathname}`;
  return normalized.endsWith("/") ? normalized : `${normalized}/`;
}

export class FastmarkClient {
  readonly baseUrl: string;
  readonly origin?: string;
  private readonly fetchImpl: typeof fetch;

  constructor(baseUrl: string, options?: { origin?: string; fetch?: typeof fetch }) {
    this.baseUrl = normalizeSessionUrl(baseUrl);
    this.origin = options?.origin;
    this.fetchImpl = options?.fetch ?? globalThis.fetch;
  }

  private url(path: string): string {
    return `${this.baseUrl}${path.replace(/^\/+/, "")}`;
  }

  private async request(path: string, init?: RequestInit): Promise<Response> {
    const resp = await this.fetchImpl(this.url(path), init);
    if (!resp.ok) {
      let msg = `Fastmark request failed (${resp.status})`;
      try {
        const text = await resp.text();
        if (text.trim()) {
          try {
            const json = JSON.parse(text) as { error?: string };
            msg = json.error ? `${json.error} (${resp.status})` : `${text.trim()} (${resp.status})`;
          } catch {
            msg = `${text.trim()} (${resp.status})`;
          }
        }
      } catch {
        // ignore body read error
      }
      throw new FastmarkError(msg, resp.status);
    }
    return resp;
  }

  async readIndex(signal?: AbortSignal): Promise<string> {
    const resp = await this.request("", { method: "GET", signal });
    return resp.text();
  }

  async listItems(signal?: AbortSignal): Promise<OpenItemSummary[]> {
    const resp = await this.request("items", { method: "GET", signal });
    const data = (await resp.json()) as { items?: OpenItemSummary[] };
    return data.items ?? [];
  }

  async getItem(
    id: string,
    detail: "lean" | "full" = "lean",
    signal?: AbortSignal,
  ): Promise<string> {
    const qs = detail === "full" ? "?detail=full" : "";
    const resp = await this.request(`items/${encodeURIComponent(id)}${qs}`, {
      method: "GET",
      signal,
    });
    return resp.text();
  }

  async fetchImageDataUrl(
    relativePath: string,
    signal?: AbortSignal,
  ): Promise<{ mime: string; dataUrl: string } | null> {
    try {
      const resp = await this.fetchImpl(this.url(relativePath), { method: "GET", signal });
      if (!resp.ok) return null;
      const mime = resp.headers.get("content-type")?.split(";")[0]?.trim() || "image/png";
      const buf = Buffer.from(await resp.arrayBuffer());
      return {
        mime,
        dataUrl: `data:${mime};base64,${buf.toString("base64")}`,
      };
    } catch {
      return null;
    }
  }

  async claim(id: string, signal?: AbortSignal): Promise<unknown> {
    const resp = await this.request(`items/${encodeURIComponent(id)}/claim`, {
      method: "POST",
      signal,
    });
    return resp.json();
  }

  async ask(
    id: string,
    question: string,
    choices?: string[],
    signal?: AbortSignal,
  ): Promise<unknown> {
    const body: { question: string; choices?: string[] } = { question };
    if (choices && choices.length > 0) {
      body.choices = choices.slice(0, 4);
    }
    const resp = await this.request(`items/${encodeURIComponent(id)}/ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
    return resp.json();
  }

  async wait(
    options?: { timeout?: number; since?: number },
    signal?: AbortSignal,
  ): Promise<WaitResponse> {
    const params = new URLSearchParams();
    if (options?.timeout !== undefined) {
      params.set("timeout", String(Math.max(0, Math.min(45, Math.floor(options.timeout)))));
    } else {
      params.set("timeout", "45");
    }
    if (options?.since !== undefined) {
      params.set("since", String(options.since));
    }
    const resp = await this.request(`wait?${params.toString()}`, {
      method: "GET",
      signal,
    });
    const data = (await resp.json()) as Partial<WaitResponse>;
    return {
      items: data.items ?? [],
      replies: data.replies ?? [],
      cursor: typeof data.cursor === "number" ? data.cursor : (options?.since ?? 0),
    };
  }

  async resolve(
    id: string,
    summary: string,
    files?: string[],
    signal?: AbortSignal,
  ): Promise<unknown> {
    const body: { summary: string; files?: string[] } = { summary };
    if (files && files.length > 0) {
      body.files = files;
    }
    const resp = await this.request(`items/${encodeURIComponent(id)}/resolve`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
    return resp.json();
  }

  async errors(pageUrl?: string, signal?: AbortSignal): Promise<string> {
    const qs = pageUrl ? `?url=${encodeURIComponent(pageUrl)}` : "";
    const resp = await this.request(`errors${qs}`, { method: "GET", signal });
    return resp.text();
  }
}

/**
 * Extracts linked image paths (`items/<id>/crop.png`, `items/<id>/viewport.png`,
 * or `blobs/...`) referenced in Fastmark item Markdown.
 */
export function extractImagePaths(markdown: string, detail: "lean" | "full"): string[] {
  const found = new Set<string>();
  const add = (raw: string | undefined): void => {
    if (!raw || raw.includes("..")) return;
    const valid =
      /^items\/[A-Za-z0-9_-]+\/(?:crop|before|after|viewport)\.png$/.test(raw) ||
      /^blobs\/[A-Za-z0-9_-]+\.png$/.test(raw);
    if (!valid) return;
    if (detail === "lean" && raw.endsWith("/viewport.png")) return;
    found.add(raw);
  };
  // Markdown image syntax, and the plain `Images: items/<id>/<role>.png · …` line the bridge emits.
  for (const re of [
    /!\[[^\]]*\]\(((?:items|blobs)\/[^)\s]+\.png)\)/g,
    /(?:^|[\s·:])((?:items|blobs)\/[A-Za-z0-9_./-]+\.png)(?=$|[\s·])/gm,
  ]) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(markdown)) !== null) add(m[1]);
  }
  return [...found];
}
