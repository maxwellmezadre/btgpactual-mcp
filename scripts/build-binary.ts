#!/usr/bin/env bun
import type { BunPlugin } from "bun";

// Compiles the standalone binary.
//
// Usage: bun run build:binary [--target=bun-linux-x64] [--outfile=btgpactual]
//
// Playwright reads its package.json and browsers.json from its own folder at
// run time, and the compiler freezes that folder as the path on the machine
// that built it: the browser then opens nowhere else. Written as literal
// requires, both files are embedded.

const EMBED: Array<[RegExp, string]> = [
  [/require\([\w.]+\.join\(packageRoot, "package\.json"\)\)/g, 'require("../package.json")'],
  [/require\([\w.]+\.join\(packageRoot, "browsers\.json"\)\)/g, 'require("../browsers.json")'],
];

const embedPlaywrightFiles: BunPlugin = {
  name: "embed-playwright-files",
  setup(build) {
    build.onLoad({ filter: /playwright-core[\\/]lib[\\/]coreBundle\.js$/ }, async ({ path }) => {
      let contents = await Bun.file(path).text();
      for (const [pattern, literal] of EMBED) {
        // A Playwright update that changes this must fail here, not on someone else's machine.
        if (!contents.match(pattern)) throw new Error(`coreBundle.js do Playwright mudou: não achei ${pattern}`);
        contents = contents.replace(pattern, literal);
      }
      return { contents, loader: "js" };
    });
  },
};

const option = (name: string): string | undefined =>
  process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);

const outfile = option("outfile") ?? "btgpactual";
const target = option("target") as Bun.Build.CompileTarget | undefined;
await Bun.build({
  entrypoints: ["src/bin.ts"],
  compile: { outfile, ...(target ? { target } : {}) },
  // A dynamic require inside playwright-core that the compiler cannot resolve. The code path that
  // uses it (the BiDi transport) is not ours: Chrome speaks CDP.
  external: ["chromium-bidi"],
  plugins: [embedPlaywrightFiles],
});
console.error(`${outfile} compilado${target ? ` para ${target}` : ""}`);
