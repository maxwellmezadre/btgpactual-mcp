import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HIDE_WEBDRIVER_SCRIPT, webkitLaunchOptions } from "../src/browser/launch.js";
import { loadConfig } from "../src/config.js";
import { createContext } from "../src/context.js";
import { LoginError } from "../src/core/errors.js";
import { attachNook, type NookCall, nookControl, runNookLogin, unwrapPageContent } from "../src/session/nook.js";
import type { SessionData } from "../src/session/snapshot.js";
import { createMemorySessionStore } from "../src/session/store.js";
import { parseBinaryCookies, readNookCookies, sendsTo } from "../src/session/webkit-cookies.js";
import { fakeClock, silentLogger } from "./helpers.js";

const BTG = "https://app.btgpactual.com";
const SAFARI = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15";
const root = mkdtempSync(join(tmpdir(), "btg-nook-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const loggedIn = {
  href: `${BTG}/home`,
  storage: { _a: "tok-abcdefgh", sessionid: "sid-abcdefgh" },
  local: { refresh: "r-abcdefgh" },
  userAgent: SAFARI,
};

/** The control server answers each `evaluate` with the next dump; page text comes wrapped. */
function fakeNook(dumps: object[]) {
  const calls: { tool: string; args: Record<string, unknown> }[] = [];
  let next = 0;
  const call: NookCall = async (tool, args) => {
    calls.push({ tool, args });
    if (tool !== "evaluate") return "ok";
    const dump = dumps[Math.min(next++, dumps.length - 1)];
    if (dump instanceof Error) throw dump;
    return JSON.stringify(dump);
  };
  return { calls, call };
}

function wire(env: Record<string, string> = {}) {
  const session = createMemorySessionStore(null);
  const clock = fakeClock();
  const ctx = createContext(loadConfig({ BTG_CONFIG_DIR: join(root, "cfg"), ...env }, false), {
    now: clock.now,
    session,
    log: silentLogger(),
  });
  return { ctx, session, clock };
}

// Never the real bridge in unit tests: it would launch a browser.
const verify = async (_ctx: unknown, candidate: SessionData) => ({ ...candidate, account: "000111" });

describe("Nook control server client", () => {
  test("unwraps page content and passes other text through", () => {
    expect(unwrapPageContent('<page_content_0d83287d>\n{"a":1}\n</page_content_0d83287d>')).toBe('{"a":1}');
    expect(unwrapPageContent("Navigated to https://x")).toBe("Navigated to https://x");
  });

  test("posts a tools/call with the bearer token and maps failures to LoginError", async () => {
    const home = join(root, "token-home");
    const dir = join(home, "Library/Application Support/com.gstudios.nook");
    const seen: { auth?: string; body?: { method: string; params: { name: string } } }[] = [];
    const reply = (status: number, body: object) =>
      (async (_url: string, init: RequestInit) => {
        seen.push({ auth: (init.headers as Record<string, string>).authorization, body: JSON.parse(String(init.body)) });
        return new Response(JSON.stringify(body), { status });
      }) as unknown as typeof fetch;

    await expect(nookControl({ home, fetch: reply(200, {}) })("evaluate", {})).rejects.toThrow(/nunca foi ligado/);

    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "dev-mcp-token"), "secret\n");
    const ok = { result: { isError: false, content: [{ type: "text", text: "<page_content_ab>\n\"hi\"\n</page_content_ab>" }] } };
    expect(await nookControl({ home, fetch: reply(200, ok) })("evaluate", { code: "return 'hi'" })).toBe('"hi"');
    expect(seen.at(-1)).toMatchObject({ auth: "Bearer secret", body: { method: "tools/call", params: { name: "evaluate" } } });

    await expect(nookControl({ home, fetch: reply(401, {}) })("evaluate", {})).rejects.toBeInstanceOf(LoginError);
    const failed = { result: { isError: true, content: [{ type: "text", text: "evaluate failed" }] } };
    await expect(nookControl({ home, fetch: reply(200, failed) })("evaluate", {})).rejects.toThrow(/evaluate failed/);
    const down = (async () => {
      throw new Error("Unable to connect");
    }) as unknown as typeof fetch;
    await expect(nookControl({ home, fetch: down })("evaluate", {})).rejects.toThrow(/Developer Mode/);
  });
});

describe("Nook login", () => {
  test("snapshots the Agent tab's storage, Safari UA and the app cookies", async () => {
    const { ctx, session } = wire();
    const nook = fakeNook([loggedIn]);
    const cookie = { name: "sid", value: "ck", domain: ".btgpactual.com", path: "/", expires: -1, httpOnly: true, secure: true };
    const result = await attachNook(ctx, nook.call, { verify, readCookies: () => [cookie] });
    expect(result).toMatchObject({ markers: ["_a", "sessionid"], account: "000111", cookies: 1, userAgent: SAFARI });
    expect(session.load()).toMatchObject({ origin: BTG, storage: loggedIn.storage, local: loggedIn.local, userAgent: SAFARI, cookies: [cookie] });
  });

  test("keeps waiting on the login screen, the account choice, another site or a missing session", async () => {
    const { ctx, session } = wire();
    for (const [dump, why] of [
      [{ ...loggedIn, href: `${BTG}/login` }, /tela de login/],
      [{ ...loggedIn, href: `${BTG}/selecao-de-conta` }, /seleção de conta/],
      [{ ...loggedIn, href: "https://example.com/" }, /saiu do BTG/],
      [{ ...loggedIn, storage: { theme: "dark" } }, /marcadores/],
    ] as const) {
      await expect(attachNook(ctx, fakeNook([dump]).call, { verify, readCookies: () => [] })).rejects.toThrow(why);
    }
    expect(session.load()).toBeNull();
  });

  test("opens BTG in the Agent space, polls until the person is in, and times out otherwise", async () => {
    const { ctx, clock } = wire({ BTG_LOGIN_BROWSER: "nook" });
    const nook = fakeNook([new LoginError("Nook: evaluate failed"), { ...loggedIn, href: `${BTG}/login` }, loggedIn]);
    const messages: string[] = [];
    const result = await runNookLogin(
      ctx,
      { report: (m) => messages.push(m) },
      { call: nook.call, sleep: clock.sleep, focus: () => undefined, verify, readCookies: () => [] },
    );
    expect(result.browser).toBe("nook");
    expect(nook.calls[0]).toEqual({ tool: "navigateToURL", args: { url: `${BTG}/` } });
    expect(nook.calls.filter((c) => c.tool === "evaluate")).toHaveLength(3);
    expect(messages[0]).toContain("espaço Agent do Nook");

    const stuck = fakeNook([{ ...loggedIn, href: `${BTG}/login` }]);
    await expect(
      runNookLogin(ctx, { timeoutMs: 60_000 }, { call: stuck.call, sleep: clock.sleep, focus: () => undefined, verify }),
    ).rejects.toThrow(/não concluído em 60s/);
  });

  test("config: Nook login reads in WebKit from its own profile", () => {
    const config = loadConfig({ BTG_CONFIG_DIR: "/tmp/btg-cfg", BTG_LOGIN_BROWSER: "nook", BTG_BROWSER_ENGINE: "webkit" }, false);
    expect(config).toMatchObject({ loginBrowser: "nook", browserEngine: "webkit", browserProfileDir: "/tmp/btg-cfg/browser-profile-webkit" });
    expect(loadConfig({ BTG_CONFIG_DIR: "/tmp/btg-cfg" }, false)).toMatchObject({ loginBrowser: "chrome", browserEngine: "chromium" });
    // With Nook installed the CLI needs no env: Nook login, WebKit reads.
    expect(loadConfig({ BTG_CONFIG_DIR: "/tmp/btg-cfg" }, true)).toMatchObject({ loginBrowser: "nook", browserEngine: "webkit" });
    expect(loadConfig({ BTG_CONFIG_DIR: "/tmp/btg-cfg", BTG_LOGIN_BROWSER: "chrome" }, true)).toMatchObject({ loginBrowser: "chrome", browserEngine: "chromium" });
    expect(() => loadConfig({ BTG_LOGIN_BROWSER: "safari" }, false)).toThrow(/BTG_LOGIN_BROWSER/);
  });

  test("WebKit launch drops the Chrome-only options and hides navigator.webdriver", () => {
    const options = webkitLaunchOptions({ channel: "chrome", engine: "webkit", profileDir: "/p", headless: true, userAgent: SAFARI, locale: "pt-BR", timezoneId: "America/Sao_Paulo" });
    expect(options).toEqual({ headless: true, userAgent: SAFARI, locale: "pt-BR", timezoneId: "America/Sao_Paulo", viewport: { width: 1440, height: 900 } });
    expect(HIDE_WEBDRIVER_SCRIPT).toContain('"webdriver"');
  });
});

const MAC_EPOCH = 978_307_200;
type Raw = { domain: string; name: string; value: string; expires: number; flags?: number };

/** Apple's binarycookies layout: one page of little-endian records with NUL-terminated strings. */
function binaryCookies(cookies: Raw[]): Buffer {
  const records = cookies.map((c) => {
    const strings = [c.domain, c.name, "/", c.value].map((s) => Buffer.from(`${s}\0`, "utf8"));
    const header = Buffer.alloc(56);
    let at = 56;
    strings.forEach((s, i) => {
      header.writeUInt32LE(at, 16 + i * 4);
      at += s.length;
    });
    header.writeUInt32LE(at, 0);
    header.writeUInt32LE(c.flags ?? 0, 8);
    header.writeDoubleLE(c.expires - MAC_EPOCH, 40);
    return Buffer.concat([header, ...strings]);
  });
  const head = Buffer.alloc(8 + records.length * 4 + 4);
  head.writeUInt32BE(0x100, 0);
  head.writeUInt32LE(records.length, 4);
  let at = head.length;
  records.forEach((record, i) => {
    head.writeUInt32LE(at, 8 + i * 4);
    at += record.length;
  });
  const page = Buffer.concat([head, ...records]);
  const file = Buffer.alloc(12);
  file.write("cook", 0, "latin1");
  file.writeUInt32BE(1, 4);
  file.writeUInt32BE(page.length, 8);
  return Buffer.concat([file, page, Buffer.alloc(8)]);
}

describe("Nook cookie file", () => {
  const NOW = 1_800_000_000;

  test("parses binarycookies and keeps only live cookies the app host is sent", () => {
    const home = join(root, "cookies");
    const dir = join(home, "Library/WebKit/com.gstudios.nook/WebsiteDataStore/p/Cookies");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "Cookies.binarycookies"),
      binaryCookies([
        { domain: ".btgpactual.com", name: "bm_sz", value: "a", expires: NOW + 60, flags: 0x5 },
        { domain: "app.btgpactual.com", name: "host", value: "b", expires: NOW + 60 },
        { domain: "www.btgpactual.com", name: "other-host", value: "c", expires: NOW + 60 },
        { domain: ".btgpactual.com", name: "old", value: "d", expires: NOW - 1 },
      ]),
    );
    const cookies = readNookCookies("app.btgpactual.com", { home, nowSeconds: NOW });
    expect(cookies.map((c) => c.name).sort()).toEqual(["bm_sz", "host"]);
    expect(cookies.find((c) => c.name === "bm_sz")).toMatchObject({ secure: true, httpOnly: true, expires: NOW + 60 });
    expect(sendsTo(".btgpactual.com", "btgpactual.com")).toBe(true);
    expect(sendsTo(".pactual.com", "app.btgpactual.com")).toBe(false);
    expect(() => parseBinaryCookies(Buffer.from("nope"))).toThrow(LoginError);
  });

  // plutil (session plist) exists only on macOS; CI also runs on Linux.
  test.skipIf(process.platform !== "darwin")("adds Nook's session cookies from its plist", () => {
    const home = join(root, "session");
    const dir = join(home, "Library/Application Support/com.gstudios.nook/SessionCookies");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "P.plist");
    writeFileSync(file, JSON.stringify([{ Name: "JSESSIONID", Value: "s", Domain: "app.btgpactual.com", Path: "/", Secure: "TRUE", SameSite: "lax" }]));
    execFileSync("plutil", ["-convert", "binary1", file]);
    expect(readNookCookies("app.btgpactual.com", { home, nowSeconds: NOW })).toEqual([
      { name: "JSESSIONID", value: "s", domain: "app.btgpactual.com", path: "/", expires: -1, secure: true, httpOnly: false, sameSite: "Lax" },
    ]);
  });
});
