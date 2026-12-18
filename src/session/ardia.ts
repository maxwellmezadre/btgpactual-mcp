import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AttachDeps } from "./attach.js";

// Login in a tab of the user's own Ardia, through its `ardia` command. The tab
// is opened and watched over Ardia's control socket, which never touches the
// page; DevTools attaches only after the URL says the human has finished, as
// with the dedicated Chrome. What is read comes back on stdout and stays in
// memory: an error must never carry it.

/** Runs `ardia <args> --json` and returns the parsed reply. */
export type RunArdia = (args: string[], stdin?: string) => Promise<unknown>;

export type ArdiaTab = {
  deps: Required<Pick<AttachDeps, "listTargets" | "openSession">>;
  close(): Promise<void>;
};

const TIMEOUT_MS = 10_000;
const START_TIMEOUT_MS = 20_000;
/** Our own `ardia browse` session, so nothing else the user runs shares it. */
const SESSION = "btgpactual-login";

/** MCP clients do not always pass the shell PATH, so the default install path is tried too. */
export const findArdia = (): string | null =>
  Bun.which("ardia") ?? [join(homedir(), ".local", "bin", "ardia")].find(existsSync) ?? null;

const runWith =
  (binary: string): RunArdia =>
  async (args, stdin) => {
    const proc = Bun.spawn([binary, ...args, "--json"], {
      stdin: stdin === undefined ? "ignore" : new Blob([stdin]),
      stdout: "pipe",
      stderr: "pipe",
      timeout: TIMEOUT_MS,
    });
    const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    if ((await proc.exited) !== 0) {
      throw new Error(err.trim().split("\n")[0] || `ardia ${args[0]} saiu com código ${proc.exitCode}`);
    }
    try {
      return JSON.parse(out);
    } catch {
      throw new Error(`ardia ${args[0]} respondeu algo que não é JSON`); // Never quote `out`.
    }
  };

/** Brings Ardia to the front, starting it when it is closed. */
const activateArdia = async (): Promise<void> => {
  await Bun.spawn(["open", "-b", "com.ardia.browser"], { stdout: "ignore", stderr: "ignore" }).exited;
};

export async function openArdiaTab(
  binary: string,
  url: string,
  deps: { run?: RunArdia; activate?: () => Promise<void>; sleep?: (ms: number) => Promise<void>; now?: () => number } = {},
): Promise<ArdiaTab> {
  const run = deps.run ?? runWith(binary);
  const now = deps.now ?? Date.now;
  await (deps.activate ?? activateArdia)();

  let id: string | undefined;
  for (const deadline = now() + START_TIMEOUT_MS; id === undefined; ) {
    try {
      // `default` is the personal profile, the one the sibling MCPs import from.
      const reply = (await run(["tabs", "open", url, "--activate", "--profile", "default"])) as { tabs: Array<{ id: string }> };
      id = reply.tabs[0]?.id;
      if (!id) throw new Error("o Ardia não abriu a aba");
    } catch (error) {
      if (now() >= deadline) throw error; // Still starting until then.
      await (deps.sleep ?? Bun.sleep)(500);
    }
  }
  const tab = id;
  // Detached after every read: DevTools must not sit on the tab while the human
  // is at the reCAPTCHA (the app url shows for a moment before the login one).
  let detached: Promise<unknown> = Promise.resolve();
  const detach = () => {
    detached = run(["browse", "--session", SESSION, "close"]).catch(() => {});
  };

  return {
    deps: {
      listTargets: async () => {
        const { url: current } = (await run(["call", "tabs.get", "-p", `tab=${tab}`])) as { url: string };
        return [{ id: tab, type: "page", url: current, webSocketDebuggerUrl: tab }];
      },
      openSession: async () => {
        await detached;
        return {
          send: async <T>(method: string, params: Record<string, unknown> = {}) => {
            const reply = (await run(
              ["browse", "--session", SESSION, "cdp", method, "--target", tab, "--params", "-"],
              JSON.stringify(params),
            )) as { data: { result: T } };
            return reply.data.result;
          },
          close: detach,
        };
      },
    },
    close: async () => {
      await detached;
      await run(["tabs", "close", tab]).catch(() => {}); // The user may have closed it already.
    },
  };
}
