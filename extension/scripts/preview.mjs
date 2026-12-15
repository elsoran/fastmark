// Live HMR UI sandbox for iterating on Fastmark's overlay, panel, editor,
// viewport bar, and status states in any browser without reloading the extension.
import { createServer } from "vite";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const server = await createServer({
  root: path.join(root, "preview"),
  configFile: false,
  oxc: { jsx: { runtime: "automatic", importSource: "preact" } },
  server: { port: 5173, host: "127.0.0.1" },
});
await server.listen();
server.printUrls();
