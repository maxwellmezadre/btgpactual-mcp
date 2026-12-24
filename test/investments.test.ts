import { readFileSync } from "node:fs";
import { describe, expect, test } from "bun:test";
import { parseEarnings, parseOperations } from "../src/btg/investments/history.js";
import { listTrades, positionAtEndOf, unmatchedTradingDays } from "../src/cache/investments.js";
import { runSync } from "../src/cache/sync.js";
import type { Ctx } from "../src/context.js";
import { ParseError } from "../src/core/errors.js";
import { runTool } from "../src/tools/define.js";
import { allTools } from "../src/tools/registry.js";
import { pastPosition, wireSync as wire } from "./wire.js";

type Any = Record<string, any>;
const call = async (ctx: Ctx, name: string, args: Any = {}): Promise<Any> =>
  (await runTool(allTools.find((t) => t.name === name)!, args, ctx)) as Any;
const synced = async (...args: Parameters<typeof wire>) => {
  const wired = wire(...args);
  await runSync(wired.ctx, { parts: "investments" });
  return wired;
};
const DAY_POSITION = "/investments/api/statement-position/allocation/000000001/type/MARKET/summary";
const GAIN = "/investments/medium/capital-gain/memoria-calculo";
const STATEMENT = "/investments/api/account-statement/period/3650/history/grouped";

describe("investment trades", () => {
  test("crypto: the fee is inside the amount of a purchase and outside the amount of a sale", async () => {
    const trades = listTrades((await synced()).ctx.cache()).filter((t) => t.asset === "BTC");
    expect(trades.map((t) => [t.side, t.quantity, t.grossCents, t.costsCents, t.netCents])).toEqual([
      ["sell", 0.0005, 5000, 50, 4950],
      ["buy", 0.001, 10000, 100, 10100],
    ]);
  });

  test("transfers are not trades: they stay in the statement", () => {
    const transfer = { operation: { id: 1, valorOperacao: 10 }, productType: { siglaTipoProduto: "C" } };
    expect(parseOperations([transfer])).toEqual([]);
    expect(() => parseOperations({})).toThrow(ParseError);
  });

  test("equities come one by one, with the settlement date, and agree with the statement", async () => {
    const repo = (await synced()).ctx.cache();
    expect(listTrades(repo).find((t) => t.asset === "ETFA11")).toMatchObject({
      date: "2026-01-08", settlementDate: "2026-01-12", side: "buy", quantity: 10, unitPrice: 2.99, grossCents: 2990, costsCents: 10, netCents: 3000,
    });
    expect(unmatchedTradingDays(repo)).toEqual([]);
  });

  test("the tool sums only what was carried out, and filters by asset, side and date", async () => {
    const { ctx } = await synced();
    const all = await call(ctx, "investments_trades");
    expect(all.totals).toEqual({ count: 5, bought: 1531, sold: 49.5, costs: 1.6 }); // the cancelled 9999 is listed, not summed
    expect(all.trades.map((t: Any) => t.status)).toContain("Cancelada");
    expect(all.warnings).toBeUndefined();
    expect((await call(ctx, "investments_trades", { asset: "banco exemplo" })).totals.count).toBe(1);
    expect((await call(ctx, "investments_trades", { side: "sell", from: "2026-09-01" })).trades).toHaveLength(1);
  });

  test("a trading day with no known trade: its own portfolio reveals the ticker", async () => {
    const statement = {
      previousBalance: 0, actualBalance: -20, totalCredit: 0, totalDebit: 20,
      transactionsGrouped: [{ transactions: [{ dateTransaction: "2026-03-05", description: "LIQ BOLSA (Operacoes)- Pregão:03/03/2026", value: -20, balance: -20 }] }],
    };
    const json = {
      [STATEMENT]: statement,
      [`${DAY_POSITION}/2026-03-03`]: pastPosition("2026-03-03", ["ETFC11"]),
      [`${GAIN}/posicao/datas-detalhe/conta/000000001/ativo/ETFC11/data/2026-10-02`]: [{ dataOperacao: "2026-03-03", quantidade: 0, esOperacao: "S" }],
      [`${GAIN}/detalhe/conta/000000001/ativo/ETFC11/data-operacao/2026-03-03`]: [{ codigoOcorrencia: "C", quantidade: 1, valorExecucao: 19.9, montanteBruto: 19.9, demaisCustos: 0.1 }],
    };
    const { ctx, calls } = await synced({}, { json });
    expect(unmatchedTradingDays(ctx.cache())).toEqual([]);
    // Closed position, final day: neither is asked for again.
    calls.api.length = 0;
    await runSync(ctx, { parts: "investments" });
    expect(calls.api.filter((p) => p.includes("ETFC11") || p.includes("2026-03-03"))).toEqual([]);

    // Bought again and sold in the same month: only the statement tells.
    const again: Record<string, unknown> = json;
    again[STATEMENT] = { ...statement, transactionsGrouped: [...statement.transactionsGrouped, { transactions: [{ dateTransaction: "2026-09-10", description: "LIQ BOLSA (Operacoes)- Pregão:08/09/2026", value: -5, balance: -25 }] }] };
    again[`${GAIN}/posicao/datas-detalhe/conta/000000001/ativo/ETFC11/data/2026-10-02`] = [{ dataOperacao: "2026-09-08", quantidade: 0, esOperacao: "S" }, { dataOperacao: "2026-03-03", quantidade: 0, esOperacao: "S" }];
    again[`${GAIN}/detalhe/conta/000000001/ativo/ETFC11/data-operacao/2026-09-08`] = [{ codigoOcorrencia: "C", quantidade: 1, valorExecucao: 5, montanteBruto: 5, demaisCustos: 0 }];
    await runSync(ctx, { parts: "investments" });
    expect(unmatchedTradingDays(ctx.cache())).toEqual([]);
  });

  test("a trade that cannot be found is said, not hidden", async () => {
    const json = { [`${GAIN}/detalhe/conta/000000001/ativo/ETFA11/data-operacao/2026-01-08`]: [{ codigoOcorrencia: "C", quantidade: 1, montanteBruto: 10, demaisCustos: 0 }] };
    const { ctx } = await synced({}, { json });
    expect((await call(ctx, "investments_trades")).warnings).toEqual(["pregão de 2026-01-08: o extrato liquidou -30 e os negócios lidos somam -10"]);
  });
});

describe("investment history sync", () => {
  test("what is over is read once; the recent month end and the lists are read again", async () => {
    const { ctx, calls } = await synced();
    calls.api.length = 0;
    await runSync(ctx, { parts: "investments" });
    const again = calls.api.slice(5).map((p) => p.replace(/^.*\//, ""));
    expect(calls.api).not.toContain(`${DAY_POSITION}/2026-08-31`);
    expect(calls.api).toContain(`${DAY_POSITION}/2026-09-30`); // two days old: a quota may still change
    expect(calls.api.some((p) => p.includes("data-operacao"))).toBe(false);
    expect(again.filter((p) => p.startsWith("find"))).toEqual([]); // once a day
  });

  test("the quick round of watch skips it", async () => {
    const { ctx, calls } = wire();
    await runSync(ctx, { parts: "balances" });
    expect(calls.api).toHaveLength(5);
  });

  test("one ticker that fails does not stop the others", async () => {
    const { ctx } = wire({}, {
      json: { [`${GAIN}/posicao/datas-detalhe/conta/000000001/ativo/ETFA11/data/2026-10-02`]: {}, [`${DAY_POSITION}/2026-01-08`]: pastPosition("2026-01-08") },
    });
    const { steps } = await runSync(ctx, { parts: "investments" });
    expect(steps.filter((s) => !s.ok).map((s) => s.step)).toEqual(["trades:ETFA11"]);
    expect(steps.find((s) => s.step === "trades:ETFB11")?.ok).toBe(true);
  });

  test("reparse rebuilds the same history with no network", async () => {
    const { ctx, calls } = await synced();
    const before = listTrades(ctx.cache());
    calls.api.length = 0;
    const { steps } = await runSync(ctx, { reparse: true });
    expect(steps.filter((s) => !s.ok)).toEqual([]);
    expect(calls.api).toEqual([]);
    expect(listTrades(ctx.cache())).toEqual(before);
  });
});

describe("investment history tools", () => {
  test("past portfolio: cost from the daily history, gain worked out for that day", async () => {
    const { ctx } = await synced();
    const r = await call(ctx, "investments_position", { month: "2026-08" });
    expect(r.positions.map((p: Any) => [p.name, p.grossValue, p.invested, p.gain])).toEqual([
      ["ETFA11", 950, 900, 50],
      ["CDB EXEMPLO", 1450, 1400, 50], // the bank said 100: the gain of today
    ]);
    await expect(call(ctx, "investments_position", { month: "2020-01" })).rejects.toThrow(/2026-08, 2026-09/);
    expect(positionAtEndOf(ctx.cache(), "2020-01")).toBeNull();
  });

  test("performance: months, one class against the benchmarks, one asset at each month end", async () => {
    const { ctx } = await synced();
    const r = await call(ctx, "investments_performance", { from: "2026-09-01" });
    expect(r.months.map((m: Any) => [m.date, m.opening, m.moneyIn, m.gain, m.closing])).toEqual([
      ["2026-09-30", 2400, 900, 100, 3400],
      ["2026-10-02", 3400, 0, 100.5, 3500.5],
    ]);
    expect(r.totals).toEqual({ contributions: 900, gain: 200.5 });
    const rv = await call(ctx, "investments_performance", { asset_class: "renda variavel" });
    expect(rv.classes[0].months.at(-1)).toMatchObject({ percent: 1.23, gain: 10, benchmarks: { CDI: 0.9 } });
    const asset = await call(ctx, "investments_performance", { asset: "etfa11" });
    expect(asset.history.map((d: Any) => d.date)).toEqual(["2026-08-31", "2026-09-30"]);
    expect((await call(ctx, "investments_performance", { asset: "ETFA11", daily: true })).history).toHaveLength(3);
    await expect(call(ctx, "investments_performance", { asset: "NADA11" })).rejects.toThrow(/ETFA11/);
  });

  test("earnings: received and expected apart, amortization never mixed with income", async () => {
    const { ctx } = await synced();
    const r = await call(ctx, "investments_earnings");
    expect(r.totals).toEqual([
      { type: "Amortização", status: "Previsto", count: 1, net: 1400, incomeTax: 0 },
      { type: "Dividendo", status: "Confirmado", count: 1, net: 8.5, incomeTax: 1.5 },
    ]);
    expect(() => parseEarnings({ values: [], totalPages: 2 })).toThrow(ParseError); // never a silent half
  });

  test("export: trades and the investment statement", async () => {
    const { ctx } = await synced();
    const trades = await call(ctx, "export", { scope: "trades", format: "csv", filename: "negocios.csv" });
    expect(trades.rows).toBe(5);
    expect(readFileSync(trades.path, "utf8").split("\n")[0]).toContain("settlement_date");
    expect((await call(ctx, "export", { scope: "investment_statement", format: "json", filename: "extrato.json" })).rows).toBe(2);
  });
});
