// Graceful shutdown for a Node http server: stop accepting, let active requests finish, release resources, exit, all bounded.
//
//   SIGTERM/SIGINT -> stop accepting new connections and close idle keep-alive ones -> wait for active requests
//   -> `release()` (close the application and the database pool; itself bounded) -> exit 0
//   Active requests still running after `timeoutMs` are cut (their connections are destroyed, so PostgreSQL rolls back any open
//   transaction) and the process exits 1. A second signal is ignored: the sequence is already running and always ends.
//
// Pure Node, no Next.js imports, so it is tested directly (tests/unit/graceful-shutdown.test.ts) and by stopping the real container.
export function installGracefulShutdown({ server, release = async () => {}, timeoutMs = 20_000, releaseTimeoutMs = 5_000, hardExitMs = 2_000, log = () => {}, exit = process.exit, signals = ["SIGTERM", "SIGINT"], proc = process }) {
  let active = 0;
  let started = false;
  server.on("request", (_req, res) => {
    active += 1;
    let done = false;
    const finish = () => { if (!done) { done = true; active -= 1; } };
    res.once("close", finish);
    res.once("finish", finish);
  });

  async function shutdown(signal) {
    if (started) return;
    started = true;
    const began = Date.now();
    log("shutdown_started", { signal, activeRequests: active, timeoutMs });
    let forced = false;
    const closed = new Promise((resolve) => server.close(() => resolve()));
    // Idle keep-alive sockets hold close() open, and a socket that was busy when the signal arrived turns idle only after its
    // response: so sweep repeatedly while draining instead of once.
    server.closeIdleConnections?.();
    const sweep = setInterval(() => server.closeIdleConnections?.(), 100);
    const timer = setTimeout(() => {
      forced = true;
      log("shutdown_forced", { activeRequests: active, waitedMs: Date.now() - began });
      server.closeAllConnections?.();
      // A socket the server does not track (for example an upgraded one) would keep close() from ever calling back: never wait
      // longer than a short grace after cutting, so the exit code stays 1 instead of Docker's SIGKILL (137).
      setTimeout(() => { log("shutdown_complete", { forced: true, hardExit: true, waitedMs: Date.now() - began }); exit(1); }, hardExitMs).unref?.();
    }, timeoutMs);
    await closed;
    clearTimeout(timer);
    clearInterval(sweep);
    if (forced) { log("shutdown_complete", { forced: true, waitedMs: Date.now() - began }); exit(1); return; }
    let releaseTimer;
    try {
      await Promise.race([
        release(),
        new Promise((_, reject) => { releaseTimer = setTimeout(() => reject(new Error("release timed out")), releaseTimeoutMs); }),
      ]);
    } catch (error) {
      log("shutdown_release_failed", { name: error?.name ?? "Error", reason: String(error?.message ?? error).slice(0, 120) });
      clearTimeout(releaseTimer);
      log("shutdown_complete", { forced: false, releaseFailed: true, waitedMs: Date.now() - began });
      exit(1);
      return;
    }
    clearTimeout(releaseTimer);
    log("shutdown_complete", { forced: false, waitedMs: Date.now() - began });
    exit(0);
  }

  for (const signal of signals) proc.on(signal, () => void shutdown(signal));
  return { shutdown, activeRequests: () => active };
}

/**
 * Closes the application's database pool (src/server/db.ts keeps it on `globalThis.nexoraPool`) and says so in the log, so an operator
 * and the container rehearsal can see whether a pool existed and was closed. `registry` is `globalThis` in production.
 */
export async function closeDatabasePool(registry, log = () => {}) {
  const pool = registry?.nexoraPool;
  if (!pool) { log("database_pool_closed", { hadPool: false }); return false; }
  await pool.end();
  log("database_pool_closed", { hadPool: true });
  return true;
}
