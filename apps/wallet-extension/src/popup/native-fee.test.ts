import { describe, expect, it, vi } from "vitest";

import { MaxAmount, estimateSpend, nativeSpendShortfall, nativeShortfallMessage } from "./native-fee";

const paid = (rate: number, maxTxChi = 200_000) => ({ txFeeMode: "paid_metered", chiRate: String(rate), maxTxChi } as const);
const free = { ...paid(500), txFeeMode: "free_metered" } as const;

// Execution first reserves the fee (chi / rate XIAN) from the balance; the
// call then spends from what is left.
describe("nativeSpendShortfall", () => {
  it("lets a free network spend the full balance even at the chain cap", () => {
    expect(nativeSpendShortfall({ amount: "12", balance: "12", chi: free.maxTxChi, feePolicy: free })).toBeNull();
    expect(nativeSpendShortfall({ amount: "13", balance: "12", chi: 5, feePolicy: free })).toEqual({ fee: "0", max: "12" });
  });

  it("never adds headroom above the network cap", () => {
    expect(nativeSpendShortfall({ amount: "10", balance: "10", chi: 101, feePolicy: paid(100, 101) }))
      .toEqual({ fee: "1.01", max: "8.99" });
  });

  it("accepts a spend that leaves exactly the fee", () => {
    // 254 chi at 20 chi per XIAN = 12.7 XIAN.
    expect(nativeSpendShortfall({ balance: "100", amount: "87.3", chi: 254, feePolicy: paid(20) })).toBeNull();
  });

  it("refuses a spend one unit above the fee-free rest, with the fee and the most it can spend", () => {
    expect(
      nativeSpendShortfall({ balance: "100", amount: "87.300000000000000000000000000001", chi: 254, feePolicy: paid(20) })
    ).toEqual({ fee: "12.7", max: "87.25" });
  });

  it("refuses the whole balance (MAX), suggesting it minus the fee and one chi of headroom", () => {
    expect(nativeSpendShortfall({ balance: "100", amount: "100", chi: 255, feePolicy: paid(20) })).toEqual({
      fee: "12.75",
      max: "87.2"
    });
  });

  it("compares a fee that does not terminate exactly", () => {
    // 254 / 7 = 36.285714...; the fit is decided without rounding.
    expect(nativeSpendShortfall({ balance: "100", amount: "63.714285714285714285714285714285", chi: 254, feePolicy: paid(7) })).toBeNull();
    expect(
      nativeSpendShortfall({ balance: "100", amount: "63.714285714285714285714285714286", chi: 254, feePolicy: paid(7) })
    ).toEqual({ fee: "36.285714285714285714285714285715", max: "63.57142857" });
  });

  it("judges a call that uses no chi by its amount alone", () => {
    expect(nativeSpendShortfall({ balance: "1", amount: "1", chi: 0, feePolicy: paid(20) })).toBeNull();
    expect(nativeSpendShortfall({ balance: "1", amount: "2", chi: 0, feePolicy: paid(20) })).toEqual({ fee: "0", max: "0.95" });
  });

  it("suggests nothing to spend when the balance does not cover the fee", () => {
    expect(nativeSpendShortfall({ balance: "10", amount: "1", chi: 254, feePolicy: paid(20) })).toEqual({
      fee: "12.7",
      max: "0"
    });
  });

  it.each([
    ["an unknown balance", { balance: null, amount: "1", chi: 254, feePolicy: paid(20) }],
    ["an unreadable balance", { balance: "n/a", amount: "1", chi: 254, feePolicy: paid(20) }],
    ["an unknown chi rate", { balance: "1", amount: "1", chi: 254, feePolicy: null }],
    ["a non-integer chi rate", { balance: "1", amount: "1", chi: 254, feePolicy: paid(2.5) }],
    ["a zero chi rate", { balance: "1", amount: "1", chi: 254, feePolicy: paid(0) }],
    ["an unreadable amount", { balance: "1", amount: "1,5", chi: 254, feePolicy: paid(20) }],
    ["a negative chi", { balance: "1", amount: "2", chi: -1, feePolicy: paid(20) }],
    ["a fractional chi", { balance: "1", amount: "2", chi: 1.5, feePolicy: paid(20) }]
  ])("does not judge with %s", (_case, input) => {
    expect(nativeSpendShortfall(input)).toBeNull();
  });
});

describe("nativeShortfallMessage", () => {
  it("names the fee and the most that can be spent", () => {
    expect(nativeShortfallMessage({ fee: "12.7", max: "87.25" })).toBe(
      "The amount plus the network fee (12.7 XIAN) exceeds your XIAN balance. You can spend at most 87.25 XIAN."
    );
  });

  it("says when the balance does not even cover the fee", () => {
    expect(nativeShortfallMessage({ fee: "12.7", max: "0" })).toBe(
      "Your XIAN balance does not cover the network fee (12.7 XIAN)."
    );
  });
});

// The node sets the fee aside before it simulates: a call that needs that money too fails there.
describe("estimateSpend", () => {
  const RATE = 500;
  const node = (balance: number, chi = 318) =>
    vi.fn(async (amount: string) => {
      if (Number(amount) + (chi + 2) / RATE > balance) throw new Error("Not enough coins to send.");
      return { supply: chi + 2, feePolicy: paid(RATE) };
    });
  const ask = (estimate: (amount: string) => Promise<{ supply: number; feePolicy: ReturnType<typeof paid> }>, amount: string, balance: string | null = "500") =>
    estimateSpend({ balance, amount, estimate });

  it("blocks Max when the network does not identify its fee policy", async () => {
    const estimate = vi.fn(async () => ({ supply: 123, feePolicy: null }));
    await expect(estimateSpend({ amount: "100", balance: "100", estimate, max: true })).rejects.toThrow(/fee policy/);
    expect(estimate).toHaveBeenCalledOnce();
  });

  it("accepts Max on a free network and keeps a manual review when fees are unknown", async () => {
    const order = { amount: "100", balance: "100" };
    const quote = { supply: 123, feePolicy: free };
    await expect(estimateSpend({ ...order, max: true, estimate: async () => quote }))
      .resolves.toEqual({ estimate: quote, shortfall: null });
    const unknown = { supply: 123, feePolicy: null };
    await expect(estimateSpend({ ...order, estimate: async () => unknown }))
      .resolves.toEqual({ estimate: unknown, shortfall: null });
  });

  it("passes on the estimate of a call that fits", async () => {
    const estimate = node(500);
    await expect(ask(estimate, "499")).resolves.toEqual({ estimate: { supply: 320, feePolicy: paid(RATE) }, shortfall: null });
    expect(estimate).toHaveBeenCalledTimes(1);
  });

  it("names the most that can be spent when the fee does not fit, and that amount does fit", async () => {
    const { shortfall } = await ask(node(500), "500");
    expect(shortfall).toEqual({ fee: "0.64", max: "499.358" });
    await expect(ask(node(500), shortfall!.max)).resolves.toMatchObject({ shortfall: null });
    await expect(ask(node(500), "5000")).resolves.toMatchObject({ shortfall: { max: "499.358" } });
  });

  it("finds a spendable Max when even half the balance plus the fee would fail", async () => {
    const estimate = node(1);
    const { shortfall } = await ask(estimate, "1", "1");
    expect(shortfall).toEqual({ fee: "0.64", max: "0.358" });
    await expect(ask(estimate, shortfall!.max, "1")).resolves.toMatchObject({ shortfall: null });
  });

  it("does not simulate the same minimum amount twice when the fee cannot fit", async () => {
    const estimate = node(0.00000002);
    await expect(ask(estimate, "0.00000002", "0.00000002")).rejects.toThrow("Not enough coins to send.");
    expect(estimate).toHaveBeenCalledTimes(2);
  });

  it("keeps the reason of a call that fails for another one", async () => {
    const refuses = async () => { throw new Error("Paused."); };
    await expect(ask(refuses, "500")).rejects.toThrow("Paused.");
    // Half of it works, but the fee is not what the whole lacks.
    const limited = async (amount: string) => {
      if (Number(amount) > 50) throw new Error("At most 50.");
      return { supply: 320, feePolicy: paid(RATE) };
    };
    await expect(ask(limited, "100")).rejects.toThrow("At most 50.");
    // Another token does not pay the fee.
    const token = node(500);
    await expect(ask(token, "500", null)).rejects.toThrow("Not enough coins to send.");
    expect(token).toHaveBeenCalledTimes(1);
  });
});


describe("Max across fee estimates", () => {
  it("requires the fee policy again for the adjusted amount and only adjusts once", async () => {
    const max = new MaxAmount();
    max.fill("currency", "100");
    expect(max.adjust("currency", "100", "87.1")).toBe(true);
    const estimate = async () => ({ supply: 257, feePolicy: null });
    await expect(estimateSpend({
      estimate, balance: "100", amount: "87.1", max: max.matches("currency", "87.1")
    })).rejects.toThrow(/fee policy/);
    expect(max.adjust("currency", "87.1", "70")).toBe(false);
  });

  it("leaves other trades, edited amounts and an exhausted balance alone", () => {
    const send = new MaxAmount();
    const trade = new MaxAmount();
    send.fill("currency", "100");
    expect(trade.matches("currency", "100")).toBe(false);
    expect(send.adjust("other", "100", "99")).toBe(false);
    expect(send.adjust("currency", "90", "89")).toBe(false);
    expect(send.adjust("currency", "100", "0")).toBe(false);
    send.clear();
    expect(send.matches("currency", "100")).toBe(false);
  });
});
