import { describe, expect, test } from "bun:test";
import { createBrowserClient, backoffMs, isRetryable } from "../src/browser/client.js";
import type { Bridge } from "../src/browser/transport.js";
import { AuthError, CaptchaError, HttpError } from "../src/core/errors.js";
import { fakeClock, memoryCooldown, silentLogger } from "./helpers.js";

function stubBridge(over: Partial<Bridge> = {}): Bridge {
  return {
    apiGet: async (path) => ({ status: 200, url: path, body: "{}" }),
    apiPost: async (path) => ({ status: 200, url: path, body: "{}" }),
    render: async (path) => ({ url: path, title: "", html: "" }),
    interact: async () => ({ url: "", title: "", html: "" }),
    keepAlive: async () => {},
    account: () => "123456",
    running: () => true,
    close: async () => {},
    ...over,
  };
}

function wire(bridge: Bridge, random = () => 0, callTimeoutMs?: number) {
  const clock = fakeClock();
  const cooldown = memoryCooldown();
  const client = createBrowserClient(
    { bridge, minIntervalMs: 1500, jitterMs: 1500, log: silentLogger(), cooldown, ...(callTimeoutMs ? { callTimeoutMs } : {}) },
    { sleep: clock.sleep, now: clock.now, random },
  );
  return { client, clock, cooldown };
}

/** A bridge call that never settles: a fetch left hanging after the Mac slept. */
const never = <T>(): Promise<T> => new Promise<T>(() => {});

/** Fails the test instead of hanging the whole run when the queue stays blocked. */
const within = <T>(p: Promise<T>, ms = 1000): Promise<T> =>
  Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`still waiting after ${ms} ms`)), ms))]);

describe("browser client", () => {
  test("backoff grows and caps", () => {
    expect(backoffMs(1)).toBe(20_000);
    expect(backoffMs(2)).toBe(40_000);
    expect(backoffMs(99)).toBe(5 * 60_000);
  });

  test("isRetryable only for transient errors", () => {
    expect(isRetryable(new HttpError(0, "x"))).toBe(true);
    expect(isRetryable(new HttpError(503, "x"))).toBe(true);
    expect(isRetryable(new HttpError(429, "x"))).toBe(true);
    expect(isRetryable(new HttpError(405, "x"))).toBe(false);
    expect(isRetryable(new HttpError(404, "x"))).toBe(false);
    expect(isRetryable(new AuthError("x"))).toBe(false);
    expect(isRetryable(new CaptchaError("x"))).toBe(false);
  });

  test("a 403 of the API passes on a retry; three in a row are a lost session", async () => {
    const clock = fakeClock();
    let refusals = 1;
    const bridge = stubBridge({
      apiGet: async (path) => {
        if (refusals-- > 0) throw new HttpError(403, "403");
        return { status: 200, url: path, body: "{}" };
      },
    });
    const client = createBrowserClient({ bridge, log: silentLogger(), minIntervalMs: 0, jitterMs: 0 }, { sleep: clock.sleep, now: clock.now });
    expect((await client.apiGet("/investments/api/x")).status).toBe(200);
    refusals = 3;
    await expect(client.apiGet("/investments/api/x")).rejects.toThrow(AuthError);
  });

  test("serialises concurrent calls (never two in flight)", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const bridge = stubBridge({
      apiGet: async (path) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await Promise.resolve();
        inFlight -= 1;
        return { status: 200, url: path, body: "{}" };
      },
    });
    const { client } = wire(bridge);
    await Promise.all([client.apiGet("/a"), client.apiGet("/b"), client.apiGet("/c")]);
    expect(maxInFlight).toBe(1);
  });

  test("retries a transient HttpError then succeeds", async () => {
    let n = 0;
    const bridge = stubBridge({
      apiGet: async (path) => {
        if (n++ === 0) throw new HttpError(0, "blip");
        return { status: 200, url: path, body: "ok" };
      },
    });
    const { client } = wire(bridge);
    const result = await client.apiGet("/x");
    expect(result.body).toBe("ok");
    expect(n).toBe(2);
  });

  test("AuthError is not retried", async () => {
    let n = 0;
    const bridge = stubBridge({
      apiGet: async () => {
        n++;
        throw new AuthError("dead");
      },
    });
    const { client } = wire(bridge);
    await expect(client.apiGet("/x")).rejects.toThrow(AuthError);
    expect(n).toBe(1);
  });

  test("a click is never retried, even on a transient error", async () => {
    let n = 0;
    const bridge = stubBridge({
      interact: async () => {
        n++;
        throw new HttpError(0, "blip");
      },
    });
    const { client } = wire(bridge);
    await expect(client.interact({ locate: "", done: "", label: "próximo" })).rejects.toThrow(HttpError);
    expect(n).toBe(1);
  });

  test("a call that never answers fails as transient, drops the browser each time, and frees the queue", async () => {
    let n = 0;
    let closes = 0;
    const bridge = stubBridge({
      apiGet: (path) => (n++ < 3 ? never() : Promise.resolve({ status: 200, url: path, body: "ok" })),
      close: async () => {
        closes += 1;
      },
    });
    const { client } = wire(bridge, () => 0, 20);
    const stuck = client.apiGet("/stuck");
    const next = client.apiGet("/next");
    await expect(within(stuck)).rejects.toThrow(/não respondeu/);
    expect((await within(next)).body).toBe("ok");
    expect(n).toBe(4);
    expect(closes).toBe(3);
  });

  test("a click that never answers fails once (never retried) and frees the queue", async () => {
    let n = 0;
    const bridge = stubBridge({
      interact: () => {
        n++;
        return never();
      },
    });
    const { client } = wire(bridge, () => 0, 20);
    await expect(within(client.interact({ locate: "", done: "", label: "próximo" }))).rejects.toThrow(HttpError);
    expect(n).toBe(1);
    expect((await within(client.apiGet("/after"))).status).toBe(200);
  });

  test("a challenge trips the breaker and persists a cooldown", async () => {
    const bridge = stubBridge({
      apiGet: async () => {
        throw new CaptchaError("challenge");
      },
    });
    const { client, cooldown, clock } = wire(bridge);
    await expect(client.apiGet("/x")).rejects.toThrow(CaptchaError);
    expect(client.state().tripped).toBe(true);
    expect(cooldown.get()).not.toBeNull();
    // Next call is refused without touching the bridge.
    let touched = false;
    const after = createBrowserClient(
      { bridge: stubBridge({ apiGet: async () => { touched = true; return { status: 200, url: "", body: "" }; } }), minIntervalMs: 0, jitterMs: 0, log: silentLogger(), cooldown },
      { now: clock.now },
    );
    await expect(after.apiGet("/y")).rejects.toThrow(CaptchaError);
    expect(touched).toBe(false);
  });
});
