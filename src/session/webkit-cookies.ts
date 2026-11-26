import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { LoginError } from "../core/errors.js";
import type { CookieRecord } from "./snapshot.js";

// Nook (com.gstudios.nook) is a WebKit browser: no Keychain, no encryption.
// Each profile keeps its persistent cookies in Apple's Cookies.binarycookies
// under ~/Library/WebKit/com.gstudios.nook/WebsiteDataStore/<profile>/, and
// Nook saves the session-only ones in a plist per profile that it replays at
// launch (~/Library/Application Support/com.gstudios.nook/SessionCookies/).
// Same reader as the sibling MCPs (amazon-mcp et al.).

type SameSite = NonNullable<CookieRecord["sameSite"]>;

const NOOK = "com.gstudios.nook";
const MAC_EPOCH_OFFSET_SECONDS = 978_307_200;
const SECURE_FLAG = 0x1;
const HTTP_ONLY_FLAG = 0x4;

/**
 * Apple's binarycookies: "cook", the page count and page sizes (big-endian),
 * then pages whose fields are little-endian. Each cookie record holds offsets
 * to NUL-terminated domain, name, path and value, and the expiry as seconds
 * since 2001-01-01.
 */
export function parseBinaryCookies(buf: Buffer): CookieRecord[] {
  if (buf.length < 8 || buf.toString("latin1", 0, 4) !== "cook") {
    throw new LoginError("Arquivo de cookies do WebKit inválido (não começa com \"cook\").");
  }
  const pageCount = buf.readUInt32BE(4);
  let pageStart = 8 + pageCount * 4;
  const cookies: CookieRecord[] = [];
  for (let p = 0; p < pageCount; p++) {
    const pageSize = buf.readUInt32BE(8 + p * 4);
    const page = buf.subarray(pageStart, pageStart + pageSize);
    pageStart += pageSize;
    const count = page.readUInt32LE(4);
    for (let i = 0; i < count; i++) {
      const start = page.readUInt32LE(8 + i * 4);
      const record = page.subarray(start, start + page.readUInt32LE(start));
      const text = (field: number): string => {
        const from = record.readUInt32LE(field);
        return record.toString("utf8", from, record.indexOf(0, from));
      };
      const flags = record.readUInt32LE(8);
      cookies.push({
        domain: text(16),
        name: text(20),
        path: text(24) || "/",
        value: text(28),
        expires: Math.floor(record.readDoubleLE(40) + MAC_EPOCH_OFFSET_SECONDS),
        secure: (flags & SECURE_FLAG) !== 0,
        httpOnly: (flags & HTTP_ONLY_FLAG) !== 0,
      });
    }
  }
  return cookies;
}

const SAME_SITE: Record<string, SameSite> = { lax: "Lax", strict: "Strict", none: "None" };
const flag = (value: unknown): boolean => value === true || String(value).toUpperCase() === "TRUE";

/** Nook's session-cookie plist: an array of HTTPCookie property dictionaries. */
export function parseSessionCookiesPlist(file: string): CookieRecord[] {
  const json = execFileSync("plutil", ["-convert", "json", "-o", "-", file], { encoding: "utf8" });
  return (JSON.parse(json) as Record<string, unknown>[]).map((entry) => {
    const sameSite = SAME_SITE[String(entry.SameSite ?? "").toLowerCase()];
    return {
      name: String(entry.Name),
      value: String(entry.Value ?? ""),
      domain: String(entry.Domain),
      path: String(entry.Path ?? "/") || "/",
      expires: -1,
      secure: flag(entry.Secure),
      httpOnly: flag(entry.HttpOnly),
      ...(sameSite ? { sameSite } : {}),
    };
  });
}

/** Would a browser send a cookie stored under `domain` to `host`? */
export function sendsTo(domain: string, host: string): boolean {
  if (!domain.startsWith(".")) return domain === host;
  const site = domain.slice(1);
  return host === site || host.endsWith(domain);
}

type CookieFile = { mtime: number; parse: () => CookieRecord[] };

function nookCookieFiles(home: string): CookieFile[] {
  const files: CookieFile[] = [];
  const stores = join(home, "Library/WebKit", NOOK, "WebsiteDataStore");
  for (const profile of existsSync(stores) ? readdirSync(stores) : []) {
    const path = join(stores, profile, "Cookies", "Cookies.binarycookies");
    if (existsSync(path)) files.push({ mtime: statSync(path).mtimeMs, parse: () => parseBinaryCookies(readFileSync(path)) });
  }
  const sessions = join(home, "Library/Application Support", NOOK, "SessionCookies");
  for (const name of existsSync(sessions) ? readdirSync(sessions) : []) {
    const path = join(sessions, name);
    if (name.endsWith(".plist")) files.push({ mtime: statSync(path).mtimeMs, parse: () => parseSessionCookiesPlist(path) });
  }
  return files;
}

/**
 * The live cookies Nook would send to `host`, across its profiles. When two
 * files hold the same cookie, the most recently written one wins.
 */
export function readNookCookies(host: string, opts: { home?: string; nowSeconds?: number } = {}): CookieRecord[] {
  const now = opts.nowSeconds ?? Date.now() / 1000;
  const merged = new Map<string, CookieRecord>();
  for (const file of nookCookieFiles(opts.home ?? homedir()).sort((a, b) => a.mtime - b.mtime)) {
    for (const cookie of file.parse()) {
      if (!sendsTo(cookie.domain, host) || (cookie.expires !== -1 && cookie.expires <= now)) continue;
      merged.set(`${cookie.domain}\t${cookie.name}\t${cookie.path}`, cookie);
    }
  }
  return [...merged.values()];
}
