export type GracefulOptions = {
  server: import("node:http").Server;
  release?: () => Promise<void>;
  timeoutMs?: number;
  releaseTimeoutMs?: number;
  hardExitMs?: number;
  log?: (event: string, fields?: Record<string, unknown>) => unknown;
  exit?: (code: number) => unknown;
  signals?: string[];
  proc?: { on(signal: string, handler: () => void): unknown };
};
export function installGracefulShutdown(options: GracefulOptions): { shutdown(signal: string): Promise<void>; activeRequests(): number };

export function closeDatabasePool(registry: { nexoraPool?: { end(): Promise<void> } } | undefined, log?: (event: string, fields?: Record<string, unknown>) => void): Promise<boolean>;
