import { ParseError } from "../../core/errors.js";
import type { AssetDay, ClassMonth, Earning, PortfolioMonth, Trade } from "../../domain/types.js";
import { parseBrl } from "../../domain/money.js";
import { type Json, arr, bool, cents, isoDay, num, obj, str } from "./json.js";

// The history side of the investments channel. Field meanings were checked against a live account:
//   operations   crypto: `valorOperacao` includes the fee on a purchase and not on a sale;
//                `quoteAmount` is the quantity and `unitPrice` the price without the fee
//   trade detail `montanteBruto` = quantity x price; `demaisCustos` = fees. Gross plus fees on a
//                purchase (minus on a sale) is, to the cent, what the statement settles
//   evolution    totalValue = value (opening) + netNewMoney + yield

const list = (json: unknown, what: string): Json[] => {
  if (!Array.isArray(json)) throw new ParseError(`${what}: esperava uma lista.`);
  return json.map(obj).filter((item) => item !== null);
};

/** Type codes of the operations API that put money into a product, and the ones that take it out. */
const BUY = new Set(["A", "M", "O", "W"]);
const SELL = new Set(["R", "V", "RF"]);
const side = (code: string | null): Trade["side"] => (code && BUY.has(code) ? "buy" : code && SELL.has(code) ? "sell" : null);

/** What the client pays on a purchase or receives on a sale. */
const net = (trade: Trade["side"], gross: number | null, costs: number | null): number | null =>
  gross === null ? null : gross + (trade === "sell" ? -1 : 1) * (costs ?? 0);

/** `operation-history/history/operations`: everything ordered through BTG, except the stock exchange. */
export function parseOperations(json: unknown): Trade[] {
  return list(json, "operation-history").flatMap((row) => {
    const operation = obj(row.operation) ?? {};
    const product = obj(row.productType) ?? {};
    // Transfers and boletos: they are in the statement, with the same detail.
    if (product.siglaTipoProduto === "C" || product.siglaTipoProduto === "PGB") return [];
    const type = obj(row.operationType) ?? {};
    const detail = obj(row.transactionType) ?? {};
    const status = obj(row.operationStatusClient) ?? {};
    const direction = side(str(type.siglaTipoOperacao));
    const amount = cents(operation.valorOperacao);
    const crypto = str(detail.currencyInitials) !== null;
    const costs = crypto ? parseBrl(str(detail.estimatedFee)) : null;
    const gross = crypto && direction === "buy" && amount !== null ? amount - (costs ?? 0) : amount;
    return [{
      id: `op:${num(operation.id) ?? str(operation.id) ?? "?"}`,
      date: isoDay(operation.dataOperacao),
      settlementDate: isoDay(operation.dataLiquidacao),
      side: direction,
      operation: str(type.nomeTipoOperacao) ?? "?",
      product: str(product.nomeTipoProduto) ?? "?",
      asset: str(detail.currencyInitialsMarket) ?? str(operation.nomeOperacao) ?? "?",
      issuer: str(detail.issuerName),
      maturityDate: isoDay(detail.dueDate),
      quantity: crypto ? num(detail.quoteAmount) : num(detail.quantity),
      unitPrice: num(detail.unitPrice),
      grossCents: gross,
      costsCents: costs,
      netCents: net(direction, gross, costs),
      status: str(status.descricaoOperacaoStatusCliente) ?? "?",
      done: status.codigoOperacaoStatusCliente === "P" || status.codigoOperacaoStatusCliente === "F",
    }];
  });
}

export type TradeDay = { date: string; settlementDate: string | null; quantityAfter: number | null };

/** `memoria-calculo/posicao/datas-detalhe`: the days the ticker was traded, newest first. */
export function parseTradeDays(json: unknown): TradeDay[] {
  return list(json, "datas-detalhe").flatMap((row) => {
    const date = isoDay(row.dataOperacao);
    return date && row.esOperacao === "S"
      ? [{ date, settlementDate: isoDay(row.dataLiquidacao), quantityAfter: num(row.quantidade) }]
      : [];
  });
}

/** `memoria-calculo/detalhe`: the ticker's trades of one day. */
export function parseTradesOn(json: unknown, ticker: string, date: string): Trade[] {
  return list(json, "memoria-calculo/detalhe").map((row, index) => {
    const code = str(row.codigoOcorrencia);
    const direction = code === "C" ? "buy" : code === "V" ? "sell" : null;
    const gross = cents(row.montanteBruto);
    const costs = cents(row.demaisCustos);
    return {
      id: `rv:${ticker}:${date}:${index}`,
      date,
      settlementDate: null,
      side: direction,
      operation: str(row.descricaoOcorrencia) ?? code ?? "?",
      product: "Renda Variável",
      asset: ticker,
      issuer: null,
      maturityDate: null,
      quantity: num(row.quantidade),
      unitPrice: num(row.valorExecucao),
      grossCents: gross,
      costsCents: costs,
      netCents: net(direction, gross, costs),
      status: "Realizada",
      done: true,
    };
  });
}

/** `v2/evolution/{ACCOUNT}/period/ACCUMULATED`, oldest first. The last month runs up to today. */
export function parseEvolution(json: unknown): PortfolioMonth[] {
  return list(json, "evolution")
    .flatMap((row) => {
      const date = isoDay(row.portfolioDate);
      if (!date) return [];
      return [{
        date,
        openingCents: cents(row.value),
        contributionsCents: cents(row.netNewMoney),
        inCents: cents(row.transactionIn),
        outCents: cents(row.transactionOut),
        gainCents: cents(row.yield),
        taxesCents: cents(row.taxesAndFees),
        closingCents: cents(row.totalValue),
      }];
    })
    .sort((a, b) => a.date.localeCompare(b.date));
}

export type ClassReturn = { id: string; name: string; accumulatedPercent: number | null; accumulatedGainCents: number | null };

/** `performance/market/period/ACCUMULATED`. */
export function parsePerformance(json: unknown): ClassReturn[] {
  return list(json, "performance/market").flatMap((row) => {
    const id = str(row.code);
    return id
      ? [{ id, name: str(row.name) ?? id, accumulatedPercent: num(row.accumulatedPercentValue), accumulatedGainCents: cents(row.accumulatedValue) }]
      : [];
  });
}

/** `performance/market/{CLASS}/period/ACCUMULATED`: here `value` is the return in % and `yield` the gain in reais. */
export function parseClassPerformance(json: unknown): ClassMonth[] {
  return list(json, "performance/market/{classe}")
    .flatMap((row) => {
      const date = isoDay(row.date);
      if (!date) return [];
      return [{
        date,
        percent: num(row.value),
        gainCents: cents(row.yield),
        contributionsCents: cents(row.nnm),
        accumulatedPercent: num(row.accumulatedValue),
        accumulatedGainCents: cents(row.accumulatedYield),
        benchmarks: arr(row.benchmarks).flatMap((entry) => {
          const benchmark = obj(entry);
          const name = str(benchmark?.name);
          return benchmark && name ? [{ name, percent: num(benchmark.value), accumulatedPercent: num(benchmark.accumulatedValue) }] : [];
        }),
      }];
    })
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** `earning-portal/earning-historic`: dividends, interest, coupons and amortizations, received and expected. */
export function parseEarnings(json: unknown): Earning[] {
  const root = obj(json);
  if (!root || !Array.isArray(root.values)) throw new ParseError("earning-historic sem values.");
  if ((num(root.totalPages) ?? 1) > 1) throw new ParseError(`earning-historic veio em ${num(root.totalPages)} páginas; esperava uma.`);
  return list(root.values, "earning-historic").map((row) => ({
    id: String(num(row.id) ?? str(row.id) ?? "?"),
    asset: str(row.asset) ?? "?",
    name: str(row.assetName),
    issuer: str(row.issuerName),
    assetType: str(row.assetTypeName),
    type: str(row.earningType) ?? "?",
    status: str(row.statusDescription) ?? "?",
    expected: bool(row.futureEarning),
    paymentDate: isoDay(row.paymentDate),
    quantity: num(row.quantity),
    netCents: cents(row.netValue),
    incomeTaxCents: cents(row.irPayed),
    iofCents: cents(row.iofPaid),
  }));
}

/** `performance-history/find`: the asset day by day, oldest first. */
export function parseAssetHistory(json: unknown): AssetDay[] {
  const root = obj(json);
  if (!root || !Array.isArray(root.data)) throw new ParseError("performance-history sem data.");
  return list(root.data, "performance-history")
    .flatMap((row) => {
      const date = isoDay(row.date);
      return date
        ? [{ date, quantity: num(row.quantity), averagePrice: num(row.averagePrice), grossCents: cents(row.grossBalance), investedCents: cents(row.appliedValue) }]
        : [];
    })
    .sort((a, b) => a.date.localeCompare(b.date));
}
