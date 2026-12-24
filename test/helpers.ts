import {
  API_FETCH_MARKER,
  CAPTURE_MARKER,
  EXTRACT_MARKER,
  IDLE_BUTTON_SCRIPT,
  IDLE_OPEN_SCRIPT,
  READ_CAPTURE_MARKER,
  READY_MARKER,
  RESTORE_MARKER,
} from "../src/browser/capture.js";
import type {
  ApiResult,
  BrowserContextLike,
  CaptureState,
  LaunchBrowser,
  PageLike,
  RenderResult,
} from "../src/browser/types.js";
import type { Logger } from "../src/core/logger.js";
import type { SessionData } from "../src/session/snapshot.js";

/** Logger that swallows everything; pass `lines` to assert on messages. */
export function silentLogger(lines?: string[]): Logger {
  const push = (level: string) => (message: string) => lines?.push(`[${level}] ${message}`);
  return { debug: push("debug"), info: push("info"), warn: push("warn"), error: push("error") };
}

/** Deterministic clock: `sleep` advances time, so timeouts need no real delay. */
export function fakeClock(start = 1_700_000_000_000) {
  let t = start;
  return {
    now: () => t,
    sleep: (ms: number) => {
      t += ms;
      return Promise.resolve();
    },
    advance: (ms: number) => {
      t += ms;
    },
  };
}

export function memoryCooldown() {
  let until: number | null = null;
  return { get: () => until, set: (u: number) => (until = u) };
}

export const sampleSession = (over: Partial<SessionData> = {}): SessionData => ({
  version: 1,
  origin: "https://app.btgpactual.com",
  storage: { _a: "tok-abcdefgh", sessionid: "sid-abcdefgh" },
  userAgent: "Mozilla/5.0 Test",
  savedAt: 1_700_000_000_000,
  account: "123456",
  ...over,
});

export type FakeScenario = {
  /** Map a requested url to the url the page "lands" on (simulate login redirect). */
  landingFor?: (url: string) => string;
  /** Where the page is now, when the app moves on its own after loading. */
  redirect?: () => string | undefined;
  /** HTTP status of the page itself. */
  pageStatus?: number;
  /** What the capture hook reports; a function sees the poll number (to script races). */
  capture?: CaptureState | ((poll: number) => CaptureState);
  /** Investments GET response. */
  api?: (url: string, call: number) => ApiResult;
  /** Banking render readiness. */
  ready?: (call: number) => boolean;
  /** Extracted banking HTML. */
  extract?: (url: string) => RenderResult;
  /** Web storage dump mirrored back on warm-up. */
  dump?: { storage: Record<string, string>; local: Record<string, string> };
  /** Answers for interact(): where the control is, and whether the screen changed yet. */
  locate?: () => { x: number; y: number } | null;
  done?: (poll: number) => boolean;
  /** The app's inactivity dialog: did its timer arm, and what does the keep-alive answer? */
  idle?: { armed?: boolean; status?: number };
};

export type FakeBrowser = {
  launch: LaunchBrowser;
  initScripts: string[];
  gotos: string[];
  closed: number;
  apiCalls: number;
  renderPolls: number;
  addedCookies: number;
  clicks: Array<[number, number]>;
  annotated: number;
  launches: number;
  typed: string[];
  /** Every investments GET script, to assert which session headers were replayed. */
  apiScripts: string[];
  /** Kills the browser from outside (crash, OOM, someone ran `kill`). */
  crash: () => void;
};

/** A browser the tests can fully script, matching evaluate() by its marker. */
export function makeFakeBrowser(scenario: FakeScenario = {}): FakeBrowser {
  let closeListeners: Array<() => void> = [];
  const fake: FakeBrowser = {
    launch: async () => {
      fake.launches += 1;
      closeListeners = [];
      return context;
    },
    initScripts: [],
    gotos: [],
    closed: 0,
    apiCalls: 0,
    renderPolls: 0,
    addedCookies: 0,
    clicks: [],
    annotated: 0,
    launches: 0,
    typed: [],
    apiScripts: [],
    crash: () => {
      for (const listener of closeListeners) listener();
    },
  };
  let donePolls = 0;
  let idlePolls = 0;
  const defaultCapture: CaptureState = {
    headers: { authorization_code: "tok-abcdefgh", sessionid: "sid-abcdefgh" },
    account: "123456",
    seen: 1,
  };
  let capturePolls = 0;
  const readCapture = (): CaptureState => {
    const source = scenario.capture ?? defaultCapture;
    return typeof source === "function" ? source(capturePolls++) : source;
  };
  let landed = "https://app.btgpactual.com/";

  const page: PageLike = {
    goto: (url) => {
      landed = scenario.landingFor ? scenario.landingFor(url) : url;
      fake.gotos.push(landed);
      return Promise.resolve({ status: () => scenario.pageStatus ?? 200 });
    },
    url: () => scenario.redirect?.() ?? landed,
    waitForResponse: async (match) => {
      const response = { url: () => "https://app.btgpactual.com/banking/api/auth/v1/keep-alive", status: () => scenario.idle?.status ?? 200 };
      if (!match(response)) throw new Error("Timeout");
      return response;
    },
    keyboard: {
      type: async (text: string) => {
        fake.typed.push(text);
      },
    },
    mouse: {
      move: async () => {},
      click: async (x: number, y: number) => {
        fake.clicks.push([x, y]);
      },
    },
    evaluate: (script: string) => {
      if (script.startsWith(READ_CAPTURE_MARKER)) return Promise.resolve(readCapture());
      if (script.startsWith(API_FETCH_MARKER)) {
        fake.apiScripts.push(script);
        const call = fake.apiCalls++;
        const result = scenario.api
          ? scenario.api(landed, call)
          : { status: 200, url: landed, body: '{"ok":true}' };
        return Promise.resolve(result);
      }
      if (script.startsWith(READY_MARKER)) {
        const ready = scenario.ready ? scenario.ready(fake.renderPolls++) : true;
        return Promise.resolve({ ready });
      }
      if (script.startsWith(EXTRACT_MARKER)) {
        return Promise.resolve(
          scenario.extract?.(landed) ?? { url: landed, title: "BTG", html: "<html></html>" },
        );
      }
      if (script === "navigator.userAgent") return Promise.resolve("Mozilla/5.0 Test");
      if (script === IDLE_OPEN_SCRIPT) return Promise.resolve(scenario.idle?.armed ?? true);
      if (script === IDLE_BUTTON_SCRIPT) return Promise.resolve(idlePolls++ < 2 ? null : { x: 30, y: 40 });
      if (script === "/*locate*/") return Promise.resolve(scenario.locate ? scenario.locate() : { x: 10, y: 20 });
      if (script === "/*done*/") return Promise.resolve(scenario.done ? scenario.done(donePolls++) : true);
      if (script === "/*annotate*/") {
        fake.annotated += 1;
        return Promise.resolve(undefined);
      }
      if (script.startsWith("/*btg dump*/")) {
        return Promise.resolve(scenario.dump ?? { storage: {}, local: {} });
      }
      return Promise.resolve(undefined);
    },
  };

  const context: BrowserContextLike = {
    newPage: () => Promise.resolve(page),
    addInitScript: (script: string) => {
      fake.initScripts.push(script);
      return Promise.resolve();
    },
    addCookies: (cookies) => {
      fake.addedCookies += cookies.length;
      return Promise.resolve();
    },
    on: (_event: "close", listener: () => void) => {
      closeListeners.push(listener);
    },
    close: () => {
      fake.closed += 1;
      for (const listener of closeListeners) listener();
      return Promise.resolve();
    },
  };

  return fake;
}

export { RESTORE_MARKER, CAPTURE_MARKER };
