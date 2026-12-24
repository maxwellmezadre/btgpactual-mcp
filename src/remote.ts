import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { LoginError } from "./core/errors.js";
import type { SessionStore } from "./session/store.js";

// When the session lives on a server (deploy/vps), this computer only answers
// through it: the file `remote` in the config directory holds the SSH host, and
// every command runs there. Only `login` stays here, because it needs a screen;
// it then hands the session over. One session, one machine talking to the bank.

/** The SSH host in `<configDir>/remote`, or null when everything is local. */
export function remoteHost(configDir: string): string | null {
  let host: string;
  try {
    host = readFileSync(join(configDir, "remote"), "utf8").trim();
  } catch {
    return null;
  }
  if (!host) return null;
  // Goes into a command line: no spaces, and nothing ssh would read as an option.
  if (!/^[\w.@][\w.@-]*$/.test(host)) throw new Error(`Host inválido em ${join(configDir, "remote")}: "${host}"`);
  return host;
}

/** For the entry point, which must not pay for loading the whole config. */
export const defaultConfigDir = (env: Record<string, string | undefined> = process.env): string => {
  const dir = env.BTG_CONFIG_DIR?.trim();
  if (!dir) return join(homedir(), ".config", "btgpactual-mcp");
  return dir.startsWith("~/") ? join(homedir(), dir.slice(2)) : dir;
};

const quote = (arg: string): string => `'${arg.replaceAll("'", "'\\''")}'`;

export const sshCommand = (host: string, args: string[]): string[] => [
  "ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", host, ["btgpactual", ...args].map(quote).join(" "),
];

/** Runs the command on the server with this process's own input and output. Returns the exit code. */
export async function runRemote(host: string, args: string[]): Promise<number> {
  if (args[0] === "watch") {
    console.error(`O watch já roda em ${host}, e só uma máquina pode falar com o banco.`);
    return 1;
  }
  const child = Bun.spawn(sshCommand(host, args), { stdin: "inherit", stdout: "inherit", stderr: "inherit" });
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => child.kill(signal));
  return child.exited;
}

/**
 * Moves the session this computer just saved to the server. It travels inside SSH and is encrypted
 * there with the server's own key. The copy here goes only after the server has it: it renews the
 * session from then on, and a second live copy is only a risk.
 */
export async function sendSession(host: string, store: Pick<SessionStore, "load" | "clear">, command = sshCommand(host, ["import-session"])): Promise<void> {
  const child = Bun.spawn(command, { stdin: new Blob([JSON.stringify(store.load())]), stdout: "ignore", stderr: "pipe" });
  const [code, error] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  if (code !== 0) {
    throw new LoginError(`O login deu certo, mas a sessão não chegou em ${host}: ${error.trim() || `código ${code}`}. Rode \`btgpactual login\` de novo.`);
  }
  store.clear();
}
