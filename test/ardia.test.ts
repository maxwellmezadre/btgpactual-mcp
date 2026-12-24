import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.js";
import { createContext } from "../src/context.js";
import { openArdiaTab, type RunArdia } from "../src/session/ardia.js";
import { type AttachResult, runAttachLogin } from "../src/session/attach.js";
import { runLogin } from "../src/session/login.js";
import { SESSION_MARKER_KEYS } from "../src/session/snapshot.js";
import { createMemorySessionStore } from "../src/session/store.js";
import { fakeClock, silentLogger } from "./helpers.js";

const APP = "https://app.btgpactual.com";
const OK: AttachResult = { markers: ["_a"], account: "123456", cookies: 1, userAgent: "UA", savedAt: "2026-01-01T00:00:00.000Z" };

/** A stand-in for the `ardia` command: one tab whose URL the test walks forward. */
function fakeArdia(urls: string[], failOpens = 0) {
  const calls: string[][] = [];
  const run: RunArdia = async (args, stdin) => {
    calls.push(args);
    if (args[0] === "tabs" && args[1] === "open") {
      if (failOpens-- > 0) throw new Error("Ardia can't be reached");
      return { tabs: [{ id: "tab-1" }] };
    }
    if (args[0] === "call") return { url: urls.length > 1 ? urls.shift() : urls[0] };
    if (args.includes("Network.getCookies")) {
      expect(JSON.parse(stdin ?? "")).toEqual({ urls: [APP] });
      return { data: { result: { cookies: [{ name: "c", value: "v", domain: ".btgpactual.com", path: "/", expires: -1, httpOnly: true, secure: true }] } } };
    }
    if (args.includes("Runtime.evaluate")) {
      const ua = JSON.parse(stdin ?? "").expression === "navigator.userAgent";
      const value = ua ? "UA" : { storage: { [SESSION_MARKER_KEYS[0] as string]: "x" }, local: {} };
      return { data: { result: { result: { value } } } };
    }
    return {};
  };
  const clock = fakeClock();
  const deps = { run, activate: async () => {}, sleep: clock.sleep, now: clock.now };
  return { calls, clock, deps, count: (name: string) => calls.filter((args) => args.includes(name)).length };
}

function context(clock = fakeClock(), env: Record<string, string> = {}) {
  return createContext(loadConfig({ BTG_CONFIG_DIR: "/tmp/btg-ardia-test", BTG_LOGIN_BROWSER: "ardia", ...env }), {
    now: clock.now,
    session: createMemorySessionStore(null),
    log: silentLogger(),
  });
}

describe("login in a tab of Ardia", () => {
  test("DevTools only touches the tab after the login and the account choice, and lets go", async () => {
    const ardia = fakeArdia([`${APP}/login`, `${APP}/selecao-de-conta`, `${APP}/`]);
    const ctx = context(ardia.clock);
    const tab = await openArdiaTab("ardia", `${APP}/`, ardia.deps);
    const attach = () => runAttachLogin(ctx, {}, { ...tab.deps, verify: async (_ctx, candidate) => ({ ...candidate, account: "123456" }) });

    await expect(attach()).rejects.toThrow(/tela de login/);
    await expect(attach()).rejects.toThrow(/seleção de conta/);
    expect(ardia.count("cdp")).toBe(0);

    expect(await attach()).toMatchObject({ account: "123456", cookies: 1, userAgent: "UA" });
    await tab.close();
    expect(ardia.calls.slice(-2)).toEqual([
      ["browse", "--session", "btgpactual-login", "close"],
      ["tabs", "close", "tab-1"],
    ]);
  });

  test("waits for an Ardia that is still starting, then gives up", async () => {
    const slow = fakeArdia([APP], 3);
    await openArdiaTab("ardia", APP, slow.deps);
    expect(slow.count("open")).toBe(4);
    await expect(openArdiaTab("ardia", APP, fakeArdia([APP], 10_000).deps)).rejects.toThrow(/can't be reached/);
  });

  test("runLogin closes the tab on success and on timeout", async () => {
    const clock = fakeClock();
    let closed = 0;
    const openArdia = async () => ({ ...(await openArdiaTab("ardia", APP, fakeArdia([`${APP}/login`]).deps)), close: async () => void (closed += 1) });
    const deps = { findArdia: () => "ardia", openArdia, sleep: clock.sleep };
    expect((await runLogin(context(clock), {}, { ...deps, attach: async () => OK })).browser).toBe("ardia");
    await expect(runLogin(context(clock), { timeoutMs: 10_000 }, deps)).rejects.toThrow(/tela de login/);
    expect(closed).toBe(2);
  });

  test("without the ardia command it falls back to the Chrome window", async () => {
    const deps = { findArdia: () => null, probe: async () => true, attach: async () => OK };
    expect((await runLogin(context(), {}, deps)).browser).toBe("reused");
  });

  test("a Linux without a screen refuses to open a window, but reuses a Chrome that answers", async () => {
    const real = { platform: process.platform, display: process.env.DISPLAY, wayland: process.env.WAYLAND_DISPLAY };
    const login = (open: boolean) => runLogin(context(), {}, { findArdia: () => null, probe: async () => open, attach: async () => OK });
    try {
      Object.defineProperty(process, "platform", { value: "linux" });
      delete process.env.DISPLAY;
      delete process.env.WAYLAND_DISPLAY;
      await expect(login(false)).rejects.toThrow(/não tem tela/);
      expect((await login(true)).browser).toBe("reused");
    } finally {
      Object.defineProperty(process, "platform", { value: real.platform });
      if (real.display !== undefined) process.env.DISPLAY = real.display;
      if (real.wayland !== undefined) process.env.WAYLAND_DISPLAY = real.wayland;
    }
  });
});

describe("login browser", () => {
  const home = mkdtempSync(join(tmpdir(), "btg-home-"));
  afterAll(() => rmSync(home, { recursive: true, force: true }));
  const browserFor = (env: Record<string, string>) => loadConfig(env).loginBrowser;

  test("Chrome unless told otherwise", () => {
    expect(browserFor({})).toBe("chrome");
    expect(browserFor({ HOME: home })).toBe("chrome");
    expect(() => browserFor({ BTG_LOGIN_BROWSER: "safari" })).toThrow(/ardia\|chrome/);
  });

  test.skipIf(process.platform !== "darwin")("Ardia when it is the macOS default browser; the variable wins", () => {
    const dir = join(home, "Library/Preferences/com.apple.LaunchServices");
    mkdirSync(dir, { recursive: true });
    // plutil reads JSON as happily as a plist.
    writeFileSync(
      join(dir, "com.apple.launchservices.secure.plist"),
      JSON.stringify({ LSHandlers: [{ LSHandlerURLScheme: "https", LSHandlerRoleAll: "com.ardia.browser" }] }),
    );
    expect(browserFor({ HOME: home })).toBe("ardia");
    expect(browserFor({ HOME: home, BTG_LOGIN_BROWSER: "chrome" })).toBe("chrome");
  });
});
