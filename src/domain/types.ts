import type { Holder, InvoiceStatus } from "./status.js";

// The structs the parsers produce and the cache stores. Money is integer cents;
// dates are ISO (YYYY-MM-DD); months are YYYY-MM. `null` means "the source did
// not provide it", never 0.

/** Checking account (conta corrente), from the investments home hub. */
export type AccountBalance = {
  balanceCents: number | null;
  balanceWithOverdraftCents: number | null;
  overdraftLimitCents: number | null;
  hasOverdraftLimit: boolean;
};

/**
 * Credit card summary from the home hub. The hub has no card id and, in
 * practice, `lastFourDigitis` comes null, so `cardId` is synthesised from the
 * card type and position; the banking screens carry the full card detail.
 */
export type CardSummary = {
  cardId: string;
  cardType: string | null;
  last4: string | null;
  availableCents: number | null;
  usedCents: number | null;
  /** available + used; null when the card is unlimited or a part is missing. */
  limitCents: number | null;
  invoiceCents: number | null;
  unlimited: boolean;
};

/** Investment account (conta investimento) balances and performance. */
export type InvestmentAccount = {
  consolidatedDate: string | null;
  totalCents: number | null;
  totalInvestedCents: number | null;
  accountBalanceCents: number | null;
  availableCents: number | null;
  blockedCents: number | null;
  transitCents: number | null;
  futureTransactionsCents: number | null;
  gainCents: number | null;
  /** Accumulated return as BTG reports it, in percent (its own basis). */
  accumulatedYieldPercent: number | null;
  performancePeriod: string | null;
  creditLimit: {
    availableCents: number | null;
    leverageCents: number | null;
    availableLeverageCents: number | null;
    blockedCents: number | null;
    balanceCents: number | null;
  } | null;
  remunerated: { enabled: boolean; valueCents: number | null } | null;
};

/** How a card timeline line reads on screen. */
export type CardTransactionKind =
  | "purchase"
  | "installment"
  | "international"
  | "cancelled"
  | "payment"
  | "other";

/**
 * One line of "Lançamentos na fatura". `amountCents` keeps the sign the app
 * shows: negative is a charge, positive is a credit (invoice payment, refund).
 * Installment purchases show their ORIGINAL purchase date.
 */
export type InvoiceTransaction = {
  invoiceMonth: string | null;
  position: number;
  date: string | null;
  merchant: string;
  description: string | null;
  amountCents: number | null;
  installmentN: number | null;
  installmentTotal: number | null;
  holder: Holder;
  holderName: string | null;
  kind: CardTransactionKind;
};

/** One column of the invoice chart. `label` is the month text exactly as shown, used to click it. */
export type InvoiceMonth = { month: string; status: InvoiceStatus; statusLabel: string; label: string };

export type HolderTotal = { holder: Holder; holderName: string | null; totalCents: number | null };

/** What the /cartoes screen shows for the invoice currently selected in it. */
export type CardsScreen = {
  invoice: {
    month: string | null;
    status: InvoiceStatus;
    statusLabel: string | null;
    totalCents: number | null;
  } | null;
  /** Invoice timeline (months and statuses); per-month totals live in the chart SVG, not the DOM. */
  months: InvoiceMonth[];
  /**
   * The month the transaction list and the per-holder totals belong to. Known
   * for sure only after the sync clicked that month (the chart label carries
   * `data-btg-selected`); otherwise the selected invoice header's month.
   */
  timelineMonth: string | null;
  /** True when `timelineMonth` came from a confirmed click, not the default view. */
  timelineConfirmed: boolean;
  holderTotals: HolderTotal[];
  transactions: InvoiceTransaction[];
  warnings: string[];
};

/** One page of the full invoice screen (`/cartoes/fatura-completa/{id}`). */
export type FullInvoicePage = {
  month: string | null;
  status: InvoiceStatus;
  statusLabel: string | null;
  dueDate: string | null;
  closingDate: string | null;
  /** "Valor da fatura": what the invoice charges, net of payments made before it closed. */
  totalCents: number | null;
  /** "Valor pago"; absent until something was paid. */
  paidCents: number | null;
  page: number | null;
  hasNextPage: boolean;
  /** Holder is always "desconhecido": this screen does not say whose card it was. */
  transactions: InvoiceTransaction[];
  warnings: string[];
};

/** One checking account statement line. Sign as shown: negative leaves the account. */
export type StatementEntry = {
  /** Stable across pages and syncs: hash of date, time, counterparty, amount, description, occurrence. */
  id: string;
  date: string | null;
  time: string | null;
  counterparty: string | null;
  category: string | null;
  description: string | null;
  amountCents: number | null;
};

export type ScheduledEntry = {
  date: string | null;
  counterparty: string | null;
  description: string | null;
  amountCents: number | null;
  /** "Pix agendado (4/90)" -> { n: 4, total: 90 }. */
  recurrence: { n: number; total: number } | null;
};

export type StatementScreen = {
  entries: StatementEntry[];
  dailyBalances: Array<{ date: string; balanceCents: number | null }>;
  scheduled: ScheduledEntry[];
  /** "1 - 10 de 57 itens"; null when the pager is not rendered. */
  page: { from: number; to: number; total: number } | null;
  warnings: string[];
};

/**
 * One holding, normalised across asset classes (equities/ETF, fixed income,
 * crypto, and any class BTG adds later). Totals are integer cents; unit prices
 * stay in reais, unrounded, because they are never summed and sub-cent
 * precision matters for them (crypto, average prices).
 */
export type Position = {
  assetClassId: string;
  assetClass: string;
  /** Where in the tree it came from: etf, acao, fii, bdr, renda_fixa, cripto... */
  kind: string;
  productId: string;
  name: string;
  description: string | null;
  quantity: number | null;
  averagePrice: number | null;
  marketPrice: number | null;
  grossValueCents: number | null;
  netValueCents: number | null;
  investedCents: number | null;
  gainCents: number | null;
  /** Return on the invested amount, in percent (verified: gain / invested x 100). */
  yieldPercent: number | null;
  issuer: string | null;
  /** Fixed income indexer as shown, e.g. "110% CDI". */
  indexer: string | null;
  maturityDate: string | null;
  incomeTaxCents: number | null;
  iofCents: number | null;
};

export type AssetClassSummary = {
  id: string;
  name: string;
  valueCents: number | null;
  gainCents: number | null;
  accumulatedYieldPercent: number | null;
  positionCount: number;
};

export type Allocation = {
  account: string | null;
  positionDate: string | null;
  totalCents: number | null;
  classes: AssetClassSummary[];
  positions: Position[];
  /** Identity checks that failed (sum of positions vs class value, classes vs total). */
  warnings: string[];
};

/** A statement/future line. `raw` keeps it whole: the shape of a future line is not confirmed yet. */
export type StatementLine = {
  date: string | null;
  description: string | null;
  amountCents: number | null;
  /** Balance of the account right after this line. */
  balanceCents: number | null;
  raw: unknown;
};

/** A purchase, sale, application or redemption. */
export type Trade = {
  id: string;
  date: string | null;
  settlementDate: string | null;
  /** Null for what is neither (a conversion, a corporate event). */
  side: "buy" | "sell" | null;
  /** The bank's word for it: Compra, Venda, Aplicação, Resgate... */
  operation: string;
  product: string;
  asset: string;
  issuer: string | null;
  maturityDate: string | null;
  quantity: number | null;
  unitPrice: number | null;
  /** Quantity x price. */
  grossCents: number | null;
  costsCents: number | null;
  /** What left the account on a purchase or came in on a sale: gross with the costs applied. */
  netCents: number | null;
  status: string;
  /** False for a request that was not (or not yet) carried out. */
  done: boolean;
};

export type PortfolioMonth = {
  /** Last day covered: the end of the month, or today. */
  date: string;
  openingCents: number | null;
  /** Money in minus money out. */
  contributionsCents: number | null;
  inCents: number | null;
  outCents: number | null;
  gainCents: number | null;
  taxesCents: number | null;
  closingCents: number | null;
};

export type ClassMonth = {
  date: string;
  percent: number | null;
  gainCents: number | null;
  contributionsCents: number | null;
  accumulatedPercent: number | null;
  accumulatedGainCents: number | null;
  benchmarks: Array<{ name: string; percent: number | null; accumulatedPercent: number | null }>;
};

export type Earning = {
  id: string;
  asset: string;
  name: string | null;
  issuer: string | null;
  assetType: string | null;
  /** Dividendo, JCP, Cupom, Amortização (principal coming back, not income)... */
  type: string;
  status: string;
  expected: boolean;
  paymentDate: string | null;
  quantity: number | null;
  netCents: number | null;
  incomeTaxCents: number | null;
  iofCents: number | null;
};

export type AssetDay = {
  date: string;
  quantity: number | null;
  averagePrice: number | null;
  grossCents: number | null;
  investedCents: number | null;
};

export type InvestmentStatement = {
  requestDate: string | null;
  previousBalanceCents: number | null;
  actualBalanceCents: number | null;
  totalCreditCents: number | null;
  totalDebitCents: number | null;
  availableCents: number | null;
  entries: StatementLine[];
};

export type FutureTransactions = {
  totalNextDaysCents: number | null;
  entries: StatementLine[];
};

export type OpenFinanceAccount = {
  type: string | null;
  name: string | null;
  /** Only the last 4 digits; the full number never leaves the parser. */
  numberMasked: string | null;
  balanceCents: number | null;
  overdraftLimitCents: number | null;
  balanceWithOverdraftCents: number | null;
};

export type OpenFinanceSummary = {
  investments: {
    totalCents: number | null;
    institutions: Array<{ name: string; totalCents: number | null }>;
  } | null;
  banking: {
    totalCents: number | null;
    otherInstitutionsCents: number | null;
    institutions: Array<{ name: string; compeCode: string | null; accounts: OpenFinanceAccount[] }>;
    /** Connection notices BTG shows (e.g. a consent that needs renewal). */
    notices: string[];
  } | null;
};
