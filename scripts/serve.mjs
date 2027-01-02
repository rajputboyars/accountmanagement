// Production entry point (used by the Docker image): the Next.js server with a bounded graceful shutdown.
// `next start` does drain active requests on SIGTERM, but with no upper bound (only Docker's SIGKILL ends a hung request), exit code 143
// and no database pool release; this starts the same Next.js application through its documented programmatic API and owns the sequence. Configuration comes only from the environment.
//   PORT (3000), HOSTNAME (0.0.0.0), SHUTDOWN_TIMEOUT_MS (20000; keep below the container's stop_grace_period of 30 s)
import http from "node:http";
import next from "next";
import { closeDatabasePool, installGracefulShutdown } from "./lib/graceful.mjs";

const port = Number.parseInt(process.env.PORT ?? "3000", 10);
const hostname = process.env.HOSTNAME ?? "0.0.0.0";
const timeoutMs = Math.min(Math.max(Number.parseInt(process.env.SHUTDOWN_TIMEOUT_MS ?? "20000", 10) || 20000, 1000), 25000);
const log = (event, fields = {}) => console.info(JSON.stringify({ level: "info", event, at: new Date().toISOString(), ...fields }));

const app = next({ dev: false, hostname, port });
const handle = app.getRequestHandler();
await app.prepare();
const server = http.createServer((req, res) => void handle(req, res));
installGracefulShutdown({
  server,
  timeoutMs,
  log,
  release: async () => {
    await app.close?.().catch(() => undefined);
    await closeDatabasePool(globalThis, log); // the pool db.ts keeps on globalThis; idle connections close cleanly
  },
});
server.listen(port, hostname, () => log("server_listening", { port, timeoutMs }));
