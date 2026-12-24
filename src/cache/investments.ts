import {
  type TradeDay,
  parseAssetHistory,
  parseClassPerformance,
  parseEarnings,
  parseEvolution,
  parseOperations,
  parsePerformance,
  parseTradeDays,
  parseTradesOn,
} from "../btg/investments/history.js";
import { parseAllocation } from "../btg/investments/position.js";
import {
  ASSET_HISTORY,
  OPERATIONS,
  PERFORMANCE,
  classPerformance,
  earningsHistory,
  evolution,
  positionOn,
  tradeDays,
  tradesOn,
} from "../btg/paths.js";
import type { BrowserClient } from "../browser/client.js";
import type { Allocation, AssetDay, InvestmentStatement, PortfolioMonth, Trade } from "../domain/types.js";
import type { CacheRepo, Snapshot, SnapshotKind } from "./repo.js";

// The history of the investments: what was bought and sold, what it paid, and
// how the portfolio moved month by month. What is over never changes (a month
// that ended, the trades of a past day), so it is read once; a sync after the
// first only asks for the news.

/** One parser per snapshot family; the live sync and `--reparse` share it. The key is what follows the first ":". */
const PARSERS: Record<string, (json: unknown, key: string) => unknown> = {
  performance: parsePerformance,
  class_performance: parseClassPerformance,
  operations: parseOperations,
  evolution: parseEvolution,
  earnings: parseEarnings,
  position_on: parseAllocation,
  trade_days: parseTradeDays,
  trades_on: (json, key) => {
    const [ticker, date] = key.split(":") as [string, string];
    return parseTradesOn(json, ticker, date);
  },
  asset_history: parseAssetHistory,
};

function ingest(repo: CacheRepo, kind: SnapshotKind, raw: string, capturedAt: string): unknown {
  const [family, ...key] = kind.split(":");
  const data = PARSERS[family as string]?.(JSON.parse(raw), key.join(":"));
  repo.putSnapshot(kind, data, raw, capturedAt);
  return data;
}

export function reparseInvestmentHistory(repo: CacheRepo, run: (name: string, fn: () => string) => void): void {
  for (const family of Object.keys(PARSERS)) {
    const kinds = repo.listSnapshotKinds(family);
    if (kinds.length === 0) continue;
    run(family, () => {
      for (const kind of kinds) {
        const snap = repo.getSnapshot<unknown>(kind);
        if (snap?.raw) ingest(repo, kind, snap.raw, snap.capturedAt);
      }
      return `${kinds.length} leitura(s)`;
    });
  }
}

/** The class the stock exchange trades: the only one with a trade-by-trade record per ticker. */
const EQUITIES = "RV";
/** A trade is corrected, or a quota priced, up to a few days later. Read again until then. */
const SETTLED_AFTER_MS = 5 * 24 * 60 * 60_000;

const tickersIn = (position: Allocation | undefined): string[] =>
  (position?.positions ?? []).filter((p) => p.assetClassId === EQUITIES).map((p) => p.name);

export const lastDayOf = (month: string): string =>
  new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);

/**
 * The portfolio at the end of a past month. The bank answers it with the values of that day but
 * the gain of today (fixed income) or none at all (cost and gain 0 for equities). The gain is
 * worked out here, and the cost of an equity comes from its own daily history.
 */
export function positionAtEndOf(repo: CacheRepo, month: string): Snapshot<Allocation> | null {
  const day = lastDayOf(month);
  const snap = repo.getSnapshot<Allocation>(`position_on:${day}`);
  if (!snap) return null;
  const positions = snap.data.positions.map((p) => {
    const history = p.assetClassId === EQUITIES ? repo.getSnapshot<AssetDay[]>(`asset_history:${p.name}`)?.data : undefined;
    const known = history?.findLast((d) => d.date <= day && d.quantity === p.quantity);
    const investedCents = known?.investedCents || p.investedCents || null;
    const gainCents = investedCents === null || p.grossValueCents === null ? null : p.grossValueCents - investedCents;
    return {
      ...p,
      averagePrice: known?.averagePrice ?? (p.averagePrice || null),
      investedCents,
      gainCents,
      yieldPercent: gainCents === null || investedCents === null ? null : Math.round((gainCents / investedCents) * 1_000_000) / 10_000,
    };
  });
  return { ...snap, data: { ...snap.data, positions } };
}

/** Every purchase and sale in the cache, newest first. */
export function listTrades(repo: CacheRepo): Trade[] {
  const settlement = new Map<string, string | null>();
  for (const kind of repo.listSnapshotKinds("trade_days:")) {
    const ticker = kind.slice("trade_days:".length);
    for (const day of repo.getSnapshot<TradeDay[]>(kind)?.data ?? []) settlement.set(`${ticker}:${day.date}`, day.settlementDate);
  }
  const equities = repo.listSnapshotKinds("trades_on:").flatMap((kind) =>
    (repo.getSnapshot<Trade[]>(kind)?.data ?? []).map((t) => ({ ...t, settlementDate: settlement.get(`${t.asset}:${t.date}`) ?? null })),
  );
  return [...(repo.getSnapshot<Trade[]>("operations")?.data ?? []), ...equities].sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
}

const SETTLEMENT = /^LIQ BOLSA \(Operacoes\).*?(\d{2})\/(\d{2})\/(\d{4})/i;

/**
 * The statement settles each trading day in one line, so it proves the trades are complete: the
 * days whose line is not the sum of the trades read, with both amounts.
 */
export function unmatchedTradingDays(repo: CacheRepo): Array<{ date: string; statementCents: number; tradesCents: number }> {
  const settled = new Map<string, number>();
  for (const entry of repo.getSnapshot<InvestmentStatement>("investment_statement")?.data.entries ?? []) {
    const match = SETTLEMENT.exec(entry.description ?? "");
    if (!match) continue;
    const date = `${match[3]}-${match[2]}-${match[1]}`;
    settled.set(date, (settled.get(date) ?? 0) + (entry.amountCents ?? 0));
  }
  const traded = new Map<string, number>();
  for (const t of listTrades(repo)) {
    if (!t.id.startsWith("rv:") || !t.date) continue;
    traded.set(t.date, (traded.get(t.date) ?? 0) + (t.side === "sell" ? 1 : -1) * (t.netCents ?? 0));
  }
  return [...settled]
    .map(([date, statementCents]) => ({ date, statementCents, tradesCents: traded.get(date) ?? 0 }))
    .filter((d) => Math.abs(d.statementCents - d.tradesCents) > 5);
}

export async function runInvestmentHistory(
  client: BrowserClient,
  repo: CacheRepo,
  step: (name: string, run: () => Promise<string>) => Promise<void>,
  now: () => Date,
  /** YYYY-MM-DD in the bank's timezone. */
  today: string,
): Promise<void> {
  const read = async <T>(kind: SnapshotKind, path: string, body?: unknown): Promise<T> => {
    const { body: raw } = body === undefined ? await client.apiGet(path) : await client.apiPost(path, body);
    return ingest(repo, kind, raw, now().toISOString()) as T;
  };
  const final = (kind: SnapshotKind, day: string): boolean => {
    const captured = repo.getSnapshot<unknown>(kind)?.capturedAt;
    return captured !== undefined && Date.parse(captured) - Date.parse(day) > SETTLED_AFTER_MS;
  };

  // First because it needs no account number, which is only known once a page is open.
  await step("performance", async () => {
    const classes = await read<Array<{ id: string }>>("performance", PERFORMANCE);
    for (const { id } of classes) await read(`class_performance:${id}`, classPerformance(id));
    return `rentabilidade de ${classes.length} classe(s)`;
  });
  const account = client.account();
  if (!account) {
    return step("investment_history", async () => {
      throw new Error("conta de investimento não descoberta; defina BTG_ACCOUNT");
    });
  }

  await step("operations", async () => {
    const filter = { accountNumber: account, statusOperations: null, typeProducts: null, typeOperations: null, period: 3650, startDate: null, endDate: null };
    return `${(await read<Trade[]>("operations", OPERATIONS, filter)).length} aplicação(ões), compra(s) e venda(s)`;
  });
  await step("earnings", async () => {
    // The app's own filter, empty; without the empty lists the bank answers 400.
    const filter = {
      assets: [], assetTypes: [], assetSegments: [], marketType: [], custodies: [], earningType: [], paymentType: [],
      periodIndicator: null, daysQuantity: null, initialDate: null, finalDate: null, month: null, year: null,
      order: "desc", orderBy: "paymentDate", pageNumber: 1, pageSize: 1000,
      isWebApp: true, isFixedIncome: true, isCetipFund: true, cetipFund: true, periodFilterAffectFuture: true,
    };
    return `${(await read<unknown[]>("earnings", earningsHistory(account), filter)).length} provento(s)`;
  });
  await step("evolution", async () => `${(await read<unknown[]>("evolution", evolution(account))).length} mês(es)`);

  await step("position_history", async () => {
    const months = (repo.getSnapshot<PortfolioMonth[]>("evolution")?.data ?? []).map((m) => m.date.slice(0, 7));
    const days = [...new Set(months)].map(lastDayOf).filter((day) => day < today);
    const missing = days.filter((day) => !final(`position_on:${day}`, day));
    for (const day of missing) await read(`position_on:${day}`, positionOn(account, day));
    return `carteira em ${days.length} fim(ns) de mês (${missing.length} lido(s) agora)`;
  });

  const held = new Set(tickersIn(repo.getSnapshot<Allocation>("allocation")?.data));
  const done = new Set<string>();
  /** The statement has nothing the cache lacks, so a closed position was not reopened. */
  const complete = unmatchedTradingDays(repo).length === 0;
  const readTickers = async (): Promise<void> => {
    const past = repo.listSnapshotKinds("position_on:").flatMap((kind) => tickersIn(repo.getSnapshot<Allocation>(kind)?.data));
    for (const ticker of new Set([...held, ...past])) {
      if (done.has(ticker)) continue;
      done.add(ticker);
      await step(`trades:${ticker}`, async () => {
        const known = repo.getSnapshot<TradeDay[]>(`trade_days:${ticker}`)?.data;
        if (complete && !held.has(ticker) && known?.[0]?.quantityAfter === 0) return "posição encerrada, já lida";
        const days = await read<TradeDay[]>(`trade_days:${ticker}`, tradeDays(account, ticker, today));
        const missing = days.filter(({ date }) => !final(`trades_on:${ticker}:${date}`, date));
        for (const { date } of missing) await read(`trades_on:${ticker}:${date}`, tradesOn(account, ticker, date));
        const history = repo.getSnapshot<unknown>(`asset_history:${ticker}`)?.capturedAt.slice(0, 10);
        if (history !== now().toISOString().slice(0, 10)) {
          // The slowest answer of all (~8 s) and it only gains one line a day.
          const beginDate = days.at(-1)?.date ?? "2015-01-01";
          await read(`asset_history:${ticker}`, ASSET_HISTORY, { accountNumber: account, ticker, beginDate, displayFields: ["BRT", "APL", "ADP", "ACL"] });
        }
        return `${days.length} dia(s) de negócio (${missing.length} lido(s) agora)`;
      });
    }
  };
  await readTickers();
  // Bought and sold inside one month: in no month-end position. The one of the trading day shows it.
  const unknown = unmatchedTradingDays(repo).filter((d) => d.tradesCents === 0 && !repo.getSnapshot(`position_on:${d.date}`));
  if (unknown.length > 0) {
    await step("position_on_trading_days", async () => {
      for (const { date } of unknown) await read(`position_on:${date}`, positionOn(account, date));
      return `${unknown.length} pregão(ões) sem negócio conhecido`;
    });
    await readTickers();
  }
}
