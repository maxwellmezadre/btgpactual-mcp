// The investments channel endpoints the bridge replays. Centralised so the raw
// allowlist, the sync and the tools all agree on one spelling. {ACCOUNT} is the
// investment account number discovered at warm-up (or BTG_ACCOUNT).

export const INVESTMENTS_PREFIX = "/investments/api/";

export const HOME = "/investments/api/statement-position/home";
export const BALANCE_SUMMARY = "/investments/api/statement-position/summary/balance";
export const BALANCE_DETAIL = "/investments/api/statement-position/balance/detail";
export const FUTURE = "/investments/api/statement-position/v2/future-transactions?period=dia";

export const allocationSummary = (account: string): string =>
  `/investments/api/statement-position/allocation/${account}/type/MARKET/summary`;

/** The whole history of the investment account: ten years answer as fast as thirty days. */
export const ACCOUNT_STATEMENT = "/investments/api/account-statement/period/3650/history/grouped";

/** The portfolio as it was at the end of `day` (YYYY-MM-DD). */
export const positionOn = (account: string, day: string): string => `${allocationSummary(account)}/${day}`;

/** Month by month: opening value, money in and out, result, closing value. */
export const evolution = (account: string): string =>
  `/investments/api/statement-position/v2/evolution/${account}/period/ACCUMULATED`;

/** Accumulated return of each asset class since the first day; lists the class codes. */
export const PERFORMANCE = "/investments/api/performance/market/period/ACCUMULATED";
export const classPerformance = (code: string): string =>
  `/investments/api/performance/market/${encodeURIComponent(code)}/period/ACCUMULATED`;

const CAPITAL_GAIN = "/investments/medium/capital-gain/memoria-calculo";
/** Every day the ticker was traded, up to `day`. */
export const tradeDays = (account: string, ticker: string, day: string): string =>
  `${CAPITAL_GAIN}/posicao/datas-detalhe/conta/${account}/ativo/${encodeURIComponent(ticker)}/data/${day}`;
/** What was bought and sold of the ticker on `day`: quantity, price, costs. */
export const tradesOn = (account: string, ticker: string, day: string): string =>
  `${CAPITAL_GAIN}/detalhe/conta/${account}/ativo/${encodeURIComponent(ticker)}/data-operacao/${day}`;

// Three reports take their filter in a POST body. They only read.
export const OPERATIONS = "/investments/api/operation-history/history/operations";
export const ASSET_HISTORY = "/investments/medium/capital-gain-performance/v1/performance-history/find?showMovementData=true";
export const earningsHistory = (account: string): string =>
  `/investments/medium/earning/earning-portal/earning-historic/${account}`;

/**
 * The bridge refuses a POST to anything else. The neighbours of these paths write: the operations API
 * also cancels orders, and the capital-gain one changes the average price.
 */
export const isReadPost = (path: string): boolean =>
  path === OPERATIONS || path === ASSET_HISTORY || /^\/investments\/medium\/earning\/earning-portal\/earning-historic\/\d+$/.test(path);
