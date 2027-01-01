import type { LeavingStake, StakePosition, StakingAction, StakingOverview, StakingValidator } from "@xian-tech/client";
import type { ApprovalContext } from "@xian-tech/wallet-core";
import { describe, expect, it } from "vitest";

import { renderStaking, type StakingModel, type StakingStep } from "./staking-view";

const BERLIN = "b".repeat(64);
const DAY = 86_400_000;
const berlin: StakingValidator = { account: BERLIN, name: "Berlin", fee: "7.25", total: "600000", state: "earning", penalty: false, open: true };
const position = (change: Partial<StakePosition> = {}): StakePosition => ({ validator: berlin, amount: "95.123456789", rewards: "0.25", rewardsTo: null, ...change });
const leaving = (change: Partial<LeavingStake> = {}): LeavingStake => ({ id: 3, validator: berlin, amount: "5.5", free: Date.now() + 3 * DAY, days: 14, own: false, ...change });

function overview(change: Partial<StakingOverview> = {}): StakingOverview {
  return {
    terms: { days: 14, minimumOwn: "100000", minimumTotal: "500000", voted: true },
    validators: [berlin], positions: [], leaving: [], own: null, totals: { staked: "0", rewards: "0", leaving: "0" }, approved: "0", ...change
  };
}

/** The page as somebody reads it, and its markup. */
function draw(step: StakingStep, change: Partial<StakingModel> = {}) {
  const html = renderStaking({ balance: "1000", chiRate: 500, step, overview: overview(), received: "2.5", limit: 25, error: null, busy: false, ...change });
  return { html, text: html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() };
}

function review(action: StakingAction, state: StakingOverview, change: Partial<StakingModel> = {}, supply = 3_000) {
  const step: StakingStep = { at: "review", action, from: { at: "list" }, estimate: { estimated: supply, supply, estimatedFee: String(supply/500), feePolicy: { txFeeMode: "paid_metered", chiRate: "500", maxTxChi: 200_000 } }, context: {} as ApprovalContext };
  return draw(step, { overview: state, ...change });
}

describe("the overview", () => {
  it("shows what is staked, earned and on its way out", () => {
    const { text, html } = draw({ at: "list" }, {
      overview: overview({ positions: [position()], leaving: [leaving({ free: Date.UTC(2099, 0, 5, 12) })], totals: { staked: "95.123456789", rewards: "0.25", leaving: "5.5" } })
    });
    expect(text).toContain("Staked 95.12345678 XIAN");
    expect(text).toContain("Rewards to collect 0.25 XIAN");
    expect(text).toContain("On its way out 5.5 XIAN");
    expect(text).toContain("Rewards received so far 2.5 XIAN");
    expect(text).toMatch(/5\.5 XIAN Free on .*2099/);
    expect(html).toContain(`data-stake-validator="${BERLIN}"`);
    expect(html).not.toContain("data-stake-fetch");
  });

  it("puts what is free on top, with its button", () => {
    const { text, html } = draw({ at: "list" }, { overview: overview({ positions: [position()], leaving: [leaving({ free: Date.now() - 1 })] }) });
    expect(html).toContain(`data-stake-fetch="3"`);
    expect(text.indexOf("Ready to move to your wallet")).toBeGreaterThan(-1);
    expect(text.indexOf("Ready to move to your wallet")).toBeLessThan(text.indexOf("Rewards to collect"));
  });

  it("says why something can't be moved", () => {
    const waiting = (change: Partial<LeavingStake>) => draw({ at: "list" }, { overview: overview({ leaving: [leaving(change)] }) });
    expect(waiting({ free: null }).text).toContain("Free in 14 days, the date comes with the next block.");
    expect(waiting({ free: 1, validator: { ...berlin, penalty: true } }).text).toContain("Held back until a penalty is decided.");
    expect(waiting({ free: Date.now() + DAY, validator: { ...berlin, penalty: true } }).text).toContain("Free on");
    expect(waiting({ free: 1, amount: "0" }).text).toContain("Penalties took all of it.");
    for (const change of [{ free: null }, { free: 1, amount: "0" }]) expect(waiting(change).html).not.toContain("data-stake-fetch");
  });

  it("calls unknown amounts unknown, never 0", () => {
    const past = (received: string | null | undefined) => draw({ at: "list" }, { overview: overview({ positions: [position()] }), received }).text;
    expect(past(null)).toContain("Rewards received so far unknown This node keeps no history");
    expect(past(undefined)).toContain("Rewards received so far …");
    expect(past("0")).toContain("Rewards received so far 0 XIAN");
    const failed = draw({ at: "list" }, { overview: undefined, error: "offline <b>" });
    expect(failed.text).toContain("amounts are unknown");
    expect(failed.html).toContain("offline &lt;b&gt;");
    expect(failed.html).toContain("data-staking-retry");
    expect(failed.text).not.toMatch(/\b0 XIAN/);
    expect(draw({ at: "list" }, { overview: undefined }).html).toContain("is-loading");
  });

  it("invites somebody without a stake, and is short on a network without staking", () => {
    expect(draw({ at: "list" }).text).toContain("Nothing staked yet");
    const none = draw({ at: "list" }, { overview: null });
    expect(none.text).toContain("No staking here");
    expect(none.html).not.toContain("data-stake-choose");
  });

  it("cuts a long list of waiting entries", () => {
    const entries = Array.from({ length: 60 }, (_, id) => leaving({ id }));
    const { text, html } = draw({ at: "list" }, { overview: overview({ leaving: entries }) });
    expect(text.match(/5\.5 XIAN Free on/g)).toHaveLength(25);
    expect(text).toContain("35 more");
    expect(html).toContain("data-staking-more");
    expect(draw({ at: "list" }, { overview: overview({ leaving: entries }), limit: 60 }).html).not.toContain("data-staking-more");
  });

  it("shows a validator's own stake without actions", () => {
    const own = { validator: { ...berlin, state: "low" as const }, amount: "526000", bonus: "500000", bonusUntil: Date.UTC(2099, 5, 1) };
    const { text, html } = draw({ at: "list" }, { overview: overview({ own }) });
    expect(text).toMatch(/Your own validator Own stake 526,000 XIAN Locked part 500,000 XIAN until .*2099/);
    expect(text).toContain("Too little stake");
    expect(html).not.toContain(`data-stake-validator="${BERLIN}"`);
    expect(draw({ at: "list" }, { overview: overview({ own: { ...own, bonus: "0", bonusUntil: null } }) }).text).not.toContain("Locked part");
  });
});

describe("the validators", () => {
  it("can be chosen by name, fee, stake and address", () => {
    const { text, html } = draw({ at: "choose" }, { overview: overview({ validators: [{ ...berlin, total: "600000.123456789" }] }) });
    expect(text).toContain("Berlin Keeps 7.25 % · 600,000 XIAN staked · bbbb");
    // Nothing of the address may be cut off: it is what tells two of the same name apart.
    expect(html).toContain('class="row row-wrap"');
    expect(html).toContain(`data-stake-validator="${BERLIN}"`);
  });

  it("are listed without a choice when they take no stake", () => {
    const { html, text } = draw({ at: "choose" }, { overview: overview({ validators: [{ ...berlin, state: "jailed", open: false }] }) });
    expect(html).toMatch(/data-stake-validator="b+" disabled/);
    expect(text).toContain("Take no new stake now");
    expect(text).toContain("Shut out");
  });

  it("have names that stay text", () => {
    const validators = [{ ...berlin, name: `<img src=x onerror="alert(1)">` }];
    for (const step of [{ at: "choose" }, { at: "validator", account: BERLIN }, { at: "amount", kind: "stake", account: BERLIN }] as StakingStep[]) {
      const { html } = draw(step, { overview: overview({ validators }) });
      expect(html).toContain("&lt;img");
      expect(html).not.toContain("<img src=x");
    }
  });

  it("offer only what is possible", () => {
    const actions = (change: Partial<StakingOverview>) =>
      [...draw({ at: "validator", account: BERLIN }, { overview: overview(change) }).html.matchAll(/data-stake-(add|collect|out)="b+"( disabled)?/g)].map(([, name, off]) => name + (off ?? ""));
    expect(actions({})).toEqual(["add"]);
    expect(actions({ positions: [position()] })).toEqual(["add", "collect", "out"]);
    expect(actions({ positions: [position({ rewards: "0" })] })).toEqual(["add", "out"]);
    expect(actions({ validators: [{ ...berlin, open: false }], positions: [position()] })).toEqual(["collect", "out"]);
    expect(actions({ validators: [{ ...berlin, open: false, penalty: true }], positions: [position()] })).toEqual(["collect", "out disabled"]);
  });

  it("say what is wrong with them and where rewards go", () => {
    const { text } = draw({ at: "validator", account: BERLIN }, {
      overview: overview({ validators: [{ ...berlin, state: "left", open: false }], positions: [position({ rewardsTo: "f".repeat(64) })] })
    });
    expect(text).toContain("This validator has stopped");
    expect(text).toContain(`Rewards go to ${"f".repeat(64)}`);
  });

  it("lead back to the overview when they are gone", () => {
    expect(draw({ at: "validator", account: "9".repeat(64) }).text).toContain("Nothing staked yet");
  });
});

describe("the amount", () => {
  it("keeps the fees for taking it out again and says so", () => {
    const { text, html } = draw({ at: "amount", kind: "stake", account: BERLIN });
    expect(text).toContain("You can stake up to 971 XIAN. 20 XIAN stay in your wallet");
    expect(html).toContain(`data-stake-most="971"`);
  });

  it("needs a known balance and fee, and enough of it", () => {
    for (const change of [{ balance: null }, { chiRate: null }]) {
      const { text, html } = draw({ at: "amount", kind: "stake", account: BERLIN }, change);
      expect(text).toContain("unknown at the moment");
      expect(html).not.toContain("stake-form");
    }
    const poor = draw({ at: "amount", kind: "stake", account: BERLIN }, { balance: "12" });
    expect(poor.text).toContain("You have 12 XIAN. Staking costs up to 9 XIAN, and 20 XIAN stay");
    expect(poor.html).not.toContain("stake-form");
  });

  it("offers everything when taking out, and tells about the rewards", () => {
    const { text, html } = draw({ at: "amount", kind: "takeOut", account: BERLIN }, { overview: overview({ positions: [position()] }) });
    expect(html).toContain("data-stake-everything");
    expect(text).toContain("You have 95.12345678 XIAN here.");
    expect(text).toContain("The open rewards are paid out as well.");
    expect(draw({ at: "amount", kind: "takeOut", account: BERLIN }).text).toContain("You have no stake here.");
  });
});

describe("before the wallet signs", () => {
  it("nothing can be pressed twice", () => {
    const action = { kind: "stake" as const, validator: BERLIN, amount: "100" };
    const staked = overview({ positions: [position()], leaving: [leaving({ free: Date.now() - 1 })] });
    for (const [mark, html] of [
      ["data-stake-allow", draw({ at: "allow", action, from: { at: "list" } }, { busy: true }).html],
      ["data-stake-send", review(action, staked, { busy: true }).html],
      ["data-stake-fetch", draw({ at: "list" }, { overview: staked, busy: true }).html],
      ["data-stake-out", draw({ at: "validator", account: BERLIN }, { overview: staked, busy: true }).html]
    ] as const) expect(html).toMatch(new RegExp(`${mark}[^>]*\\bdisabled`));
  });

  it("staking shows the time, the risk, the fees and what stays, in both steps", () => {
    const action = { kind: "stake" as const, validator: BERLIN, amount: "100" };
    const first = draw({ at: "allow", action, from: { at: "list" } });
    const second = review(action, overview({ positions: [position()] }));
    for (const { text } of [first, second]) {
      expect(text).toContain("You stake 100 XIAN with Berlin");
      expect(text).toContain("takes 14 days");
      expect(text).toContain("the same part of yours");
      expect(text).toContain("nobody can promise an amount");
    }
    expect(first.text).toContain("Step 1 of 2");
    expect(first.text).toContain("Fees of both steps up to 9 XIAN Stays for taking out at least 20 XIAN");
    expect(first.html).toContain("data-stake-allow");
    expect(second.text).toContain("Step 2 of 2");
    expect(second.text).toContain("Rewards paid as well at least 0.25 XIAN");
    expect(second.text).toContain("Chi 3,000 (~6 XIAN)");
    expect(second.html).toContain("data-stake-send");
  });

  it("warns about a validator that earns nothing and about amounts below the fees", () => {
    const action = { kind: "stake" as const, validator: BERLIN, amount: "5" };
    const waiting = overview({ validators: [{ ...berlin, state: "waiting" }] });
    for (const { text } of [draw({ at: "allow", action, from: { at: "list" } }, { overview: waiting }), review(action, waiting)]) {
      expect(text).toContain("stake there earns nothing");
      expect(text).toContain("Taking it out again costs more than this amount.");
    }
  });

  it("taking out names the second step and the harm to a validator", () => {
    const small = { ...berlin, total: "500010" };
    const state = overview({ validators: [small, { ...berlin, account: "c".repeat(64) }], positions: [position({ validator: small })] });
    const { text } = review({ kind: "takeOut", validator: BERLIN, amount: "50" }, state);
    expect(text).toContain("You take out 50 XIAN from Berlin");
    expect(text).toContain("The money is free in 14 days");
    expect(text).toContain("less than 500,000 XIAN in total and stops being active");
    expect(review({ kind: "takeOut", validator: BERLIN, amount: "5" }, state).text).not.toContain("stops being active");
  });

  it("collecting says when the fee is higher than the rewards", () => {
    const rich = overview({ positions: [position({ rewards: "7" })] });
    expect(review({ kind: "collect", validator: BERLIN }, rich).text).not.toContain("The fee is higher");
    expect(review({ kind: "collect", validator: BERLIN }, overview({ positions: [position()] })).text).toContain("The fee is higher than the rewards.");
    const elsewhere = review({ kind: "collect", validator: BERLIN }, overview({ positions: [position({ rewardsTo: "f".repeat(64) })] }));
    expect(elsewhere.text).toContain("not to this account");
  });

  it("collecting says when it takes the XIAN that has to stay for taking out", () => {
    const staked = overview({ positions: [position()] });
    expect(review({ kind: "collect", validator: BERLIN }, staked).text).not.toContain("are left in your wallet");
    expect(review({ kind: "collect", validator: BERLIN }, staked, { balance: "21" }).text).toContain("After this, less than 20 XIAN are left in your wallet.");
  });

  it("moving to the wallet shows the amount the network has now", () => {
    const { text } = review({ kind: "fetch", id: 3 }, overview({ leaving: [leaving({ free: 1 })] }));
    expect(text).toContain("You move to your wallet 5.5 XIAN");
  });

  it("offers nothing to sign for something that is gone", () => {
    for (const action of [{ kind: "fetch", id: 9 }, { kind: "collect", validator: BERLIN }, { kind: "takeOut", validator: BERLIN, amount: "1" }] as StakingAction[]) {
      const { html, text } = review(action, overview());
      expect(text).toContain("changed in the meantime");
      expect(html).not.toContain("data-stake-send");
    }
  });
});
