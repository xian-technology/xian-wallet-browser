import { describe, expect, it } from "vitest";
import type { WalletDexSnapshot, WalletDexTokenInfo } from "@xian-tech/wallet-core";

import {
  buildDexQuote,
  minReceived,
  runtimeFixedFromString,
  amountError,
  sortedDexTokens,
  tokenSymbol,
  tradeAction
} from "./dex";

function snapshot(): WalletDexSnapshot {
  return {
    available: true,
    contract: "con_dex",
    pairsContract: "con_pairs",
    tradeFeeBps: 30,
    maxHops: 3,
    pairs: [
      {
        id: 1,
        token0: "currency",
        token1: "con_mid",
        reserve0: "1000",
        reserve1: "1000",
        totalSupply: "1000",
        blockTimestampLast: null,
        creationTime: null
      },
      {
        id: 2,
        token0: "con_mid",
        token1: "con_out",
        reserve0: "1000",
        reserve1: "1000",
        totalSupply: "1000",
        blockTimestampLast: null,
        creationTime: null
      },
      {
        id: 3,
        token0: "currency",
        token1: "con_out",
        reserve0: "1000",
        reserve1: "100",
        totalSupply: "100",
        blockTimestampLast: null,
        creationTime: null
      }
    ],
    tokens: [
      {
        contract: "con_out",
        name: "Output",
        symbol: "OUT",
        logoUrl: null,
        logoSvg: null,
        precision: 8,
        balance: "0",
        allowance: "0",
        feeOnTransfer: false
      },
      {
        contract: "currency",
        name: "Xian",
        symbol: "XIAN",
        logoUrl: null,
        logoSvg: null,
        precision: 8,
        balance: "10",
        allowance: "10",
        feeOnTransfer: false
      }
    ]
  };
}

describe("the button under a swap", () => {
  const action = (amount: string, change: Partial<WalletDexTokenInfo> = {}, to = "con_out") => {
    const market = snapshot();
    const from = { ...market.tokens[1]!, ...change };
    return tradeAction(market, from, Number(amount) ? buildDexQuote(market, "currency", to, amount) : null, amount);
  };

  it("says the next thing to do with the amount", () => {
    expect(action("5")).toMatchObject({ label: "Review", attribute: "data-review-trade", ready: true });
    expect(action("5", { allowance: "4" })).toMatchObject({ label: "Allow XIAN", attribute: "data-approve-trade", ready: true });
    expect(action("11")).toMatchObject({ label: "Not enough XIAN", ready: false });
    expect(action("11", { balance: null, allowance: "20" })).toMatchObject({ label: "Review", ready: true });
  });

  it("asks for an amount only while there is none", () => {
    expect(action("").label).toBe("Enter an amount");
    expect(action("0").label).toBe("Enter an amount");
    expect(action("5", {}, "con_far")).toMatchObject({ label: "No route", ready: false });
    expect(tradeAction({ ...snapshot(), tokens: [] }, null, null, "5").label).toBe("Nothing to trade yet");
  });
});

describe("popup DEX helpers", () => {
  it("selects the best route across direct and multi-hop pools", () => {
    const quote = buildDexQuote(snapshot(), "currency", "con_out", "10");

    expect(quote?.path).toEqual([1, 2]);
    expect(Number(quote?.amountOut)).toBeGreaterThan(9);
    expect(Number(minReceived(quote!, 100))).toBeCloseTo(Number(quote!.amountOut) * 0.99);
  });

  it("leaves a token that takes a fee on transfers out of the middle of a route", () => {
    const market = snapshot();
    market.tokens = [...market.tokens, { ...market.tokens[0]!, contract: "con_mid", feeOnTransfer: true }];
    expect(buildDexQuote(market, "currency", "con_out", "10")?.path).toEqual([3]);
    expect(buildDexQuote(market, "currency", "con_mid", "10")?.path).toEqual([1]);
  });

  it("sorts currency first and falls back to contract symbols", () => {
    const tokens = sortedDexTokens(snapshot());

    expect(tokens[0]?.contract).toBe("currency");
    expect(tokenSymbol(tokens[1])).toBe("OUT");
  });

  it("preserves all 30 decimal places and rejects unrepresentable amounts", () => {
    const exact = "9007199254740993.000000000000000000000000000001";
    expect(runtimeFixedFromString(exact)).toEqual({ __fixed__: exact });
    expect(runtimeFixedFromString("1e-31")).toBeNull();
    expect(runtimeFixedFromString("1,000")).toBeNull();
    expect(runtimeFixedFromString("1,5")).toBeNull();
    expect(runtimeFixedFromString(" 1.5 ")).toEqual({ __fixed__: "1.5" });
    expect(runtimeFixedFromString("0.0000000000000000000000000000001")).toBeNull();
  });

  it("explains an amount it cannot read, but not one still being typed", () => {
    expect(["1.2.3", "-5"].map(amountError)).toEqual(Array(2).fill("Enter an amount like 1000 or 0.5."));
    expect(["1,000", "0,5", "1,"].map(amountError)).toEqual(Array(3).fill("Use a point for decimals, like 1.5, and no commas."));
    expect(["", "0.", "5.", "0.5", "0", "1000"].map(amountError)).toEqual(Array(6).fill(null));
  });
});
