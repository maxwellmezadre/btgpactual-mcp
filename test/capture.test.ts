import { describe, expect, test } from "bun:test";
import { APP_PATCH_SCRIPT, CAPTURE_SCRIPT, IDLE_BUTTON_SCRIPT, IDLE_OPEN_SCRIPT, READ_CAPTURE_SCRIPT } from "../src/browser/capture.js";

// Runs the real in-page capture hook against a stub window/XHR, so the regression
// that mattered (relative request urls never matched) stays fixed.

type Cap = { headers: Record<string, string>; account: string | null; seen: number };

function sandbox() {
  class FakeXhr {
    open(_method: string, _url: string) {}
    setRequestHeader(_k: string, _v: string) {}
    send() {}
  }
  const win: Record<string, unknown> = {
    fetch: async () => new Response("{}"),
  };
  const location = { href: "https://app.btgpactual.com/" };
  // Parenthesised: a bare `return /*marker*/\n(...)` would hit ASI and return undefined.
  const run = (script: string) =>
    new Function("window", "XMLHttpRequest", "location", "Headers", "URL", `return (\n${script.trim().replace(/;$/, "")}\n)`)(
      win,
      FakeXhr,
      location,
      Headers,
      URL,
    );
  run(CAPTURE_SCRIPT);
  return { win, FakeXhr, read: () => run(READ_CAPTURE_SCRIPT) as Cap };
}

describe("capture hook", () => {
  test("XHR with a RELATIVE investments url records headers and account", () => {
    const { FakeXhr, read } = sandbox();
    const xhr = new FakeXhr();
    xhr.open("GET", "investments/api/statement-position/allocation/001234567/type/MARKET/summary");
    xhr.setRequestHeader("authorization_code", "tok-abcdefgh");
    xhr.setRequestHeader("sessionid", "sid-abcdefgh");
    xhr.setRequestHeader("syncId", "sync-abcdefgh");
    xhr.send();
    const cap = read();
    expect(cap.seen).toBe(1);
    expect(cap.headers.authorization_code).toBe("tok-abcdefgh");
    expect(cap.headers.sessionid).toBe("sid-abcdefgh");
    expect(cap.headers.syncid).toBe("sync-abcdefgh");
    expect(cap.account).toBe("001234567");
  });

  test("fetch with an absolute investments url is captured", async () => {
    const { win, read } = sandbox();
    await (win.fetch as (u: string, i: RequestInit) => Promise<Response>)(
      "https://app.btgpactual.com/investments/api/statement-position/home",
      { headers: { authorization_code: "tok-abcdefgh", sessionid: "sid-abcdefgh" } },
    );
    expect(read().seen).toBe(1);
    expect(read().headers.sessionid).toBe("sid-abcdefgh");
  });

  test("banking and third-party calls are ignored", () => {
    const { FakeXhr, read } = sandbox();
    const xhr = new FakeXhr();
    xhr.open("GET", "banking/api/cards/v2/list");
    xhr.setRequestHeader("sessionid", "sid-abcdefgh");
    xhr.send();
    expect(read().seen).toBe(0);
  });
});

describe("app patch", () => {
  /** Runs the patch against its own JSON, so the test's global one is untouched. */
  function patched(expire: string | null = null) {
    const json = { parse: JSON.parse, stringify: JSON.stringify };
    const armed: number[] = [];
    const win: Record<string, unknown> = { setInterval: (_fn: () => void, ms: number) => armed.push(ms) };
    const run = (script: string) =>
      new Function("window", "JSON", "sessionStorage", `return (\n${script.trim().replace(/;$/, "")}\n)`)(win, json, { getItem: () => expire });
    run(APP_PATCH_SCRIPT);
    return { json, armed, win: win as { setInterval: (fn: () => void, ms: number) => void }, open: () => run(IDLE_OPEN_SCRIPT) };
  }

  test("the invoice list's text ids become the numbers the bank's page compares with", () => {
    const { json } = patched();
    expect(json.parse('{"items":[{"statementId":"1234567","month":"Janeiro 2027"}]}').items[0].statementId).toBe(1234567);
    expect(json.parse('{"items":[{"statementId":7},{"other":"1"},null]}').items).toEqual([{ statementId: 7 }, { other: "1" }, null]);
    expect(json.parse("null")).toBeNull();
  });

  test("the button only counts once nothing covers it", () => {
    const label = {};
    const button = {
      textContent: " Continuar conectado ",
      getBoundingClientRect: () => ({ left: 100, top: 50, width: 40, height: 20 }),
      contains: (el: unknown) => el === label,
    };
    let onTop: unknown = { loading: true };
    const document = { querySelectorAll: () => [button], elementFromPoint: () => onTop };
    const locate = () => new Function("document", `return (\n${IDLE_BUTTON_SCRIPT.trim().replace(/;$/, "")}\n)`)(document);
    expect(locate()).toBeNull();
    onTop = label;
    expect(locate()).toEqual({ x: 120, y: 60 });
  });

  test("keeps only the inactivity timer's callback, and every timer still runs", () => {
    const { win, armed, open } = patched('{"time":3600000,"timeFinish":3600000,"timeModal":6900000}');
    let opened = 0;
    win.setInterval(() => {}, 300_000);
    expect(open()).toBe(false);
    win.setInterval(() => (opened += 1), 3_300_000);
    expect(open()).toBe(true);
    expect(opened).toBe(1);
    expect(armed).toEqual([300_000, 3_300_000]);
  });
});
