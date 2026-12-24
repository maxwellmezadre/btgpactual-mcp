import { describe, expect, test } from "bun:test";
import type { BrowserClient } from "../src/browser/client.js";
import type { SyncOptions, SyncReport } from "../src/cache/sync.js";
import type { Ctx } from "../src/context.js";
import { AuthError, HttpError } from "../src/core/errors.js";
import { createMemorySessionStore } from "../src/session/store.js";
import { runWatch } from "../src/session/watch.js";
import { requestFull, watchStatus } from "../src/session/watch-state.js";
import { fakeClock, sampleSession } from "./helpers.js";

const HOUR = 60 * 60_000;
/** A session good for `ms` from the fake clock's start. */
const sessionFor = (ms: number, token = "tok-abcdefgh", id = "sid-abcdefgh") => {
  const timeFinish = 1_700_000_000_000 + ms;
  return sampleSession({ storage: { _a: token, _s: id, _sessionExpire: JSON.stringify({ time: HOUR, timeFinish }) } });
};

const MIN = 60_000;
const START = 1_700_000_000_000;

/** The two calls the loop makes to the cache. */
const memoryCache = () => {
  const meta = new Map<string, string | null>();
  return { getMeta: (key: string) => meta.get(key) ?? null, setMeta: (key: string, value: string | null) => void meta.set(key, value) };
};

/** Runs the loop for `minutes` of fake time; `renew` is told the minute and may throw. */
async function watch(minutes: number, renew: (minute: number, login: () => void, renewToken: () => void) => void = () => {}, onSleep: (minute: number, login: () => void) => void = () => {}, validFor = 24 * HOUR, restFails: (minute: number) => boolean = () => false, cache = memoryCache()) {
  const clock = fakeClock();
  const start = clock.now();
  const minute = () => Math.round((clock.now() - start) / MIN);
  const session = createMemorySessionStore(sessionFor(validFor));
  const login = () => session.save(sessionFor(validFor, "tok-new-login", "sid-new-login"));
  let tokens = 0;
  const renewToken = () => session.save(sessionFor(validFor, `tok-renewed-${++tokens}`));
  const log = { order: [] as string[], renewals: [] as number[], syncs: [] as Array<[number, string | undefined]>, notified: 0, closed: 0 };
  const client = {
    keepAlive: async () => {
      log.renewals.push(minute());
      log.order.push("renew");
      renew(minute(), login, renewToken);
      session.save({ ...sessionFor(validFor, session.data?.storage._a, session.data?.storage._s), savedAt: clock.now() });
    },
    close: async () => void (log.closed += 1),
    cooldownUntil: () => null,
  } as unknown as BrowserClient;
  const ctx = { now: clock.now, session, client: () => client, cache: () => cache, dispose: () => {} } as unknown as Ctx;
  await runWatch(ctx, { everyMs: 10 * MIN, fullEveryMs: 30 * MIN }, {
    sync: async (_ctx, o?: SyncOptions) => {
      log.syncs.push([minute(), o?.parts]);
      log.order.push(o?.parts ?? "all");
      return { steps: [{ step: "home", ok: o?.parts !== "rest" || !restFails(minute()) }] } as unknown as SyncReport;
    },
    sleep: async (ms) => {
      await clock.sleep(ms);
      onSleep(minute(), login);
    },
    report: () => {},
    notify: () => void (log.notified += 1),
    stopped: () => clock.now() - start >= minutes * MIN,
  });
  return log;
}

describe("watch", () => {
  test("renews on every round, reads everything now and then, browser closed between rounds", async () => {
    const log = await watch(38);
    expect(log.renewals).toEqual([0, 10, 20, 30]);
    expect(log.syncs).toEqual([[0, "balances"], [0, "rest"], [10, "balances"], [20, "balances"], [30, "balances"], [30, "rest"]]);
    // The renewal reuses the page the quick sync left open, and never waits for the slow part.
    expect(log.order.slice(0, 3)).toEqual(["balances", "renew", "rest"]);
    expect(log.closed).toBe(4);
  });

  test("a full read asked for runs at once, one time, and the state tells it", async () => {
    const cache = memoryCache();
    const seen: Array<ReturnType<typeof watchStatus>> = [];
    let asked = false;
    const log = await watch(38, undefined, (m) => {
      if (m === 13 && !asked) {
        asked = true;
        requestFull(cache, START + 12 * MIN);
        seen.push(watchStatus(cache));
      }
      if (m === 15) seen.push(watchStatus(cache));
    }, undefined, undefined, cache);
    expect(log.syncs.filter(([, parts]) => parts === "rest").map(([m]) => m)).toEqual([0, 13]);
    expect(log.renewals).toEqual([0, 10, 13, 23, 33]);
    expect(seen[0]).toMatchObject({ active: true, syncing: null, requested: true, lastFullAt: new Date(START).toISOString() });
    expect(seen.at(-1)).toMatchObject({ requested: false, error: null, failed: [], lastFullAt: new Date(START + 12.5 * MIN).toISOString() });
  });

  test("a request made with the session over waits for the login instead of calling the bank", async () => {
    const cache = memoryCache();
    const log = await watch(60, () => {
      throw new AuthError("caiu");
    }, (m) => {
      if (m === 30) requestFull(cache, START + 30 * MIN);
    }, 0, undefined, cache);
    expect(log.renewals).toEqual([0]);
    expect(watchStatus(cache)).toMatchObject({ active: true, nextRoundAt: null, error: expect.stringContaining("caiu") });
  });

  test("a restart keeps the date of the last full read", async () => {
    const cache = memoryCache();
    await watch(5, undefined, undefined, undefined, undefined, cache);
    const log = await watch(5, undefined, undefined, undefined, undefined, cache);
    expect(log.syncs).toEqual([[0, "balances"]]);
  });

  test("a full read that failed is read again on the next round, once", async () => {
    const rests = async (fails: (minute: number) => boolean) =>
      (await watch(58, undefined, undefined, undefined, fails)).syncs.filter(([, parts]) => parts === "rest").map(([minute]) => minute);
    expect(await rests((m) => m === 0)).toEqual([0, 10, 40]);
    expect(await rests(() => true)).toEqual([0, 10, 40, 50]);
  });

  test("a failure retries in 2 minutes, before the renewal runs out", async () => {
    const log = await watch(25, (m) => {
      if (m === 10) throw new HttpError(503, "fora do ar");
    });
    expect(log.renewals).toEqual([0, 10, 12, 22]);
    expect(log.notified).toBe(0);
  });

  test("three refusals: tells the user once, stops calling the bank, resumes on a new login", async () => {
    let loggedIn = false;
    const log = await watch(
      115,
      (m) => {
        if (m >= 10 && !loggedIn) throw new AuthError("401");
      },
      (m, login) => {
        if (m === 100 && !loggedIn) {
          loggedIn = true;
          login();
        }
      },
    );
    expect(log.renewals).toEqual([0, 10, 12, 14, 100, 110]);
    expect(log.notified).toBe(1);
  });

  test("past the deadline one refusal is enough: no waiting for three", async () => {
    const log = await watch(60, () => {
      throw new AuthError("401");
    }, undefined, -1);
    expect(log.renewals).toEqual([0]);
    expect(log.notified).toBe(1);
  });

  test("a token the app rotates by itself does not turn the loop into a hot one", async () => {
    const log = await watch(15, (_m, login) => login());
    expect(log.renewals).toEqual([0, 10]);
  });

  test("a token renewed in a round that then failed is not taken for a new login", async () => {
    const log = await watch(5, (_m, _login, renewToken) => {
      renewToken();
      throw new HttpError(0, "o botão não respondeu");
    });
    expect(log.renewals).toEqual([0, 2, 4]);
  });

  test("a login made while a round was failing is picked up, not slept over", async () => {
    let loggedIn = false;
    const log = await watch(8, (_m, login) => {
      if (loggedIn) return;
      loggedIn = true;
      login();
      throw new AuthError("401");
    });
    expect(log.renewals).toEqual([0, 0]);
  });
});
