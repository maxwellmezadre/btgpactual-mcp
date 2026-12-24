import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserClient } from "../src/browser/client.js";
import { openCache } from "../src/cache/db.js";
import { loadConfig } from "../src/config.js";
import { createContext } from "../src/context.js";
import { createMemorySessionStore } from "../src/session/store.js";
import { silentLogger } from "./helpers.js";

// A context over an in-memory cache and a fake BTG client that serves the
// synthetic fixtures, so sync and every read tool run with no browser.

const fixture = (path: string) => readFileSync(join(import.meta.dir, "fixtures", path), "utf8");
const A = "/investments/api";
const GAIN = "/investments/medium/capital-gain/memoria-calculo";
const month = (portfolioDate: string, value: number, netNewMoney: number, gain: number) => ({
  portfolioDate, value, netNewMoney, transactionIn: netNewMoney, transactionOut: 0, yield: gain, taxesAndFees: 0, totalValue: value + netNewMoney + gain,
});
/** The portfolio of a past day, as the bank answers it: equities without cost, fixed income with the gain of today. */
export const pastPosition = (day: string, tickers: string[] = ["ETFA11"]) => ({
  accountNumber: "000000001", positionDate: day, totalAmmount: 2400,
  summary: [
    { id: "RV", name: "Renda Variável", positionValue: 950, assets: { equity: { equityETF: { equityStockPositions: tickers.map((ticker) => ({ ticker, quantity: 10, averagePrice: 0, marketPrice: 95, grossValue: 950 / tickers.length, investedValue: 0, gain: 0 })) } } } },
    { id: "RF", name: "Renda Fixa", positionValue: 1450, assets: { fixedIncomes: [{ ticker: "CDB EXEMPLO", quantity: 1, grossValue: 1450, totalInitialInvestment: 1400, accumulatedGain: 100 }] } },
  ],
});
/** Synthetic, in the shapes of the real answers. Statement and trades agree: one purchase of 29.90 plus 0.10 of costs. */
const INVESTMENT_HISTORY: Record<string, string> = Object.fromEntries(
  Object.entries({
    [`${A}/performance/market/period/ACCUMULATED`]: [{ name: "Renda Variável", code: "RV", accumulatedPercentValue: 12.5, accumulatedValue: 150 }],
    [`${A}/performance/market/RV/period/ACCUMULATED`]: [
      { date: "2026-09-30T00:00:00", value: 1.234, yield: 10, nnm: 0, accumulatedValue: 12.5, accumulatedYield: 150, benchmarks: [{ name: "CDI", value: 0.9, accumulatedValue: 9 }] },
      { date: "2026-08-31T00:00:00", value: 2, yield: 20, nnm: 100, accumulatedValue: 11, accumulatedYield: 140, benchmarks: [] },
    ],
    [`${A}/operation-history/history/operations`]: [
      { operation: { id: 1, nomeOperacao: "Bitcoin", dataOperacao: "2026-09-10T00:00:00", dataLiquidacao: "2026-09-10T00:00:00", valorOperacao: 101 }, operationType: { nomeTipoOperacao: "Compra", siglaTipoOperacao: "O" }, productType: { nomeTipoProduto: "Criptoativos", siglaTipoProduto: "CR" }, operationStatusClient: { codigoOperacaoStatusCliente: "P", descricaoOperacaoStatusCliente: "Realizada" }, transactionType: { currencyInitials: "XBT", currencyInitialsMarket: "BTC", quoteAmount: 0.001, unitPrice: 100000, estimatedFee: "R$ 1,00" } },
      { operation: { id: 2, nomeOperacao: "Bitcoin", dataOperacao: "2026-09-12T00:00:00", dataLiquidacao: "2026-09-12T00:00:00", valorOperacao: 50 }, operationType: { nomeTipoOperacao: "Venda", siglaTipoOperacao: "V" }, productType: { nomeTipoProduto: "Criptoativos", siglaTipoProduto: "CR" }, operationStatusClient: { codigoOperacaoStatusCliente: "P", descricaoOperacaoStatusCliente: "Realizada" }, transactionType: { currencyInitials: "XBT", currencyInitialsMarket: "BTC", quoteAmount: 0.0005, unitPrice: 100000, estimatedFee: "R$ 0,50" } },
      { operation: { id: 3, nomeOperacao: "CDB EXEMPLO", dataOperacao: "2026-07-01T00:00:00", dataLiquidacao: null, valorOperacao: 1400 }, operationType: { nomeTipoOperacao: "Aplicação", siglaTipoOperacao: "A" }, productType: { nomeTipoProduto: "Renda Fixa", siglaTipoProduto: "RF" }, operationStatusClient: { codigoOperacaoStatusCliente: "P", descricaoOperacaoStatusCliente: "Realizada" }, transactionType: { issuerName: "BANCO EXEMPLO", dueDate: "2028-05-02T00:00:00" } },
      { operation: { id: 4, nomeOperacao: "CDB EXEMPLO", dataOperacao: "2026-07-02T00:00:00", dataLiquidacao: null, valorOperacao: 9999 }, operationType: { nomeTipoOperacao: "Aplicação", siglaTipoOperacao: "A" }, productType: { nomeTipoProduto: "Renda Fixa", siglaTipoProduto: "RF" }, operationStatusClient: { codigoOperacaoStatusCliente: "C", descricaoOperacaoStatusCliente: "Cancelada" }, transactionType: {} },
      { operation: { id: 5, nomeOperacao: "TED PESSOA EXEMPLO", dataOperacao: "2026-07-03T00:00:00", valorOperacao: 10 }, operationType: { nomeTipoOperacao: "TED", siglaTipoOperacao: "T" }, productType: { nomeTipoProduto: "Conta Corrente", siglaTipoProduto: "C" }, operationStatusClient: {}, transactionType: {} },
    ],
    "/investments/medium/earning/earning-portal/earning-historic/000000001": {
      total: 2, totalPages: 1,
      values: [
        { id: 11, asset: "CDB0000001", assetName: "CDB | 110%", issuerName: "BANCO EXEMPLO", assetTypeName: "CDB", earningType: "Amortização", statusDescription: "Previsto", futureEarning: true, paymentDate: "2028-05-02T00:00:00", quantity: 1, netValue: 1400, irPayed: 0, iofPaid: 0 },
        { id: 12, asset: "ETFA11", assetName: "ETF EXEMPLO A", issuerName: null, assetTypeName: "ETF", earningType: "Dividendo", statusDescription: "Confirmado", futureEarning: false, paymentDate: "2026-09-15T00:00:00", quantity: 10, netValue: 8.5, irPayed: 1.5, iofPaid: 0 },
      ],
    },
    [`${A}/statement-position/v2/evolution/000000001/period/ACCUMULATED`]: [
      month("2026-10-02T00:00:00", 3400, 0, 100.5), month("2026-09-30T00:00:00", 2400, 900, 100), month("2026-08-31T00:00:00", 0, 2300, 100),
    ],
    [`${A}/statement-position/allocation/000000001/type/MARKET/summary/2026-08-31`]: pastPosition("2026-08-31"),
    [`${A}/statement-position/allocation/000000001/type/MARKET/summary/2026-09-30`]: pastPosition("2026-09-30"),
    [`${GAIN}/posicao/datas-detalhe/conta/000000001/ativo/ETFA11/data/2026-10-02`]: [{ dataOperacao: "2026-01-08T00:00:00", dataLiquidacao: "2026-01-12T00:00:00", quantidade: 10, precoMedio: 90, esOperacao: "S" }],
    [`${GAIN}/posicao/datas-detalhe/conta/000000001/ativo/ETFB11/data/2026-10-02`]: [],
    [`${GAIN}/detalhe/conta/000000001/ativo/ETFA11/data-operacao/2026-01-08`]: [{ codigoOcorrencia: "C", descricaoOcorrencia: "Compra", quantidade: 10, valorExecucao: 2.99, montanteBruto: 29.9, montanteLiquido: 0, demaisCustos: 0.1 }],
    "/investments/medium/capital-gain-performance/v1/performance-history/find?showMovementData=true": {
      data: [
        { date: "2026-08-28", quantity: 10, averagePrice: 90, grossBalance: 940, appliedValue: 900 },
        { date: "2026-08-31", quantity: 10, averagePrice: 90, grossBalance: 950, appliedValue: 900 },
        { date: "2026-09-30", quantity: 10, averagePrice: 90, grossBalance: 950, appliedValue: 900 },
      ],
    },
  }).map(([path, json]) => [path, JSON.stringify(json)]),
);
const JSON_BY_PATH: Record<string, string> = {
  "/investments/api/statement-position/home": fixture("investments/home.json"),
  "/investments/api/statement-position/balance/detail": JSON.stringify({ availableBalance: 10, balanceCC: 10, blockedCC: 0, blockedJd: 0, totalBlocked: 0, warrantyMargin: 0, creditEnabled: false }),
  "/investments/api/statement-position/allocation/000000001/type/MARKET/summary": fixture("investments/allocation.json"),
  "/investments/api/account-statement/period/3650/history/grouped": fixture("investments/statement.json"),
  ...INVESTMENT_HISTORY,
  "/investments/api/statement-position/v2/future-transactions?period=dia": JSON.stringify({ totalAmountNextDays: 0, currentDate: null, futureTransactions: [] }),
};
export const HTML_BY_ROUTE: Record<string, string> = {
  "/cartoes": fixture("banking/cartoes.html"),
  "/conta-corrente": fixture("banking/conta-corrente.html"),
};

type Calls = { api: string[]; render: string[]; interact: string[] };

const MONTH_NAMES = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];
/** The id the fake app gives the closed invoice (2026-10); ids are consecutive per month. */
export const ANCHOR_ID = 1000;
const ANCHOR_INDEX = 2026 * 12 + 9;

/** The full invoice page for `month`, from the August fixture; Oct is closed, Nov open, the rest paid. */
export function fullInvoiceHtml(month: string, opts: { nextPage?: boolean } = {}): string {
  const name = MONTH_NAMES[Number(month.slice(5, 7)) - 1] as string;
  const status = month === "2026-10" ? "Fechada" : month === "2026-11" ? "Em aberto" : "Pago";
  let html = fixture("banking/fatura-completa.html")
    .replaceAll("Agosto", name)
    .replace("Fatura de " + name + " 2026", `Fatura de ${name} ${month.slice(0, 4)}`)
    .replace(" Pago ", ` ${status} `);
  if (status !== "Pago") {
    // Nothing paid yet: no "Valor pago" column. The closed one charges what /cartoes shows.
    html = html.replace(/<div class="invoice-details__divider invoice-details__amount-divider">[\s\S]*?<\/strong><\/div><\/div>\s*<\/div>/, "</div>");
    if (month === "2026-10") html = html.replace("R$ 1.234,56", "R$ 250,00");
  }
  // The closed month's full page lists the timeline's international line, in reais.
  if (month === "2026-10") html = html.replaceAll("Servidor Exemplo", "LOJA EPSILON").replace("20/07/2026", "29/12/2025");
  if (opts.nextPage) {
    html = html.replace(
      'data-testid="pagination-next-button" class="orq-pagination__list-item orq-pagination__list-item--disabled"',
      'data-testid="pagination-next-button" class="orq-pagination__list-item"',
    );
  }
  return html;
}

/** The picker searched for 2026: from `first` (in 2026) up to December. */
function pickerHtml(first: string): string {
  const titles = MONTH_NAMES.map((name, i) => [`2026-${String(i + 1).padStart(2, "0")}`, `${name} 2026`])
    .filter(([month]) => (month as string) >= first)
    .reverse()
    .map(([, title]) => `<span class="orq-dropdown-list__title">${title}</span>`);
  return `<orq-droplist>${titles.join("")}</orq-droplist>`;
}

const monthForId = (id: number) => {
  const index = ANCHOR_INDEX + id - ANCHOR_ID;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
};

/** The cards screen after clicking `label`: that label marked; only "Out" has lines. */
export function cardsAfterClick(label: string, mark = label): string {
  let html = (HTML_BY_ROUTE["/cartoes"] as string).replace(
    `<span><div><span>${mark}</span>`,
    `<span data-btg-selected="true"><div><span>${mark}</span>`,
  );
  if (label !== "Out") {
    html = html.replace(
      /<div class="timeline-container">[\s\S]*?<\/div>\s*<\/section><\/app-timeline-card>/,
      '<div class="timeline-container"></div></section></app-timeline-card>',
    );
  }
  return html;
}

/** Page 1 claims 6 items; page 2 brings the 2 rows that were missing. */
export function statementPages(): { first: string; second: string } {
  const base = HTML_BY_ROUTE["/conta-corrente"] as string;
  const first = base.replace("1 - 4 de 4 itens", "1 - 4 de 6 itens");
  const second = base
    .replace("1 - 4 de 4 itens", "5 - 6 de 6 itens")
    .replace(/LOJA OMEGA/g, "LOJA SIGMA")
    .replace(/- R\$ 25,50/g, "- R$ 7,00")
    .replace("Pix recebido", "Pix devolvido")
    .replace("Pix enviado via assistente virtual no WhatsApp", "Pagamento de boleto");
  return { first, second };
}

export type FakeOptions = {
  /** Serve a two-page statement. */
  statementPages?: 1 | 2;
  /** While `value` is true, the statement's next page fails to load. */
  statementStops?: { value: boolean };
  /** Click on month X but the screen confirms month Y. */
  wrongMonth?: Record<string, string>;
  /** Full invoice ids that are NOT consecutive: id N shows month(N) shifted by this. */
  fullIdShift?: number;
  /** The closed invoice's full page has a second page. */
  fullPages?: 1 | 2;
  /** Investments answers that replace or add to the default ones, by path. */
  json?: Record<string, unknown>;
  /** Oldest invoice the picker lists (2026 only). Default: the chart's first month, so no history lines. */
  firstMonth?: string;
};

function fakeClient(calls: Calls, over: Partial<BrowserClient> = {}, opts: FakeOptions = {}): BrowserClient {
  const answer = async (path: string) => {
    calls.api.push(path);
    const body = opts.json && path in opts.json ? JSON.stringify(opts.json[path]) : JSON_BY_PATH[path];
    if (!body) throw new Error(`unexpected ${path}`);
    return { status: 200, url: path, body };
  };
  return {
    apiGet: answer,
    apiPost: answer,
    render: async (path) => {
      calls.render.push(path);
      const full = /^\/cartoes\/fatura-completa\/(\d+)$/.exec(path);
      if (full) return { url: path, title: "", html: fullInvoiceHtml(monthForId(Number(full[1]) + (opts.fullIdShift ?? 0))) };
      if (path === "/conta-corrente" && opts.statementPages === 2) return { url: path, title: "", html: statementPages().first };
      return { url: path, title: "", html: HTML_BY_ROUTE[path] ?? "" };
    },
    keepAlive: async () => {},
    interact: async (options) => {
      calls.interact.push(options.label);
      const month = /^a fatura de (.+)$/.exec(options.label)?.[1];
      if (month) return { url: "/cartoes", title: "", html: cardsAfterClick(month, opts.wrongMonth?.[month] ?? month) };
      if (options.label === "a próxima página do extrato") {
        if (opts.statementStops?.value) throw new Error("a página não carregou");
        return { url: "/conta-corrente", title: "", html: statementPages().second };
      }
      const url = `/cartoes/fatura-completa/${ANCHOR_ID}`;
      if (options.label === "a fatura completa") return { url, title: "", html: fullInvoiceHtml("2026-10", { nextPage: opts.fullPages === 2 }) };
      if (options.label === "a próxima página da fatura") return { url, title: "", html: fullInvoiceHtml("2026-10").replace("Padaria Exemplo", "Padaria Segunda Pagina") };
      if (options.label === "o seletor de faturas") return { url, title: "", html: "" };
      if (options.label === "a busca de faturas de 2026") return { url, title: "", html: pickerHtml(opts.firstMonth ?? "2026-09") };
      if (options.label.startsWith("a busca de faturas de")) return { url, title: "", html: "" };
      throw new Error(`unexpected interact ${options.label}`);
    },
    account: () => "000000001",
    running: () => false,
    state: () => ({ tripped: false, calls: 0, lastCallAt: null }),
    cooldownUntil: () => null,
    close: async () => {},
    ...over,
  };
}

export function wireSync(over: Partial<BrowserClient> = {}, opts: FakeOptions = {}) {
  const calls: Calls = { api: [], render: [], interact: [] };
  const exportDir = mkdtempSync(join(tmpdir(), "btg-export-"));
  const ctx = createContext(loadConfig({ BTG_CONFIG_DIR: "/tmp/btg-sync-test", BTG_EXPORT_DIR: exportDir }), {
    db: openCache(":memory:"),
    session: createMemorySessionStore(null),
    log: silentLogger(),
    now: () => Date.UTC(2026, 9, 2, 12),
    client: fakeClient(calls, over, opts),
  });
  return { ctx, calls, exportDir };
}

