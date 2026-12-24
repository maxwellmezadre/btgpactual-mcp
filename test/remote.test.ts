import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { remoteHost, runRemote, sendSession, sshCommand } from "../src/remote.js";
import { createMemorySessionStore, parseSession } from "../src/session/store.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "btg-remote-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const session = { version: 1 as const, origin: "https://app.example.com", storage: { _a: "it's a token" }, userAgent: "UA", savedAt: 1 };

describe("remote", () => {
  test("no file or an empty one means this computer answers by itself", () => {
    expect(remoteHost(dir)).toBeNull();
    writeFileSync(join(dir, "remote"), "\n");
    expect(remoteHost(dir)).toBeNull();
  });

  test("reads the host and refuses what ssh would take as an option or the shell as more words", () => {
    writeFileSync(join(dir, "remote"), "my-server\n");
    expect(remoteHost(dir)).toBe("my-server");
    for (const bad of ["-oProxyCommand=x", "a b", "a;b", "$(x)"]) {
      writeFileSync(join(dir, "remote"), bad);
      expect(() => remoteHost(dir)).toThrow("Host inválido");
    }
  });

  test("arguments reach the server's shell as they were typed", async () => {
    const args = ["statement", "--query", "it's; rm -rf $HOME `x`"];
    const line = sshCommand("srv", args).at(-1) as string;
    const out = await new Response(Bun.spawn(["sh", "-c", `btgpactual() { printf '%s\\n' "$@"; }; ${line}`]).stdout).text();
    expect(out).toBe(`${args.join("\n")}\n`);
  });

  test("a second watch is refused before touching the network", async () => {
    expect(await runRemote("srv", ["watch"])).toBe(1);
  });

  test("the session leaves this computer only when it arrived whole", async () => {
    const store = createMemorySessionStore(session);
    await expect(sendSession("srv", store, ["sh", "-c", "echo sem rota >&2; exit 255"])).rejects.toThrow("sem rota");
    expect(store.load()).toEqual(session);
    const file = join(dir, "received");
    await sendSession("srv", store, ["sh", "-c", `cat > '${file}'`]);
    expect(parseSession(readFileSync(file, "utf8"))).toEqual(session);
    expect(store.load()).toBeNull();
  });

  test("import-session saves with this machine's key and refuses rubbish", async () => {
    const run = async (input: string) => {
      const child = Bun.spawn(["bun", "run", join(import.meta.dir, "../src/bin.ts"), "import-session"], {
        stdin: new Blob([input]), stdout: "pipe", stderr: "pipe", env: { ...process.env, BTG_CONFIG_DIR: dir },
      });
      return { code: await child.exited, error: await new Response(child.stderr).text() };
    };
    expect(await run("{}")).toMatchObject({ code: 1, error: expect.stringContaining("versão não suportada") });
    expect(existsSync(join(dir, "session.enc"))).toBe(false);
    expect((await run(JSON.stringify(session))).code).toBe(0);
    expect(readFileSync(join(dir, "session.enc")).includes("token")).toBe(false);
    expect(existsSync(join(dir, "session.key"))).toBe(true);
  });
});
