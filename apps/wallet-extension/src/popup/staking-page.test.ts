import { stakingCalls, type StakingOverview, type StakingValidator } from "@xian-tech/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PopupRuntimeState } from "../shared/messages";
import { StakingPage, type StakingHost } from "./staking-page";

const BERLIN = "b".repeat(64);
const PARIS = "c".repeat(64);
const DAY = 86_400_000;

const validator = (account: string, change: Partial<StakingValidator> = {}): StakingValidator =>
  ({ account, name: "Berlin", fee: "5", total: "600000", state: "earning", penalty: false, open: true, ...change });

/** A network with two validators that answers like the wallet's background. */
function network() {
  const validators = [validator(BERLIN), validator(PARIS, { name: "Paris" })];
  const state = {
    unlocked: true, publicKey: "ab".repeat(32), activeNetworkId: "local", rpcUrl: "http://127.0.0.1:1", chainId: "xian-test",
    assetBalances: { currency: "1000" }
  } as unknown as PopupRuntimeState;
  const chain = {
    overview: {
      terms: { days: 14, minimumOwn: "100000", minimumTotal: "500000", voted: true },
      validators, positions: [], leaving: [], own: null, totals: { staked: "0", rewards: "0", leaving: "0" }, approved: "0"
    } as StakingOverview | null,
    received: "1.5" as string | null,
    chiRate: 500 as number | null,
    result: { submitted: true, admission: "accepted", finalized: true, txHash: "AA", receipt: { success: true } } as Record<string, unknown>,
    sent: [] as Array<{ contract: string; function: string; kwargs: Record<string, any>; chi?: number }>
  };
  const hold = (amount: string, rewards = "0.25") => {
    chain.overview!.positions = amount === "0" ? [] : [{ validator: validators[0]!, amount, rewards, rewardsTo: null }];
  };
  const effects: Record<string, (kwargs: Record<string, any>) => void> = {
    approve: ({ amount }) => { chain.overview!.approved = amount.__fixed__; },
    delegate: ({ amount }) => { hold(amount.__fixed__); chain.overview!.approved = "0"; },
    undelegate: ({ amount }) => {
      hold("0");
      chain.overview!.leaving = [{ id: 1, validator: validators[0]!, amount: amount.__fixed__, free: null, days: 14, own: false }];
    },
    claim_unbond: () => { chain.overview!.leaving = []; },
    claim_rewards: () => { hold(chain.overview!.positions[0]!.amount, "0"); }
  };
  const answers: Record<string, (message: any) => unknown> = {
    wallet_get_staking: () => structuredClone(chain.overview),
    wallet_get_staking_rewards: () => chain.received,
    wallet_get_fee_policy: () => chain.chiRate ? { txFeeMode: "paid_metered", chiRate: String(chain.chiRate), maxTxChi: 200_000 } : null,
    wallet_estimate_transaction: () => ({ estimated: 3_000, supply: 3_002, estimatedFee: "6", feePolicy: answers.wallet_get_fee_policy!({}) }),
    wallet_send_direct_transaction: ({ contract, function: name, kwargs, chi }) => {
      chain.sent.push({ contract, function: name, kwargs, chi });
      if (chain.result.finalized) effects[name]?.(kwargs);
      return chain.result;
    }
  };
  const said: string[] = [];
  const announced: any[] = [];
  const host = {
    request: vi.fn(async (message: { type: string }) => answers[message.type]!(message)),
    state: () => state,
    draw: vi.fn(),
    say: (message: string) => { said.push(message); },
    fail: async (error: unknown) => { said.push((error as Error).message); },
    unlocked: vi.fn(async () => true),
    announce: (result: unknown) => { announced.push(result); },
    changed: vi.fn()
  };
  return { chain, state, answers, host, said, announced, hold, page: new StakingPage(host as unknown as StakingHost) };
}

beforeEach(() => { vi.useFakeTimers({ now: Date.parse("2026-12-27T12:00:00Z") }); });
afterEach(() => { vi.useRealTimers(); });

describe("staking", () => {
  it("allows the exact amount, shows the exact fee, and stakes once", async () => {
    const { chain, page, host, announced } = network();
    await page.open();
    expect(page.model()).toMatchObject({ overview: { validators: [{ name: "Berlin" }, { name: "Paris" }] }, received: "1.5", chiRate: 500n, step: { at: "list" } });

    page.openValidator(BERLIN);
    page.openAmount("stake");
    await page.enter("100.50");
    const action = { kind: "stake", validator: BERLIN, amount: "100.5" };
    expect(page.step).toEqual({ at: "allow", action, from: { at: "amount", kind: "stake", account: BERLIN } });
    expect(chain.sent).toEqual([]);

    await page.allow();
    expect(chain.sent).toEqual([{ ...stakingCalls.approve("100.5"), chi: undefined }]);
    expect(page.step).toMatchObject({ at: "review", action, estimate: { supply: 3_002, feePolicy: { chiRate: "500" } } });

    await page.send();
    expect(chain.sent[1]).toEqual({ ...stakingCalls.stake(BERLIN, "100.5"), chi: 3_002 });
    expect(chain.sent).toHaveLength(2);
    expect(announced).toHaveLength(2);
    expect(host.changed).toHaveBeenCalled();
    expect(page.step).toEqual({ at: "list" });
    expect(page.model().overview?.positions).toMatchObject([{ amount: "100.5" }]);
  });

  it("goes straight to the second step when the first was done before", async () => {
    const { chain, page } = network();
    chain.overview!.approved = "100.5";
    await page.open();
    page.openValidator(BERLIN);
    page.openAmount("stake");
    await page.enter("100.5");
    expect(page.step).toMatchObject({ at: "review", action: { kind: "stake", amount: "100.5" } });
    expect(chain.sent).toEqual([]);
  });

  it("stakes the full balance when neither staking nor withdrawal needs a fee", async () => {
    const { chain, page, answers } = network();
    const feePolicy = { txFeeMode: "free_metered", chiRate: "500", maxTxChi: 3_001 };
    answers.wallet_get_fee_policy = () => feePolicy;
    answers.wallet_estimate_transaction = () => ({ estimated: 3_000, supply: 3_001, estimatedFee: "0", feePolicy });
    chain.overview!.approved = "1000";
    await page.open();
    page.openValidator(BERLIN);
    page.openAmount("stake");
    await page.enter("1000");
    expect(page.step).toMatchObject({ at: "review", action: { amount: "1000" }, estimate: { estimatedFee: "0" } });
    await page.send();
    expect(chain.sent).toEqual([{ ...stakingCalls.stake(BERLIN, "1000"), chi: 3_001 }]);
  });

  it("keeps enough for the fees of taking it out again", async () => {
    const { page, said, chain, state } = network();
    await page.open();
    page.openValidator(BERLIN);
    page.openAmount("stake");
    await page.enter("971.00000001");
    expect(said.at(-1)).toContain("at most 971 XIAN");
    expect(page.step.at).toBe("amount");
    await page.enter("971");
    expect(page.step.at).toBe("allow");
    // Meanwhile something else spends from the account.
    state.assetBalances.currency = "980";
    await page.allow();
    expect(chain.sent).toHaveLength(1);
    expect(page.step.at).toBe("amount");
    expect(said.at(-1)).toContain("at most");
  });

  it("stakes nothing while balance or fee are unknown", async () => {
    const { page, said, chain } = network();
    chain.chiRate = null;
    await page.open();
    page.openValidator(BERLIN);
    page.openAmount("stake");
    await page.enter("5");
    expect(page.step.at).toBe("amount");
    expect(said.at(-1)).toContain("unknown");
  });

  it("explains an amount that is none", async () => {
    const { page, said } = network();
    await page.open();
    page.openValidator(BERLIN);
    page.openAmount("stake");
    await page.enter("1,5");
    await page.enter("abc");
    expect(said).toEqual([expect.stringContaining("no commas"), expect.stringContaining("Enter an amount")]);
  });
});

describe("taking out", () => {
  it("takes the exact stake for everything, and waits for the date", async () => {
    const { chain, page, hold, host } = network();
    hold("999.123456789");
    await page.open();
    page.openValidator(BERLIN);
    page.openAmount("takeOut");
    await page.enter("999.12345678");
    expect(page.step).toMatchObject({ at: "review", action: { kind: "takeOut", amount: "999.123456789" } });
    page.back();
    await page.enter(null);
    expect(page.step).toMatchObject({ at: "review", action: { kind: "takeOut", amount: "999.123456789" } });
    await page.send();
    expect(chain.sent).toEqual([{ ...stakingCalls.takeOut(BERLIN, "999.123456789"), chi: 3_002 }]);
    expect(page.step).toEqual({ at: "list" });
    expect(page.model().overview?.leaving[0]?.free).toBeNull();

    chain.overview!.leaving[0]!.free = Date.now() + 14 * DAY;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(page.model().overview?.leaving[0]?.free).not.toBeNull();
    const reads = host.request.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(host.request.mock.calls.length).toBe(reads);
  });

  it("refuses more than there is", async () => {
    const { page, said, hold } = network();
    hold("10");
    await page.open();
    page.openValidator(BERLIN);
    page.openAmount("takeOut");
    await page.enter("10.1");
    expect(page.step.at).toBe("amount");
    expect(said.at(-1)).toContain("10 XIAN");
  });

  it("draws the page again when the money becomes free", async () => {
    const { chain, page, host } = network();
    chain.overview!.leaving = [{ id: 7, validator: validator(BERLIN), amount: "5", free: Date.now() + 60_000, days: 14, own: false }];
    await page.open();
    const draws = host.draw.mock.calls.length;
    await vi.advanceTimersByTimeAsync(59_000);
    expect(host.draw.mock.calls.length).toBe(draws);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(host.draw.mock.calls.length).toBe(draws + 1);

    await page.review({ kind: "fetch", id: 7 });
    await page.send();
    expect(chain.sent).toEqual([{ ...stakingCalls.fetch(7), chi: 3_002 }]);
    expect(page.model().overview?.leaving).toEqual([]);
  });

  it("redraws for every date that comes while the page is open", async () => {
    const { chain, page, host } = network();
    chain.overview!.leaving = [30_000, 60_000].map((wait, id) => ({ id, validator: validator(BERLIN), amount: "5", free: Date.now() + wait, days: 14, own: false }));
    await page.open();
    const draws = host.draw.mock.calls.length;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(host.draw.mock.calls.length).toBe(draws + 1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(host.draw.mock.calls.length).toBe(draws + 2);
  });

  it("does not wait for a date that is weeks away: a timer cannot count that far", async () => {
    const { chain, page } = network();
    chain.overview!.leaving = [{ id: 7, validator: validator(BERLIN), amount: "5", free: Date.now() + 40 * DAY, days: 40, own: false }];
    await page.open();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("collecting", () => {
  it("shows the fee first", async () => {
    const { chain, page, hold } = network();
    hold("10");
    await page.open();
    page.openValidator(BERLIN);
    await page.review({ kind: "collect", validator: BERLIN });
    expect(page.step).toMatchObject({ at: "review", estimate: { estimated: 3_000 } });
    expect(chain.sent).toEqual([]);
    await page.send();
    expect(chain.sent).toEqual([{ ...stakingCalls.collect(BERLIN), chi: 3_002 }]);
  });

  it("says when the balance does not cover the fee", async () => {
    const { page, hold, state, said } = network();
    state.assetBalances.currency = "1";
    hold("10");
    await page.open();
    page.openValidator(BERLIN);
    await page.review({ kind: "collect", validator: BERLIN });
    expect(page.step.at).toBe("validator");
    expect(said.at(-1)).toContain("fee of 6.004 XIAN");
  });
});

describe("when something goes wrong", () => {
  it("never sends again after a lost answer, but shows what the network has", async () => {
    const { chain, page, hold, answers, said } = network();
    hold("50");
    await page.open();
    page.openValidator(BERLIN);
    page.openAmount("takeOut");
    await page.enter("20");
    const send = answers.wallet_send_direct_transaction!;
    answers.wallet_send_direct_transaction = (message) => { send(message); throw new Error("Connection lost"); };
    await page.send();
    expect(chain.sent).toHaveLength(1);
    expect(said.join(" ")).toContain("Connection lost");
    expect(page.step).toEqual({ at: "list" });
    expect(page.model().overview?.leaving).toHaveLength(1);
    await page.send();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(chain.sent).toHaveLength(1);
  });

  it("does not repeat the permission by itself either", async () => {
    const { chain, page, answers, said } = network();
    await page.open();
    page.openValidator(BERLIN);
    page.openAmount("stake");
    await page.enter("5");
    const send = answers.wallet_send_direct_transaction!;
    answers.wallet_send_direct_transaction = (message) => { send(message); throw new Error("Connection lost"); };
    await page.allow();
    expect(chain.sent).toHaveLength(1);
    expect(page.step.at).toBe("allow");
    expect(said.at(-1)).toBe("Connection lost");
    // The permission had arrived, so the next press goes on instead of paying again.
    answers.wallet_send_direct_transaction = send;
    await page.allow();
    expect(chain.sent).toHaveLength(1);
    expect(page.step.at).toBe("review");
  });

  it("translates what the contract says, before and after sending", async () => {
    const { chain, page, hold, answers, said, announced } = network();
    hold("50");
    await page.open();
    page.openValidator(BERLIN);
    const estimate = answers.wallet_estimate_transaction!;
    answers.wallet_estimate_transaction = () => { throw new Error("This transaction would fail: Validator penalty pending."); };
    await page.review({ kind: "takeOut", validator: BERLIN, amount: "50" });
    expect(said.at(-1)).toContain("A penalty for this validator is being decided");
    expect(page.step.at).toBe("validator");

    answers.wallet_estimate_transaction = estimate;
    await page.review({ kind: "takeOut", validator: BERLIN, amount: "50" });
    chain.result = { submitted: true, admission: "accepted", finalized: true, txHash: "AA", receipt: { success: false, message: "AssertionError('Not enough delegated stake.')" } };
    await page.send();
    expect(announced.at(-1).receipt.message).toContain("worth less");
    expect(page.step).toEqual({ at: "validator", account: BERLIN });
    // The amount may have changed: a penalty is the usual reason.
    expect(answers.wallet_get_staking).toBeDefined();
  });

  it("reads again after a refusal, so the amount on the page is the current one", async () => {
    const { page, hold, answers, said } = network();
    hold("50");
    await page.open();
    page.openValidator(BERLIN);
    answers.wallet_estimate_transaction = () => { throw new Error("This transaction would fail: Not enough delegated stake."); };
    hold("47.5");
    await page.review({ kind: "takeOut", validator: BERLIN, amount: "50" });
    expect(page.model().overview?.positions[0]?.amount).toBe("47.5");
    // Any other error is shown as it is.
    answers.wallet_estimate_transaction = () => { throw new Error("The node does not answer."); };
    await page.review({ kind: "takeOut", validator: BERLIN, amount: "1" });
    expect(said.at(-1)).toBe("The node does not answer.");
  });

  it("sends once when a button is pressed twice", async () => {
    const { chain, page } = network();
    await page.open();
    page.openValidator(BERLIN);
    page.openAmount("stake");
    await page.enter("100");
    await Promise.all([page.allow(), page.allow()]);
    expect(chain.sent.map((call: { function: string }) => call.function)).toEqual(["approve"]);
    await Promise.all([page.send(), page.send()]);
    expect(chain.sent.map((call: { function: string }) => call.function)).toEqual(["approve", "delegate"]);
  });

  it("drops an error of a page that was left", async () => {
    const { page, hold, answers, said } = network();
    hold("50");
    await page.open();
    page.openValidator(BERLIN);
    let fail!: (error: Error) => void;
    answers.wallet_estimate_transaction = () => new Promise((_, reject) => { fail = reject; });
    const reviewing = page.review({ kind: "takeOut", validator: BERLIN, amount: "50" });
    await vi.waitFor(() => expect(fail).toBeDefined());
    page.back();
    fail(new Error("The node does not answer."));
    await reviewing;
    expect(page.step).toEqual({ at: "list" });
    expect(said).toEqual([]);
  });

  it("sends nothing from a locked wallet", async () => {
    const { chain, page, hold, host } = network();
    hold("50");
    await page.open();
    page.openValidator(BERLIN);
    await page.review({ kind: "collect", validator: BERLIN });
    host.unlocked.mockResolvedValue(false);
    await page.send();
    expect(chain.sent).toEqual([]);
  });

  it("shows an error instead of amounts when the node is away, and keeps the last ones it had", async () => {
    const { page, answers, said } = network();
    const read = answers.wallet_get_staking!;
    answers.wallet_get_staking = () => { throw new Error("offline"); };
    await page.open();
    expect(page.model()).toMatchObject({ overview: undefined, error: "offline" });
    answers.wallet_get_staking = read;
    await page.open();
    expect(page.model()).toMatchObject({ overview: { positions: [] }, error: null });
    answers.wallet_get_staking = () => { throw new Error("offline"); };
    await page.load();
    expect(page.model().overview).toBeDefined();
    expect(said.at(-1)).toContain("could not be refreshed");
  });

  it("drops answers for another account", async () => {
    const { page, answers } = network();
    const read = answers.wallet_get_staking!;
    answers.wallet_get_staking = () => new Promise((resolve) => setTimeout(() => resolve(read({})), 100));
    const opened = page.open();
    page.close();
    await vi.advanceTimersByTimeAsync(200);
    await opened;
    expect(page.model().overview).toBeUndefined();
  });

  it("is quiet on a network without staking", async () => {
    const { page, chain, host } = network();
    chain.overview = null;
    await page.open();
    expect(page.model().overview).toBeNull();
    expect(host.request.mock.calls.map(([message]) => message.type)).not.toContain("wallet_get_staking_rewards");
  });
});

describe("the way back", () => {
  it("leads one step up", async () => {
    const { page, hold } = network();
    hold("50");
    await page.open();
    page.openChoice();
    page.openValidator(PARIS);
    page.openAmount("stake");
    await page.enter("5");
    const path = [];
    for (let step = 0; step < 4; step++) {
      path.push(page.step.at);
      page.back();
    }
    expect(path).toEqual(["allow", "amount", "validator", "choose"]);
    expect(page.step.at).toBe("list");
    page.openValidator(BERLIN);
    page.back();
    expect(page.step.at).toBe("list");
  });

  it("shows more of a long list on request, and starts over on the next page", async () => {
    const { page } = network();
    await page.open();
    page.openChoice();
    page.showMore();
    expect(page.model().limit).toBe(50);
    page.back();
    expect(page.model().limit).toBe(25);
  });
});
