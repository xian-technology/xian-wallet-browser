import { fixed, NO_COMMAS } from "@xian-tech/client";
import {
  fixedUnits,
  minimumAmountOutV2,
  selectBestXianDexV2ExactInRoute,
} from "@xian-tech/dex";

import type {
  WalletDexSnapshot,
  WalletDexTokenInfo
} from "@xian-tech/wallet-core";

export const DEX_ROUTER = "con_dex";
export const DEFAULT_SLIPPAGE_BPS = 100;
export const DEFAULT_DEADLINE_MINUTES = 20;

export interface XianDatetime {
  __time__: [number, number, number, number, number, number, number];
}

export type DexQuote = NonNullable<ReturnType<typeof selectBestXianDexV2ExactInRoute>>;

export function runtimeFixedFromString(value: string): ReturnType<typeof fixed> | null {
  try {
    const amount = fixed(value.trim());
    return amount.__fixed__.startsWith("-") ? null : amount;
  } catch {
    return null;
  }
}

/** How to write an amount that cannot be read. */
export const amountHint = (value: string): string =>
  value.includes(",") ? NO_COMMAS : "Enter an amount like 1000 or 0.5.";

/** Why an amount cannot be read, or nothing while it is still being typed. */
export function amountError(value: string): string | null {
  return /[\d,]$/.test(value.trim()) && !runtimeFixedFromString(value) ? amountHint(value) : null;
}

export function buildDexQuote(
  snapshot: WalletDexSnapshot,
  fromToken: string,
  toToken: string,
  amountIn: string
): DexQuote | null {
  if (!snapshot.available || fromToken === toToken) return null;
  const precisions = new Map(snapshot.tokens.map(token => [token.contract, token.precision]));
  return selectBestXianDexV2ExactInRoute({
    pairs: snapshot.pairs.map(pair => ({
      ...pair,
      precision0: precisions.get(pair.token0),
      precision1: precisions.get(pair.token1),
    })),
    fromToken,
    toToken,
    amountIn,
    feeBps: snapshot.tradeFeeBps,
    maxHops: Math.max(1, snapshot.maxHops),
    feeOnTransferTokens: snapshot.tokens.filter((token) => token.feeOnTransfer).map((token) => token.contract),
  });
}

export function tokenByContract(
  snapshot: WalletDexSnapshot | null,
  contract: string
): WalletDexTokenInfo | null {
  return snapshot?.tokens.find((token) => token.contract === contract) ?? null;
}

export function sortedDexTokens(
  snapshot: WalletDexSnapshot | null
): WalletDexTokenInfo[] {
  if (!snapshot) {
    return [];
  }
  return [...snapshot.tokens].sort((a, b) => {
    if (a.contract === "currency") return -1;
    if (b.contract === "currency") return 1;
    return tokenSymbol(a).localeCompare(tokenSymbol(b));
  });
}

export function tokenSymbol(token: WalletDexTokenInfo | null | undefined): string {
  return token?.symbol?.trim() || token?.contract.slice(0, 8).toUpperCase() || "";
}

export function minReceived(quote: DexQuote, slippageBps: number): string {
  return minimumAmountOutV2(quote.amountOut, slippageBps, quote.outputPrecision);
}

export function blockedIntermediateToken(
  snapshot: WalletDexSnapshot,
  quote: DexQuote
): string | null {
  const intermediateTokens = quote.hops.slice(0, -1).map((hop) => hop.toToken);
  return (
    intermediateTokens.find(
      (contract) => tokenByContract(snapshot, contract)?.feeOnTransfer === true
    ) ?? null
  );
}

export function useSupportingFeeRoute(
  snapshot: WalletDexSnapshot,
  quote: DexQuote
): boolean {
  const first = quote.hops[0];
  const last = quote.hops[quote.hops.length - 1];
  if (!first || !last) {
    return false;
  }
  return (
    tokenByContract(snapshot, first.fromToken)?.feeOnTransfer === true ||
    tokenByContract(snapshot, last.toToken)?.feeOnTransfer === true
  );
}

export function deadlineFromNow(minutesFromNow: number): XianDatetime {
  const d = new Date(Date.now() + minutesFromNow * 60_000);
  return {
    __time__: [
      d.getUTCFullYear(),
      d.getUTCMonth() + 1,
      d.getUTCDate(),
      d.getUTCHours(),
      d.getUTCMinutes(),
      d.getUTCSeconds(),
      d.getUTCMilliseconds() * 1000
    ]
  };
}

/** Whether the token's balance is known and smaller than the amount. */
export function lacks(token: WalletDexTokenInfo, amount: string): boolean {
  return token.balance !== null && fixedUnits(token.balance) < fixedUnits(amount);
}

export interface TradeAction {
  label: string;
  attribute: "data-approve-trade" | "data-review-trade";
  ready: boolean;
}

/** The one thing the user can do next with the amount as it stands. */
export function tradeAction(
  snapshot: WalletDexSnapshot | null,
  from: WalletDexTokenInfo | null,
  quote: DexQuote | null,
  amount: string
): TradeAction {
  const review = (label: string, ready = false): TradeAction => ({ label, attribute: "data-review-trade", ready });
  if (sortedDexTokens(snapshot).length < 2) return review("Nothing to trade yet");
  const typed = runtimeFixedFromString(amount);
  if (!typed || typed.__fixed__ === "0") return review("Enter an amount");
  if (!snapshot || !quote || !from) return review("No route");
  if (lacks(from, quote.amountIn)) return review(`Not enough ${tokenSymbol(from)}`);
  if (blockedIntermediateToken(snapshot, quote)) return review("Route unavailable");
  if (fixedUnits(from.allowance) < fixedUnits(quote.amountIn)) {
    return { label: `Allow ${tokenSymbol(from)}`, attribute: "data-approve-trade", ready: true };
  }
  return review("Review", true);
}
