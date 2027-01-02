import { EventEmitter } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { closeDatabasePool, installGracefulShutdown } from "../../scripts/lib/graceful.mjs";

type Event = { event: string; [key: string]: unknown };
const open: http.Server[] = [];
afterEach(() => { for (const server of open.splice(0)) { server.closeAllConnections(); server.close(); } });

/** A real http server whose handler takes `holdMs` to answer, plus a recorded exit code and log. */
async function start(opts: { holdMs?: number; timeoutMs?: number; release?: () => Promise<void>; releaseTimeoutMs?: number } = {}) {
  const events: Event[] = [];
  const exits: number[] = [];
  const proc = new EventEmitter();
  const server = http.createServer((req, res) => {
    if (req.url === "/fast") return void res.end("fast");
    setTimeout(() => res.end("done"), opts.holdMs ?? 300);
  });
  open.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const exited = new Promise<number>((resolve) => { /* resolved by exit() below */ exits.push = ((code: number) => { resolve(code); return 1; }) as never; });
  const handle = installGracefulShutdown({
    server, proc, timeoutMs: opts.timeoutMs ?? 2000, releaseTimeoutMs: opts.releaseTimeoutMs ?? 500, release: opts.release,
    log: (event: string, fields?: object) => events.push({ event, ...fields }),
    exit: (code: number) => exits.push(code),
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { server, events, exits, exited, proc, handle, base };
}

describe("graceful shutdown", () => {
  it("lets an active request finish, refuses new connections, releases resources, then exits 0", async () => {
    const order: string[] = [];
    const s = await start({ holdMs: 400, release: async () => { order.push("released"); } });
    const slow = fetch(`${s.base}/slow`, { keepalive: false }).then(async (r) => ({ status: r.status, body: await r.text() }));
    await new Promise((r) => setTimeout(r, 100));
    expect(s.handle.activeRequests()).toBe(1);
    s.proc.emit("SIGTERM");
    await new Promise((r) => setTimeout(r, 50));
    await expect(fetch(`${s.base}/fast`, { keepalive: false })).rejects.toThrow(); // no new request is accepted while draining
    expect(await slow).toEqual({ status: 200, body: "done" }); // the active one completed in full
    const code = await s.exited;
    expect({ code, events: s.events }).toMatchObject({ code: 0 });
    expect(order).toEqual(["released"]);
    expect(s.events.map((e) => e.event)).toEqual(["shutdown_started", "shutdown_complete"]);
    expect(s.events[0]).toMatchObject({ signal: "SIGTERM", activeRequests: 1 });
    expect(s.events[1]).toMatchObject({ forced: false });
  });

  it("is bounded: a request that outlasts the timeout is cut and the exit code is 1", async () => {
    const s = await start({ holdMs: 10_000, timeoutMs: 400 });
    const hung = fetch(`${s.base}/slow`, { keepalive: false }).then(() => "answered", () => "cut");
    await new Promise((r) => setTimeout(r, 100));
    const started = Date.now();
    s.proc.emit("SIGTERM");
    expect(await s.exited).toBe(1);
    expect(Date.now() - started).toBeLessThan(1500);
    expect(await hung).toBe("cut");
    expect(s.events.map((e) => e.event)).toEqual(["shutdown_started", "shutdown_forced", "shutdown_complete"]);
    expect(s.events[1]).toMatchObject({ activeRequests: 1 });
  });

  it("does not wait for idle keep-alive connections", async () => {
    const s = await start();
    const agent = new http.Agent({ keepAlive: true });
    await new Promise<void>((resolve) => http.get(`${s.base}/fast`, { agent }, (res) => { res.resume(); res.on("end", resolve); }));
    const started = Date.now();
    s.proc.emit("SIGINT");
    expect(await s.exited).toBe(0);
    expect(Date.now() - started).toBeLessThan(1000);
    agent.destroy();
  });

  it("ignores a second signal, and bounds a release step that hangs or fails", async () => {
    let calls = 0;
    const s = await start({ release: async () => { calls += 1; await new Promise(() => undefined); }, releaseTimeoutMs: 200 });
    s.proc.emit("SIGTERM");
    s.proc.emit("SIGTERM");
    expect(await s.exited).toBe(1); // a release that never finishes must not hang the stop
    expect(calls).toBe(1);
    expect(s.events.map((e) => e.event)).toEqual(["shutdown_started", "shutdown_release_failed", "shutdown_complete"]);
  });
});

describe("closeDatabasePool", () => {
  it("ends the pool kept on globalThis by src/server/db.ts and reports it; no pool is reported too", async () => {
    const events: string[] = [];
    let ended = 0;
    const registry = { nexoraPool: { end: async () => { ended += 1; } } };
    expect(await closeDatabasePool(registry, (event, fields) => events.push(`${event}:${fields?.hadPool}`))).toBe(true);
    expect(await closeDatabasePool({}, (event, fields) => events.push(`${event}:${fields?.hadPool}`))).toBe(false);
    expect(ended).toBe(1);
    expect(events).toEqual(["database_pool_closed:true", "database_pool_closed:false"]);
  });
  it("uses the same global key that src/server/db.ts writes (the coupling serve.mjs depends on)", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("src/server/db.ts", "utf8")).toContain("nexoraPool?: Pool");
    expect(readFileSync("scripts/serve.mjs", "utf8")).toContain("closeDatabasePool(globalThis");
  });
});

describe("forced shutdown never depends on the server calling back", () => {
  it("exits 1 shortly after cutting connections even when server.close never completes (an untracked socket)", async () => {
    const proc = new EventEmitter();
    const events: string[] = [];
    const server = Object.assign(new EventEmitter(), { close: () => undefined, closeIdleConnections: () => undefined, closeAllConnections: () => events.push("cut") });
    const exited = new Promise<number>((resolve) => installGracefulShutdown({ server: server as unknown as http.Server, timeoutMs: 100, hardExitMs: 150, log: (e: string) => events.push(e), exit: (code: number) => resolve(code), proc }));
    proc.emit("SIGTERM");
    expect(await exited).toBe(1);
    expect(events).toEqual(["shutdown_started", "shutdown_forced", "cut", "shutdown_complete"]);
  });
});
