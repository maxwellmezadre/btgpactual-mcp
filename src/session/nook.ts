import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DUMP_STORAGE_SCRIPT } from "../browser/capture.js";
import { ACCOUNT_SELECTION, isLoginUrl } from "../btg/routes.js";
import type { Ctx } from "../context.js";
import { LoginError } from "../core/errors.js";
import { type AttachResult, type VerifySnapshot, verifyWithBridge } from "./attach.js";
import { DEFAULT_LOGIN_TIMEOUT_MS } from "./login.js";
import { type CookieRecord, SESSION_MARKER_KEYS, type SessionData } from "./snapshot.js";
import { readNookCookies } from "./webkit-cookies.js";

// Nook login. Nook (WebKit) has no DevTools port, but its browser control
// server (Settings → Developer: Developer Mode + Browser Control Server)
// drives the tabs of its Agent space over JSON-RPC on 127.0.0.1, with a bearer
// token kept in a 0600 file. The Agent space borrows the logins (website data
// store) of the space the person has open. BTG keeps its live token in
// sessionStorage, which belongs to ONE tab, so the person logs in inside the
// Agent space's tab and we read that tab with `evaluate`. HttpOnly cookies
// come from Nook's cookie file on disk. The snapshot must then be read by
// WebKit (BTG_BROWSER_ENGINE=webkit), the engine that minted it.

export const NOOK_CONTROL_URL = "http://127.0.0.1:47823/mcp";
export const nookTokenPath = (home = homedir()): string =>
  join(home, "Library/Application Support/com.gstudios.nook/dev-mcp-token");

export const NOOK_SETUP_HINT =
  "No Nook, ligue Ajustes → Developer → Developer Mode e Browser Control Server, e deixe o Nook aberto.";

const POLL_MS = 2_000;
const REPORT_EVERY_MS = 30_000;

/** Calls one tool of Nook's control server and returns its text. */
export type NookCall = (tool: string, args: Record<string, unknown>) => Promise<string>;

/** Text a page wrote comes back wrapped in <page_content_NONCE> tags. */
export function unwrapPageContent(text: string): string {
  const match = /^<page_content_([0-9a-f]+)>\n([\s\S]*)\n<\/page_content_\1>$/.exec(text.trim());
  return match ? (match[2] as string) : text;
}

type RpcBody = {
  result?: { isError?: boolean; content?: { type: string; text?: string }[] };
  error?: { message: string };
};

/** Every failure is a LoginError: the login loop keeps waiting through a page that is still loading. */
export function nookControl(opts: { home?: string; url?: string; fetch?: typeof fetch } = {}): NookCall {
  let id = 0;
  return async (tool, args) => {
    const tokenFile = nookTokenPath(opts.home);
    if (!existsSync(tokenFile)) {
      throw new LoginError(`O servidor de controle do Nook nunca foi ligado. ${NOOK_SETUP_HINT}`);
    }
    let response: Response;
    try {
      response = await (opts.fetch ?? fetch)(opts.url ?? NOOK_CONTROL_URL, {
        method: "POST",
        headers: {
          authorization: `Bearer ${readFileSync(tokenFile, "utf8").trim()}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name: tool, arguments: args } }),
        signal: AbortSignal.timeout(40_000),
      });
    } catch (error) {
      throw new LoginError(`Não consegui falar com o Nook (${(error as Error).message}). ${NOOK_SETUP_HINT}`);
    }
    if (response.status === 401) throw new LoginError(`O Nook recusou o token do servidor de controle. ${NOOK_SETUP_HINT}`);
    if (!response.ok) throw new LoginError(`O servidor de controle do Nook respondeu HTTP ${response.status}.`);
    const body = (await response.json()) as RpcBody;
    if (body.error) throw new LoginError(`Nook: ${body.error.message}`);
    const text = unwrapPageContent(body.result?.content?.find((item) => item.type === "text")?.text ?? "");
    if (body.result?.isError) throw new LoginError(`Nook: ${text}`);
    return text;
  };
}

type Dump = { storage: Record<string, string>; local: Record<string, string>; href: string; userAgent: string };

/** An async function body for `evaluate`: the same dump as the Chrome login, plus where the tab is. */
const DUMP_CODE = `const dump = ${DUMP_STORAGE_SCRIPT}
return { ...dump, href: location.href, userAgent: navigator.userAgent };`;

/** The cookies the app sends, from Nook's files; a missing file only means none. */
function appCookies(host: string, nowSeconds: number): CookieRecord[] {
  try {
    return readNookCookies(host, { nowSeconds });
  } catch {
    return [];
  }
}

export type NookAttachDeps = {
  verify?: VerifySnapshot;
  readCookies?: (host: string, nowSeconds: number) => CookieRecord[];
};

/** One look at the Agent tab: a LoginError means "not logged in yet", keep waiting. */
export async function attachNook(ctx: Ctx, call: NookCall, deps: NookAttachDeps = {}): Promise<AttachResult> {
  const origin = new URL(ctx.config.baseUrl).origin;
  let dump: Dump;
  try {
    dump = JSON.parse(await call("evaluate", { code: DUMP_CODE })) as Dump;
  } catch (error) {
    if (error instanceof LoginError) throw error;
    throw new LoginError(`A aba do BTG no Nook ainda não pôde ser lida (${(error as Error).message}).`);
  }
  if (!dump.href.startsWith(origin)) {
    throw new LoginError(`A aba do espaço Agent do Nook saiu do BTG (${new URL(dump.href).host}). Volte para ${origin}.`);
  }
  if (isLoginUrl(dump.href, origin)) {
    throw new LoginError("A aba do BTG ainda está na tela de login. Termine o login (senha e verificação).");
  }
  if (ACCOUNT_SELECTION.test(dump.href)) {
    throw new LoginError("A aba do BTG está na seleção de conta. Escolha a conta e espere a tela inicial.");
  }
  const markers = SESSION_MARKER_KEYS.filter((key) => dump.storage[key]);
  if (markers.length === 0) {
    throw new LoginError("A aba do BTG não tem os marcadores de sessão. Confirme que o login terminou e que a tela inicial carregou.");
  }

  const cookies = (deps.readCookies ?? appCookies)(new URL(origin).hostname, ctx.now() / 1000);
  const candidate: SessionData = {
    version: 1,
    origin,
    storage: dump.storage,
    local: dump.local,
    ...(cookies.length ? { cookies } : {}),
    userAgent: dump.userAgent,
    savedAt: ctx.now(),
  };
  const data = await (deps.verify ?? verifyWithBridge)(ctx, candidate);
  ctx.session.save(data);
  ctx.log.info(`sessão copiada do Nook (${markers.length} marcadores, ${cookies.length} cookies)`);
  return {
    markers,
    account: data.account ?? null,
    cookies: cookies.length,
    userAgent: dump.userAgent,
    savedAt: new Date(data.savedAt).toISOString(),
  };
}

export type NookLoginDeps = NookAttachDeps & {
  call?: NookCall;
  sleep?: (ms: number) => Promise<void>;
  /** Brings Nook to the front so the person sees where to log in. */
  focus?: () => void;
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const focusNook = (): void => {
  if (process.platform === "darwin") Bun.spawn(["open", "-a", "Nook"], { stdout: "ignore", stderr: "ignore" });
};

export async function runNookLogin(
  ctx: Ctx,
  opts: { timeoutMs?: number; report?: (message: string) => void } = {},
  deps: NookLoginDeps = {},
): Promise<AttachResult & { browser: "nook" }> {
  const report = opts.report ?? ((message: string) => ctx.log.info(message));
  const call = deps.call ?? nookControl();
  const wait = deps.sleep ?? sleep;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS;

  // Outside the loop: a control server that is off fails right away, not after the timeout.
  await call("navigateToURL", { url: `${ctx.config.baseUrl}/` });
  (deps.focus ?? focusNook)();
  report(
    "Abri o BTG no espaço Agent do Nook (o último da barra lateral; com um espaço só, Ctrl+2). Abra esse espaço, faça login " +
      "(senha, \"não sou robô\", verificação em duas etapas), escolha a conta e espere a tela inicial. " +
      "Eu detecto sozinho e salvo a sessão.",
  );
  const deadline = ctx.now() + timeoutMs;
  let lastReport = ctx.now();
  let lastState = "";
  for (;;) {
    try {
      return { ...(await attachNook(ctx, call, deps)), browser: "nook" };
    } catch (error) {
      if (!(error instanceof LoginError)) throw error;
      lastState = error.message;
    }
    if (ctx.now() >= deadline) {
      throw new LoginError(
        `Login não concluído em ${Math.round(timeoutMs / 1000)}s. Último estado: ${lastState} Rode \`btgpactual login\` de novo.`,
      );
    }
    if (ctx.now() - lastReport >= REPORT_EVERY_MS) {
      lastReport = ctx.now();
      report(`Ainda esperando: ${lastState}`);
    }
    await wait(POLL_MS);
  }
}
