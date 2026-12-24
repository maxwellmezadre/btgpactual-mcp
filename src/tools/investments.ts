import { Type } from "@sinclair/typebox";
import type { ClassReturn } from "../btg/investments/history.js";
import type { Home } from "../btg/investments/home.js";
import { lastDayOf, listTrades, positionAtEndOf, unmatchedTradingDays } from "../cache/investments.js";
import { stripAccents } from "../domain/dates.js";
import type {
  Allocation,
  AssetDay,
  ClassMonth,
  Earning,
  FutureTransactions,
  InvestmentStatement,
  PortfolioMonth,
  Position,
  StatementLine,
  Trade,
} from "../domain/types.js";
import { compactObject, defineTool } from "./define.js";
import { dayField, limitField, monthField } from "./fields.js";
import { brl, snapshot } from "./read.js";

const percent = (value: number | null): number | null => (value === null ? null : Math.round(value * 100) / 100);

const position = (p: Position) =>
  compactObject({
    class: p.assetClass,
    kind: p.kind,
    name: p.name,
    description: p.description ?? undefined,
    quantity: p.quantity,
    averagePrice: p.averagePrice,
    marketPrice: p.marketPrice,
    grossValue: brl(p.grossValueCents),
    netValue: brl(p.netValueCents) ?? undefined,
    invested: brl(p.investedCents),
    gain: brl(p.gainCents),
    yieldPercent: p.yieldPercent,
    issuer: p.issuer ?? undefined,
    indexer: p.indexer ?? undefined,
    maturityDate: p.maturityDate ?? undefined,
    incomeTax: brl(p.incomeTaxCents) ?? undefined,
  });

export const investmentsPosition = defineTool({
  name: "investments_position",
  description:
    "Carteira de investimentos consolidada: total, cada classe (renda variável, renda fixa, cripto e outras) " +
    "e cada produto com quantidade, preço médio, preço atual, valor bruto e líquido, investido, ganho e " +
    "rentabilidade (ganho / investido, em %). Renda fixa traz emissor, indexador e vencimento. Com `month`, " +
    "a carteira como estava no fim daquele mês. Não usa a rede: lê o cache. Sem dados: rode `sync`.",
  readOnly: true,
  input: Type.Object({
    asset_class: Type.Optional(
      Type.String({ description: "Filtra a classe pelo código (RV, RF, CRY) ou pelo nome, sem acento" }),
    ),
    include_products: Type.Optional(Type.Boolean({ description: "Inclui cada produto (default true)" })),
    month: monthField,
  }),
  run: (args, ctx) => {
    const past = args.month ? positionAtEndOf(ctx.cache(), args.month) : null;
    if (args.month && !past) {
      const months = ctx.cache().listSnapshotKinds("position_on:").map((kind) => kind.slice("position_on:".length))
        .filter((day) => day === lastDayOf(day.slice(0, 7))).map((day) => day.slice(0, 7));
      throw new Error(`Sem a carteira do fim de ${args.month}. Meses no cache: ${months.join(", ") || "nenhum"}. A de hoje vem sem \`month\`.`);
    }
    const snap = past ?? snapshot<Allocation>(ctx, "allocation");
    const classes = snap.data.classes.filter(
      (c) => !args.asset_class || c.id.toLowerCase() === args.asset_class.toLowerCase() || matches(args.asset_class, c.name),
    );
    const ids = new Set(classes.map((c) => c.id));
    return compactObject({
      asOf: snap.capturedAt,
      positionDate: snap.data.positionDate,
      total: brl(snap.data.totalCents),
      classes: classes.map((c) => ({
        id: c.id,
        name: c.name,
        value: brl(c.valueCents),
        gain: brl(c.gainCents),
        accumulatedYieldPercent: c.accumulatedYieldPercent,
        positions: c.positionCount,
      })),
      positions:
        args.include_products === false ? undefined : snap.data.positions.filter((p) => ids.has(p.assetClassId)).map(position),
      warnings: snap.data.warnings.length ? snap.data.warnings : undefined,
    });
  },
});

const matches = (query: string | undefined, ...fields: Array<string | null>): boolean =>
  !query || stripAccents(fields.filter(Boolean).join(" ")).toLowerCase().includes(stripAccents(query).toLowerCase());
const within = (date: string | null, from: string | undefined, to: string | undefined): boolean =>
  (!from || (date !== null && date >= from)) && (!to || (date !== null && date <= to));
const sum = (values: Array<number | null>): number => values.reduce<number>((total, value) => total + (value ?? 0), 0);

export const investmentsStatement = defineTool({
  name: "investments_statement",
  description:
    "Extrato da conta investimento desde a abertura: aportes, retiradas, liquidações de bolsa, compras e vendas, " +
    "corretagem, taxas, impostos, cupons e vencimentos, com o saldo depois de cada linha. `query` busca na " +
    "descrição (ex.: corretagem, IR, fee) e `totals` soma só o que passou no filtro. Traz também os lançamentos " +
    "futuros. Não usa a rede: lê o cache. Sem dados: rode `sync`.",
  readOnly: true,
  input: Type.Object({
    from: dayField("Data inicial (YYYY-MM-DD)"),
    to: dayField("Data final (YYYY-MM-DD)"),
    query: Type.Optional(Type.String({ description: "Texto na descrição, sem acento" })),
    direction: Type.Optional(Type.Union([Type.Literal("in"), Type.Literal("out")], { description: "in (entradas) ou out (saídas)" })),
    limit: limitField(1000, 50),
    offset: Type.Optional(Type.Integer({ minimum: 0, description: "Pular N itens (default 0)" })),
  }),
  run: (args, ctx) => {
    const statement = snapshot<InvestmentStatement>(ctx, "investment_statement");
    const future = ctx.cache().getSnapshot<FutureTransactions>("future");
    const all = statement.data.entries;
    const found = all.filter(
      (e) =>
        within(e.date, args.from, args.to) &&
        matches(args.query, e.description) &&
        (!args.direction || (args.direction === "in" ? (e.amountCents ?? 0) > 0 : (e.amountCents ?? 0) < 0)),
    );
    const offset = args.offset ?? 0;
    const line = (e: StatementLine) => ({ date: e.date, description: e.description, amount: brl(e.amountCents), balance: brl(e.balanceCents) ?? undefined });
    return compactObject({
      asOf: statement.capturedAt,
      balance: brl(statement.data.actualBalanceCents),
      available: brl(statement.data.availableCents),
      coverage: { from: all.at(-1)?.date ?? null, to: all[0]?.date ?? null, entries: all.length },
      totals: {
        in: brl(sum(found.map((e) => Math.max(e.amountCents ?? 0, 0)))),
        out: brl(sum(found.map((e) => Math.min(e.amountCents ?? 0, 0)))),
        count: found.length,
      },
      entries: found.slice(offset, offset + (args.limit ?? 50)).map(line),
      future: future ? { totalNextDays: brl(future.data.totalNextDaysCents), entries: future.data.entries.map(line) } : undefined,
    });
  },
});

export const investmentsTrades = defineTool({
  name: "investments_trades",
  description:
    "Histórico de compras, vendas, aplicações e resgates de todos os investimentos (bolsa, renda fixa, cripto, " +
    "fundos): data, liquidação, ativo, quantidade, preço, valor bruto, custos e valor líquido (o que saiu ou " +
    "entrou na conta), com totais e resumo por ativo. Pedido cancelado ou ainda não executado aparece com o " +
    "status e fica fora dos totais. Vencimentos e cupons estão em investments_earnings. Não usa a rede: lê o " +
    "cache. Sem dados: rode `sync`.",
  readOnly: true,
  input: Type.Object({
    from: dayField("Data inicial do negócio (YYYY-MM-DD)"),
    to: dayField("Data final do negócio (YYYY-MM-DD)"),
    asset: Type.Optional(Type.String({ description: "Ativo, produto ou emissor: ticker, BTC, LCA, renda fixa..." })),
    side: Type.Optional(Type.Union([Type.Literal("buy"), Type.Literal("sell")], { description: "buy (compra, aplicação) ou sell (venda, resgate)" })),
    limit: limitField(1000, 50),
    offset: Type.Optional(Type.Integer({ minimum: 0, description: "Pular N itens (default 0)" })),
  }),
  run: (args, ctx) => {
    const operations = snapshot<Trade[]>(ctx, "operations");
    const repo = ctx.cache();
    const found = listTrades(repo).filter(
      (t) =>
        within(t.date, args.from, args.to) &&
        (!args.side || t.side === args.side) &&
        matches(args.asset, t.asset, t.product, t.issuer),
    );
    const totals = (trades: Trade[]) => {
      const done = trades.filter((t) => t.done);
      const of = (side: Trade["side"]) => brl(sum(done.filter((t) => t.side === side).map((t) => t.netCents)));
      return { count: trades.length, bought: of("buy"), sold: of("sell"), costs: brl(sum(done.map((t) => t.costsCents))) };
    };
    const unmatched = unmatchedTradingDays(repo);
    const offset = args.offset ?? 0;
    return compactObject({
      asOf: operations.capturedAt,
      totals: totals(found),
      byAsset: [...Map.groupBy(found, (t) => t.asset)].map(([asset, trades]) => ({ asset, ...totals(trades) })),
      trades: found.slice(offset, offset + (args.limit ?? 50)).map((t) =>
        compactObject({
          date: t.date,
          settlementDate: t.settlementDate ?? undefined,
          operation: t.operation,
          product: t.product,
          asset: t.asset,
          issuer: t.issuer ?? undefined,
          maturityDate: t.maturityDate ?? undefined,
          quantity: t.quantity ?? undefined,
          unitPrice: t.unitPrice ?? undefined,
          gross: brl(t.grossCents),
          costs: brl(t.costsCents) ?? undefined,
          net: brl(t.netCents),
          status: t.status,
        }),
      ),
      warnings: unmatched.length
        ? unmatched.map((d) => `pregão de ${d.date}: o extrato liquidou ${brl(d.statementCents)} e os negócios lidos somam ${brl(d.tradesCents)}`)
        : undefined,
    });
  },
});

export const investmentsPerformance = defineTool({
  name: "investments_performance",
  description:
    "Evolução dos investimentos mês a mês: valor inicial, aportes e retiradas, ganho e valor final da carteira, e a " +
    "rentabilidade acumulada de cada classe. `asset_class` detalha uma classe por mês, em %, contra CDI e dólar; " +
    "`asset` mostra um ativo de bolsa (quantidade, preço médio, investido e valor) no fim de cada mês, ou dia a " +
    "dia com `daily`. A carteira completa de um mês passado está em investments_position com `month`. Não usa a " +
    "rede: lê o cache. Sem dados: rode `sync`.",
  readOnly: true,
  input: Type.Object({
    from: dayField("Data inicial (YYYY-MM-DD)"),
    to: dayField("Data final (YYYY-MM-DD)"),
    asset_class: Type.Optional(Type.String({ description: "Classe pelo código (RV, RF, CRY) ou pelo nome, sem acento" })),
    asset: Type.Optional(Type.String({ description: "Ticker de bolsa que esteve na carteira" })),
    daily: Type.Optional(Type.Boolean({ description: "Com `asset`: uma linha por dia em vez de por mês" })),
  }),
  run: (args, ctx) => {
    const repo = ctx.cache();
    const evolution = snapshot<PortfolioMonth[]>(ctx, "evolution");
    const inRange = <T extends { date: string }>(rows: T[]) => rows.filter((r) => within(r.date, args.from, args.to));
    if (args.asset) {
      const ticker = args.asset.trim().toUpperCase();
      const history = repo.getSnapshot<AssetDay[]>(`asset_history:${ticker}`);
      if (!history) {
        const known = repo.listSnapshotKinds("asset_history:").map((kind) => kind.slice("asset_history:".length));
        throw new Error(`Sem histórico de "${ticker}". Ativos de bolsa com histórico: ${known.join(", ") || "nenhum"}.`);
      }
      const days = inRange(history.data);
      const rows = args.daily ? days : days.filter((d, i) => d.date.slice(0, 7) !== days[i + 1]?.date.slice(0, 7));
      return {
        asOf: history.capturedAt,
        asset: ticker,
        history: rows.map((d) => ({ date: d.date, quantity: d.quantity, averagePrice: d.averagePrice, invested: brl(d.investedCents), value: brl(d.grossCents) })),
      };
    }
    const classes = (repo.getSnapshot<ClassReturn[]>("performance")?.data ?? []).filter(
      (c) => !args.asset_class || c.id.toLowerCase() === args.asset_class.toLowerCase() || matches(args.asset_class, c.name),
    );
    const months = inRange(evolution.data);
    return compactObject({
      asOf: evolution.capturedAt,
      totals: args.asset_class ? undefined : { contributions: brl(sum(months.map((m) => m.contributionsCents))), gain: brl(sum(months.map((m) => m.gainCents))) },
      months: args.asset_class
        ? undefined
        : months.map((m) => ({
            date: m.date,
            opening: brl(m.openingCents),
            moneyIn: brl(m.inCents),
            moneyOut: brl(m.outCents),
            gain: brl(m.gainCents),
            closing: brl(m.closingCents),
          })),
      classes: classes.map((c) =>
        compactObject({
          id: c.id,
          name: c.name,
          accumulatedPercent: percent(c.accumulatedPercent),
          accumulatedGain: brl(c.accumulatedGainCents),
          months: args.asset_class
            ? inRange(repo.getSnapshot<ClassMonth[]>(`class_performance:${c.id}`)?.data ?? []).map((m) => ({
                date: m.date,
                percent: percent(m.percent),
                gain: brl(m.gainCents),
                contributions: brl(m.contributionsCents),
                accumulatedPercent: percent(m.accumulatedPercent),
                benchmarks: Object.fromEntries(m.benchmarks.map((b) => [b.name, percent(b.percent)])),
              }))
            : undefined,
        }),
      ),
    });
  },
});

export const investmentsEarnings = defineTool({
  name: "investments_earnings",
  description:
    "Proventos dos investimentos, recebidos e previstos: dividendos, JCP, juros, cupons e amortizações, com data, " +
    "valor líquido, imposto e status. Amortização é a volta do principal, não ganho: por isso `totals` separa por " +
    "tipo e status. Não usa a rede: lê o cache. Sem dados: rode `sync`.",
  readOnly: true,
  input: Type.Object({
    from: dayField("Data inicial do pagamento (YYYY-MM-DD)"),
    to: dayField("Data final do pagamento (YYYY-MM-DD)"),
    asset: Type.Optional(Type.String({ description: "Ativo, nome ou emissor" })),
  }),
  run: (args, ctx) => {
    const earnings = snapshot<Earning[]>(ctx, "earnings");
    const found = earnings.data.filter((e) => within(e.paymentDate, args.from, args.to) && matches(args.asset, e.asset, e.name, e.issuer));
    return {
      asOf: earnings.capturedAt,
      totals: [...Map.groupBy(found, (e) => `${e.type}|${e.status}`).values()].map((rows) => ({
        type: rows[0]?.type,
        status: rows[0]?.status,
        count: rows.length,
        net: brl(sum(rows.map((e) => e.netCents))),
        incomeTax: brl(sum(rows.map((e) => e.incomeTaxCents))),
      })),
      earnings: found.map((e) =>
        compactObject({
          paymentDate: e.paymentDate,
          type: e.type,
          status: e.status,
          asset: e.asset,
          name: e.name ?? undefined,
          issuer: e.issuer ?? undefined,
          quantity: e.quantity ?? undefined,
          net: brl(e.netCents),
          incomeTax: brl(e.incomeTaxCents) || undefined,
          iof: brl(e.iofCents) || undefined,
        }),
      ),
    };
  },
});

export const openFinanceSummary = defineTool({
  name: "open_finance_summary",
  description:
    "Patrimônio agregado via Open Finance: investimentos e contas de OUTRAS instituições conectadas ao " +
    "BTG (nome, saldo, limite), totais e avisos de consentimento. Números de conta saem mascarados (só os " +
    "4 últimos dígitos). Não usa a rede: lê o cache. Sem dados: rode `sync`.",
  readOnly: true,
  input: Type.Object({}),
  run: (_args, ctx) => {
    const home = snapshot<Home>(ctx, "home");
    const { investments, banking } = home.data.openFinance;
    return compactObject({
      asOf: home.capturedAt,
      investments: investments
        ? {
            total: brl(investments.totalCents),
            institutions: investments.institutions.map((i) => ({ name: i.name, total: brl(i.totalCents) })),
          }
        : null,
      banking: banking
        ? {
            total: brl(banking.totalCents),
            otherInstitutions: brl(banking.otherInstitutionsCents),
            institutions: banking.institutions.map((i) => ({
              name: i.name,
              code: i.compeCode,
              accounts: i.accounts.map((a) => ({
                type: a.type,
                name: a.name,
                number: a.numberMasked,
                balance: brl(a.balanceCents),
                overdraftLimit: brl(a.overdraftLimitCents),
                balanceWithOverdraft: brl(a.balanceWithOverdraftCents),
              })),
            })),
            notices: banking.notices,
          }
        : null,
    });
  },
});
