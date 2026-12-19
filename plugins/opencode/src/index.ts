import { Plugin } from "@opencode/plugin";
import {
  FastmarkClient,
  FastmarkError,
  discoverLocalSession,
  extractImagePaths,
  normalizeSessionUrl,
  type DiscoverFn,
  type DiscoveredSite,
  type OpenItemSummary,
} from "./client.js";
import { SessionWatcher } from "./watcher.js";

export interface FastmarkPluginDeps {
  discover?: DiscoverFn;
  fetch?: typeof fetch;
  watcherTimeoutSeconds?: number;
}

interface SessionConnection {
  client: FastmarkClient;
  watcher: SessionWatcher;
  origin?: string;
  directory: string;
}

interface ConnectArgs {
  url?: string;
  origin?: string;
}

interface ConnectResult {
  content: string;
  metadata?: Record<string, unknown>;
}

interface GetArgs {
  id: string;
  detail?: "lean" | "full";
}

interface ClaimArgs {
  id: string;
}

interface AskArgs {
  id: string;
  question: string;
  choices?: string[];
}

interface WaitArgs {
  timeout?: number;
  since?: number;
}

interface ResolveArgs {
  id: string;
  summary: string;
  files?: string[];
}

interface ErrorsArgs {
  url?: string;
}

function formatItemList(items: OpenItemSummary[]): string {
  if (items.length === 0) {
    return "No open Fastmark items yet. Listening in the background for new marks from Chrome.";
  }
  const lines = [`Open Fastmark items (${items.length}):`];
  for (const it of items) {
    const path = it.path ? ` on ${it.path}` : "";
    const comment = it.comment ? ` — ${it.comment}` : "";
    lines.push(`- ${it.id} [${it.kind}, ${it.status}]${path}${comment}`);
  }
  return lines.join("\n");
}

function matchSite(sites: DiscoveredSite[], originQuery: string): DiscoveredSite | undefined {
  const q = originQuery.trim().toLowerCase().replace(/\/+$/, "");
  return (
    sites.find((s) => s.origin.toLowerCase().replace(/\/+$/, "") === q) ??
    sites.find((s) => s.origin.toLowerCase().includes(q))
  );
}

/** Parses `/fastmark [url-or-origin]`: a URL/handoff prompt connects remotely; anything else picks a local site origin. */
export function parseConnectCommandArgs(text: string): ConnectArgs {
  const trimmed = text.trim();
  if (!trimmed) return {};
  if (/https?:\/\//i.test(trimmed)) return { url: trimmed };
  return { origin: trimmed };
}

export function createFastmarkPlugin(deps?: FastmarkPluginDeps): Plugin.Plugin {
  const fetchImpl = deps?.fetch;

  return Plugin.define({
    id: "fastmark",
    async setup(ctx) {
      const directory = ctx.location.directory;
      const readOption = (key: string): string | undefined => {
        const value = (ctx.options as Record<string, unknown> | undefined)?.[key];
        return typeof value === "string" && value.trim() ? value.trim() : undefined;
      };
      const discover =
        deps?.discover ??
        (() =>
          discoverLocalSession({
            bin: readOption("bin"),
            home: readOption("home"),
          }));
      const connections = new Map<string, SessionConnection>();

      const disconnectSession = (sessionID: string): boolean => {
        const existing = connections.get(sessionID);
        if (!existing) return false;
        existing.watcher.stop();
        connections.delete(sessionID);
        return true;
      };

      const requireClient = (sessionID: string): FastmarkClient => {
        const conn = connections.get(sessionID);
        if (!conn) {
          throw new Error(
            "This OpenCode session is not connected to Fastmark. Call `fastmark_connect` first.",
          );
        }
        return conn.client;
      };

      const connectFastmark = async (
        sessionID: string,
        args: ConnectArgs,
        signal?: AbortSignal,
      ): Promise<ConnectResult> => {
        let targetUrl: string | undefined;
        let resolvedOrigin: string | undefined;

        if (args.url) {
          targetUrl = normalizeSessionUrl(args.url);
        } else {
          const st = await discover();
          if (!st.active) {
            return {
              content:
                "No active Fastmark review session found. Open the Fastmark extension in Chrome " +
                "(Alt+Shift+M / Option+Shift+M), press Start session on the site, or pass a remote `url`.",
            };
          }
          const sites = st.sites ?? [];
          if (args.origin) {
            const picked = matchSite(sites, args.origin);
            if (!picked) {
              const avail = sites.map((s) => `- ${s.origin} (${s.openItems} open)`).join("\n");
              return {
                content: `No active Fastmark site matched "${args.origin}".\nActive sites:\n${avail || "(none yet)"}`,
              };
            }
            targetUrl = picked.localLink || picked.link;
            resolvedOrigin = picked.origin;
          } else if (sites.length === 1 && sites[0]) {
            targetUrl = sites[0].localLink || sites[0].link;
            resolvedOrigin = sites[0].origin;
          } else if (sites.length > 1) {
            const lines = [
              "Multiple sites are active in Fastmark. Ask the user which site to connect to, then call `fastmark_connect` with `origin`:",
            ];
            for (const s of sites) {
              const status = s.agentConnected ? "connected" : "waiting";
              lines.push(`- ${s.origin} (${s.openItems} open, ${status})`);
            }
            return { content: lines.join("\n") };
          } else if (st.localLink) {
            targetUrl = st.localLink;
          } else {
            return {
              content:
                "Fastmark bridge is running, but no review session has started yet. Open Fastmark on a browser tab " +
                "(Alt+Shift+M), press Start session, and run `fastmark_connect` again.",
            };
          }
        }

        // Replace any previous connection for this OpenCode session.
        disconnectSession(sessionID);

        const client = new FastmarkClient(targetUrl, {
          origin: resolvedOrigin,
          fetch: fetchImpl,
        });

        // Reading the index marks the browser Side Panel pill as Connected and initializes the cursor.
        await client.readIndex(signal);
        const openItems = await client.listItems(signal);
        // Grab current cursor so the background watcher only fires for items/replies arriving after connect.
        const initial = await client.wait({ timeout: 0 }, signal);

        const watcher = new SessionWatcher(
          client,
          {
            onUpdate: async (_update, prompt) => {
              await ctx.session.synthetic({
                sessionID,
                text: prompt,
                description: "Fastmark browser feedback",
                metadata: { source: "opencode-fastmark" },
              });
            },
            onEnded: async () => {
              if (connections.get(sessionID)?.watcher === watcher) {
                connections.delete(sessionID);
              }
            },
          },
          {
            initialCursor: initial.cursor,
            timeoutSeconds: deps?.watcherTimeoutSeconds ?? 45,
          },
        );

        connections.set(sessionID, {
          client,
          watcher,
          origin: resolvedOrigin,
          directory,
        });
        watcher.start();

        const where = resolvedOrigin ?? client.baseUrl;
        const nextStep =
          openItems.length > 0
            ? "\n\nStart working through the open items now using `fastmark_get`, `fastmark_claim`, `fastmark_ask`, and `fastmark_resolve`."
            : "\n\nWhen the user sends marks from Chrome, this session will automatically receive them and start working.";

        return {
          content: `Connected to Fastmark (${where}). Live watcher active.\n\n${formatItemList(openItems)}${nextStep}`,
          metadata: {
            origin: resolvedOrigin ?? null,
            openItems: openItems.length,
            watching: true,
          },
        };
      };

      const eventController = new AbortController();
      void (async () => {
        try {
          for await (const event of ctx.event.subscribe({
            types: ["session.deleted"],
            signal: eventController.signal,
          })) {
            if (event.type === "session.deleted") {
              const id = event.data?.sessionID;
              if (id) disconnectSession(id);
            }
          }
        } catch {
          // Event subscription is best-effort.
        }
      })();

      await ctx.tool.transform((editor) => {
        editor.add({
          name: "fastmark_connect",
          description:
            "Connect this OpenCode session to an active Fastmark browser review session and start listening for live marks. " +
            "With no arguments, discovers the local Fastmark bridge automatically. If multiple sites are open, returns the list so you can re-call with `origin`. " +
            "For remote/SSH sessions, pass `url` with the Fastmark `/s/<secret>/` link.",
          input: {
            type: "object",
            properties: {
              url: {
                type: "string",
                description:
                  "Optional Fastmark session URL (or pasted handoff prompt) for remote/manual connection.",
              },
              origin: {
                type: "string",
                description:
                  "Site origin (or substring, e.g. localhost:3000) when multiple sites are open in Fastmark.",
              },
            },
            additionalProperties: false,
          },
          async execute(rawArgs, toolCtx) {
            return connectFastmark(
              String(toolCtx.sessionID),
              (rawArgs ?? {}) as ConnectArgs,
              toolCtx.signal,
            );
          },
        });

        editor.add({
          name: "fastmark_disconnect",
          description:
            "Disconnect this OpenCode session from Fastmark and stop listening for live browser marks.",
          input: {
            type: "object",
            properties: {},
            additionalProperties: false,
          },
          async execute(_rawArgs, toolCtx) {
            const had = disconnectSession(String(toolCtx.sessionID));
            if (!had) {
              return { content: "This session is not currently connected to Fastmark." };
            }
            return { content: "Disconnected from Fastmark and stopped the background watcher." };
          },
        });

        editor.add({
          name: "fastmark_list",
          description: "List all open Fastmark feedback items for the connected site.",
          input: {
            type: "object",
            properties: {},
            additionalProperties: false,
          },
          async execute(_rawArgs, toolCtx) {
            const client = requireClient(String(toolCtx.sessionID));
            const items = await client.listItems(toolCtx.signal);
            return {
              content: formatItemList(items),
              metadata: { count: items.length },
            };
          },
        });

        editor.add({
          name: "fastmark_get",
          description:
            "Get full Markdown details and cropped screenshot(s) for a Fastmark item. " +
            "Use `detail: 'full'` when you also need computed styles, trimmed outerHTML, ancestors, and the full-viewport screenshot.",
          input: {
            type: "object",
            properties: {
              id: { type: "string", description: "Fastmark item ID" },
              detail: {
                type: "string",
                enum: ["lean", "full"],
                description:
                  "Detail level: 'lean' (default) or 'full' (adds styles, outerHTML, viewport.png).",
              },
            },
            required: ["id"],
            additionalProperties: false,
          },
          async execute(rawArgs, toolCtx) {
            const args = rawArgs as GetArgs;
            const client = requireClient(String(toolCtx.sessionID));
            const mode = args.detail ?? "lean";
            const markdown = await client.getItem(args.id, mode, toolCtx.signal);
            const imagePaths = extractImagePaths(markdown, mode);
            const content: Array<
              | { type: "text"; text: string }
              | { type: "file"; uri: string; mime: string; name?: string }
            > = [{ type: "text", text: markdown }];

            for (const rel of imagePaths) {
              const img = await client.fetchImageDataUrl(rel, toolCtx.signal);
              if (img) {
                const filename = rel.split("/").pop() ?? "screenshot.png";
                content.push({
                  type: "file",
                  uri: img.dataUrl,
                  mime: img.mime,
                  name: filename,
                });
              }
            }

            return {
              content,
              metadata: { id: args.id, detail: mode, images: content.length - 1 },
            };
          },
        });

        editor.add({
          name: "fastmark_claim",
          description:
            "Claim an open Fastmark item before starting work so the browser pin updates to 'Agent working'.",
          input: {
            type: "object",
            properties: {
              id: { type: "string", description: "Fastmark item ID" },
            },
            required: ["id"],
            additionalProperties: false,
          },
          async execute(rawArgs, toolCtx) {
            const args = rawArgs as ClaimArgs;
            const client = requireClient(String(toolCtx.sessionID));
            await client.claim(args.id, toolCtx.signal);
            return { content: `Claimed ${args.id}. Browser pin updated to "Agent working".` };
          },
        });

        editor.add({
          name: "fastmark_ask",
          description:
            "Ask the reviewer a clarifying question inline on the Fastmark pin. " +
            "Provide up to 4 short choices with the recommended option first.",
          input: {
            type: "object",
            properties: {
              id: { type: "string", description: "Fastmark item ID" },
              question: {
                type: "string",
                description: "Short clarifying question for the reviewer",
              },
              choices: {
                type: "array",
                items: { type: "string" },
                maxItems: 4,
                description: "Up to 4 quick-reply choices (put the recommended option first).",
              },
            },
            required: ["id", "question"],
            additionalProperties: false,
          },
          async execute(rawArgs, toolCtx) {
            const args = rawArgs as AskArgs;
            const client = requireClient(String(toolCtx.sessionID));
            try {
              await client.ask(args.id, args.question, args.choices, toolCtx.signal);
              return {
                content: `Question posted on ${args.id}. When the reviewer answers in Chrome, this session will be notified automatically.`,
              };
            } catch (err: unknown) {
              if (err instanceof FastmarkError && err.status === 403) {
                return {
                  content: `Cannot ask question on ${args.id}: the reviewer disabled agent questions in Fastmark Settings.`,
                };
              }
              throw err;
            }
          },
        });

        editor.add({
          name: "fastmark_wait",
          description:
            "Explicitly wait for new Fastmark items or reviewer replies (fallback if you want to block synchronously).",
          input: {
            type: "object",
            properties: {
              timeout: {
                type: "number",
                minimum: 0,
                maximum: 45,
                description: "Seconds to wait (0–45, default 45).",
              },
              since: {
                type: "number",
                description: "Optional event cursor from a previous wait call.",
              },
            },
            additionalProperties: false,
          },
          async execute(rawArgs, toolCtx) {
            const args = (rawArgs ?? {}) as WaitArgs;
            const client = requireClient(String(toolCtx.sessionID));
            const res = await client.wait(
              { timeout: args.timeout ?? 45, since: args.since },
              toolCtx.signal,
            );
            return { content: JSON.stringify(res, null, 2) };
          },
        });

        editor.add({
          name: "fastmark_resolve",
          description:
            "Resolve a Fastmark item after fixing it, showing a concise 1–2 sentence summary on the browser pin.",
          input: {
            type: "object",
            properties: {
              id: { type: "string", description: "Fastmark item ID" },
              summary: {
                type: "string",
                description: "Concise 1–2 sentence summary of what changed",
              },
              files: {
                type: "array",
                items: { type: "string" },
                description: "Optional list of modified file paths",
              },
            },
            required: ["id", "summary"],
            additionalProperties: false,
          },
          async execute(rawArgs, toolCtx) {
            const args = rawArgs as ResolveArgs;
            const client = requireClient(String(toolCtx.sessionID));
            await client.resolve(args.id, args.summary, args.files, toolCtx.signal);
            return {
              content: `Resolved ${args.id}. Reviewer can now Accept or Reopen in Chrome.`,
            };
          },
        });

        editor.add({
          name: "fastmark_errors",
          description:
            "Fetch deduplicated recent browser console and runtime errors captured by Fastmark.",
          input: {
            type: "object",
            properties: {
              url: {
                type: "string",
                description: "Optional page URL to filter errors to a specific page.",
              },
            },
            additionalProperties: false,
          },
          async execute(rawArgs, toolCtx) {
            const args = (rawArgs ?? {}) as ErrorsArgs;
            const client = requireClient(String(toolCtx.sessionID));
            return { content: await client.errors(args.url, toolCtx.signal) };
          },
        });
      });

      await ctx.command.transform((editor) => {
        editor.add({
          name: "fastmark",
          description: "Connect to the active Fastmark review session",
          async execute({ sessionID, prompt, delivery }) {
            let content: string;
            try {
              const result = await connectFastmark(
                String(sessionID),
                parseConnectCommandArgs(prompt.text ?? ""),
              );
              content = result.content;
            } catch (err: unknown) {
              const message = err instanceof Error ? err.message : String(err);
              content = `Fastmark connection failed: ${message}`;
            }
            await ctx.session.synthetic({
              sessionID,
              text: content,
              description: "Fastmark connection",
              metadata: { source: "opencode-fastmark", command: prompt.text },
              delivery,
            });
          },
        });
      });

      return () => {
        eventController.abort();
        for (const id of [...connections.keys()]) {
          disconnectSession(id);
        }
      };
    },
  });
}

export const FastmarkPlugin: Plugin.Plugin = createFastmarkPlugin();
export default FastmarkPlugin;
