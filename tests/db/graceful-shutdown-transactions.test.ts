import { EventEmitter } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { installGracefulShutdown } from "../../scripts/lib/graceful.mjs";
import { setupTestDatabase } from "../helpers/test-db";

/**
 * A request that is inside a database transaction when the stop signal arrives must commit (drain), and a request that outlasts the
 * bound must be cut so PostgreSQL rolls its transaction back. Uses a real server and a real PostgreSQL.
 */
const db = setupTestDatabase();

async function scenario(sleepSeconds: number, timeoutMs: number) {
  await db.ownerPool.query("create table if not exists shutdown_probe (id serial primary key, note text)");
  await db.ownerPool.query("truncate shutdown_probe");
  const pool = new Pool({ connectionString: (db.ownerPool as unknown as { options: { connectionString: string } }).options.connectionString, max: 2 });
  pool.on("error", () => undefined); // the terminated backend surfaces as an idle-client error, as it does in db.ts
  const proc = new EventEmitter();
  const events: string[] = [];
  let released = false;
  const server = http.createServer((_req, res) => {
    void (async () => {
      const client = await pool.connect();
      try {
        await client.query("begin");
        await client.query("insert into shutdown_probe (note) values ('written inside the transaction')");
        await client.query(`select pg_sleep(${sleepSeconds})`);
        await client.query("commit");
        res.end("committed");
      } catch {
        res.destroy();
      } finally {
        client.release();
      }
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const exited = new Promise<number>((resolve) => installGracefulShutdown({
    server, proc, timeoutMs, releaseTimeoutMs: 2000,
    release: async () => { released = true; await pool.end(); },
    log: (event: string) => events.push(event), exit: resolve,
  }));
  const request = fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, { keepalive: false }).then((r) => r.text(), () => "cut");
  await new Promise((r) => setTimeout(r, 300));
  proc.emit("SIGTERM");
  return { exited, request, events, released: () => released, pool };
}
const rows = async () => (await db.ownerPool.query("select count(*)::int as n from shutdown_probe")).rows[0].n as number;

describe("graceful shutdown with a database transaction in flight", () => {
  it("lets the transaction commit, answers the caller, closes the pool, and exits 0", async () => {
    const run = await scenario(1, 5000);
    expect(await run.request).toBe("committed");
    expect(await run.exited).toBe(0);
    expect(run.released()).toBe(true);
    expect(await rows()).toBe(1);
    expect(run.events).toEqual(["shutdown_started", "shutdown_complete"]);
  });

  it("when the bound is reached the caller is cut and the exit code is 1", async () => {
    const run = await scenario(4, 500);
    expect(await run.request).toBe("cut");
    expect(await run.exited).toBe(1);
    expect(run.events).toEqual(["shutdown_started", "shutdown_forced", "shutdown_complete"]);
    // The real process exits here and its sockets close, so PostgreSQL aborts the open transaction. This test process lives on, so
    // drop the connection the same way (terminate the backend) and check that nothing was committed.
    await db.ownerPool.query("select pg_terminate_backend(pid) from pg_stat_activity where query like '%pg_sleep%' and pid <> pg_backend_pid()");
    await new Promise((r) => setTimeout(r, 500));
    await run.pool.end().catch(() => undefined);
    expect(await rows()).toBe(0);
  });
});
