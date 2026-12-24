import type { Ctx } from "../context.js";

// What `watch` is doing, kept in the cache so that any other process can tell,
// and the way to ask it for a full read. The one asking never opens a browser:
// two of them on one session get in each other's way.

const STATE = "watch.state";
const REQUEST = "watch.request";

export type WatchState = {
  pid: number;
  startedAt: number;
  finishedAt: number | null;
  full: boolean;
  /** Null: the session is over and it waits for a login. */
  nextAt: number | null;
  /** The last full read that got through, even if some screen failed. */
  lastFullAt: number | null;
  failed: Array<{ step: string; error: string }>;
  /** Why the whole round failed. */
  error: string | null;
};

type Cache = Pick<ReturnType<Ctx["cache"]>, "getMeta" | "setMeta">;

export const readState = (cache: Cache): WatchState | null => JSON.parse(cache.getMeta(STATE) ?? "null");
export const writeState = (cache: Cache, state: WatchState): void => cache.setMeta(STATE, JSON.stringify(state));

/** When the last full read was asked for (unix ms), or 0. */
export const requestedAt = (cache: Cache): number => Number(cache.getMeta(REQUEST) ?? 0);
export const requestFull = (cache: Cache, now: number): void => cache.setMeta(REQUEST, String(now));

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"; // Someone else's process: it exists.
  }
}

const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());

/** The state as the tools show it, or null when `watch` never ran on this machine. */
export function watchStatus(cache: Cache) {
  const state = readState(cache);
  if (!state) return null;
  const active = alive(state.pid);
  const running = active && state.finishedAt === null;
  return {
    active,
    syncing: running ? (state.full ? "full" : "quick") : null,
    requested: active && requestedAt(cache) > state.startedAt,
    lastRoundAt: iso(state.finishedAt ?? state.startedAt),
    lastFullAt: iso(state.lastFullAt),
    nextRoundAt: active && !running ? iso(state.nextAt) : null,
    error: state.error,
    failed: state.failed,
  };
}
