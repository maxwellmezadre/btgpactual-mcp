import { runSync } from "../cache/sync.js";
import type { Ctx } from "../context.js";
import { AuthError, CaptchaError } from "../core/errors.js";
import { type SessionData, expiresAt } from "./snapshot.js";
import { type WatchState, readState, requestedAt, writeState } from "./watch-state.js";

// `btgpactual watch`: stretches one login and keeps the cache fresh. The bank
// ends a session one hour after the login unless the human presses "Continuar
// conectado", so every round presses it (Bridge.keepAlive). A press is worth
// about 20 minutes, so rounds must come well before that. It only delays the end:
// about two hours after the login the bank refuses anyway, and then only a new
// login helps. The quick part of the sync goes first because it leaves open the
// page the renewal needs: one browser per round, not two. The slow part comes
// after the renewal, so nothing that fails there can cost the session. The
// browser only exists during a round.

const POLL_MS = 10_000;
/** After a missed renewal there are about ten minutes left: room for a few tries. */
const RETRY_MS = 2 * 60_000;
/** A slow page looks like a refused session, so one refusal is not a verdict. */
const REFUSALS_TO_GIVE_UP = 3;
const LOGIN_MESSAGE = "A sessão do BTG caiu. Rode `btgpactual login`; o watch continua sozinho depois.";

export type WatchOptions = { everyMs: number; fullEveryMs: number };
export type WatchDeps = {
  sync?: typeof runSync;
  sleep?: (ms: number) => Promise<void>;
  report?: (message: string) => void;
  notify?: (message: string) => void;
  /** Tests stop the loop here; the real one runs until the process is killed. */
  stopped?: () => boolean;
};

const notifyMac = (message: string): void => {
  if (process.platform !== "darwin") return;
  Bun.spawn(["osascript", "-e", `display notification ${JSON.stringify(message)} with title "BTG Pactual"`], { stdout: "ignore", stderr: "ignore" });
};

export async function runWatch(ctx: Ctx, opts: WatchOptions, deps: WatchDeps = {}): Promise<void> {
  const sync = deps.sync ?? runSync;
  const sleep = deps.sleep ?? Bun.sleep;
  const stopped = deps.stopped ?? (() => false);
  const report =
    deps.report ?? ((message: string) => console.error(`${new Date(ctx.now()).toLocaleString("pt-BR")} ${message}`));

  const saved = (): SessionData | null => {
    try {
      return ctx.session.load();
    } catch {
      return null; // Unreadable file: only a new login fixes it.
    }
  };
  /** The app's session id. The app may change the token (`_a`) by itself; only a new login changes this. */
  const loginId = () => saved()?.storage._s;
  const expired = () => {
    const session = saved();
    return !session || ctx.now() >= expiresAt(session);
  };

  /**
   * Short naps against the wall clock: one long timer would stop with the Mac asleep. A new login
   * ends the wait, and so does a full read asked for, unless only a login can help.
   */
  const waitUntil = async (time: number, login: string | undefined): Promise<void> => {
    const asked = () => Number.isFinite(time) && requestedAt(ctx.cache()) > answered;
    while (!stopped() && ctx.now() < time && loginId() === login && !asked()) await sleep(POLL_MS);
  };

  let state = readState(ctx.cache());
  let lastFull = state?.lastFullAt ?? Number.NEGATIVE_INFINITY; // A restart is no reason to read it all again.
  let answered = state?.startedAt ?? 0;
  let retriedFull = false;
  let refusals = 0;
  while (!stopped()) {
    const started = ctx.now();
    let login = loginId(); // Before the round: a login made while it was failing must also end the wait.
    let next = started + opts.everyMs;
    const asked = requestedAt(ctx.cache());
    if (asked > answered) lastFull = Number.NEGATIVE_INFINITY; // Stays so if this round fails before reading it.
    answered = Math.max(answered, asked);
    const full = started - lastFull >= opts.fullEveryMs;
    const round: WatchState = { pid: process.pid, startedAt: started, finishedAt: null, full, nextAt: null, lastFullAt: state?.lastFullAt ?? null, failed: [], error: null };
    writeState(ctx.cache(), round);
    try {
      const { steps } = await sync(ctx, { parts: "balances" });
      await ctx.client().keepAlive();
      if (full) {
        steps.push(...(await sync(ctx, { parts: "rest" })).steps);
        // A screen that failed is read again on the next round, but only once: one that is
        // really broken must not have the whole account read every ten minutes.
        retriedFull = !retriedFull && steps.some((s) => !s.ok);
        lastFull = retriedFull ? Number.NEGATIVE_INFINITY : started;
        round.lastFullAt = started;
      }
      refusals = 0;
      login = loginId();
      const failed = steps.filter((s) => !s.ok);
      round.failed = failed.map((s) => ({ step: s.step, error: s.error ?? "" }));
      report(`sessão renovada; sync ${full ? "completo" : "rápido"}: ${steps.length - failed.length} ok${failed.map((s) => `, ERRO ${s.step}: ${s.error}`).join("")}`);
    } catch (error) {
      next = ctx.now() + RETRY_MS;
      round.error = (error as Error).message;
      report(round.error);
      if (error instanceof AuthError && (++refusals >= REFUSALS_TO_GIVE_UP || expired())) {
        refusals = 0;
        next = Number.POSITIVE_INFINITY;
        report(LOGIN_MESSAGE);
        (deps.notify ?? notifyMac)(LOGIN_MESSAGE);
      }
      if (error instanceof CaptchaError) {
        next = ctx.client().cooldownUntil() ?? next;
        ctx.dispose(); // The tripped client never works again; the next round builds a new one.
      }
    }
    await ctx.client().close();
    state = { ...round, finishedAt: ctx.now(), nextAt: Number.isFinite(next) ? next : null };
    writeState(ctx.cache(), state);
    await waitUntil(next, login);
  }
}
