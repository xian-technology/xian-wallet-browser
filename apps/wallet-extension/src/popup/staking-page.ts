import {
  STAKING_TEXT, chooseStakeAmount, isStakeAllowed, requireStakingRoom, stakeAmountText, stakingActionCall, stakingCalls, stakingRefusal,
  type StakeAmountAction, type StakingAction, type StakingOverview
} from "@xian-tech/client";
import { signingContextForPopup, sdkFeePolicy, type WalletFeeEstimate, type WalletFeePolicy } from "@xian-tech/wallet-core";

import { NATIVE_TOKEN_CONTRACT, nativeSpendShortfall } from "./native-fee";
import { ROWS_AT_ONCE, type StakingModel, type StakingStep } from "./staking-view";
import { StepPage, type PageHost } from "./step-page";
import { shouldCloseReview, type TransactionFlashLabels } from "./transaction-status";

/** How long to wait before asking again for the date of an entry. */
const DATE_DELAY_MS = 1_500;
/** A timer counts milliseconds in 31 bits; the page is not open for days anyway. */
const LONGEST_WAIT_MS = 86_400_000;

const ALLOW_LABELS: TransactionFlashLabels = {
  sent: "Permission sent.",
  finalized: "Permission given.",
  accepted: "Permission given.",
  failed: "The permission was not given."
};

export type StakingHost = PageHost;

/** The staking of the account in use: what the page shows and what its buttons do. */
export class StakingPage extends StepPage<StakingStep> {
  private overview: StakingOverview | null | undefined;
  private received: string | null | undefined;
  private feePolicy: WalletFeePolicy | null = null;
  private limit = ROWS_AT_ONCE;
  /** Whether the validator on the page was picked from the list of all. */
  private choosing = false;

  constructor(host: StakingHost) {
    super(host, { at: "list" });
  }

  model(): StakingModel {
    return {
      balance: this.host.state().assetBalances[NATIVE_TOKEN_CONTRACT] ?? null,
      feePolicy: this.feePolicy && sdkFeePolicy(this.feePolicy),
      chiRate: this.feePolicy?.txFeeMode === "paid_metered" ? BigInt(this.feePolicy.chiRate) : null,
      step: this.step,
      overview: this.overview,
      received: this.received,
      limit: this.limit,
      error: this.error,
      busy: this.busy
    };
  }

  protected forget(): void {
    this.overview = undefined;
    this.received = undefined;
    this.feePolicy = null;
    this.limit = ROWS_AT_ONCE;
    this.choosing = false;
  }

  protected async read(current: () => boolean): Promise<void> {
    try {
      const overview = await this.host.request<StakingOverview | null>({ type: "wallet_get_staking" });
      const feePolicy = await this.host.request<WalletFeePolicy | null>({ type: "wallet_get_fee_policy" });
      if (!current()) return;
      Object.assign(this, { overview, feePolicy, error: null });
    } catch (error) {
      if (!current()) return;
      this.error = messageOf(error);
      if (this.overview) this.host.say(`Your stake could not be refreshed, so these amounts can be old. ${this.error}`);
      return;
    }
    if (!this.overview) return;
    this.waitForDates(this.overview);
    this.host.draw();
    const received = await this.host.request<string | null>({ type: "wallet_get_staking_rewards" }).catch(() => null);
    if (current()) this.received = received;
  }

  /** The network sets a date with one of the next blocks, and a date that comes changes the page. */
  private waitForDates(overview: StakingOverview): void {
    const { leaving } = overview;
    if (leaving.some(({ free }) => free === null)) {
      this.later(() => void this.load(), DATE_DELAY_MS);
      return;
    }
    const waits = leaving.map(({ free }) => free! - Date.now()).filter((wait) => wait > 0 && wait < LONGEST_WAIT_MS);
    if (waits.length === 0) return;
    this.later(() => {
      this.host.draw();
      this.waitForDates(overview);
    }, Math.min(...waits));
  }

  back(): void {
    this.go(this.previous());
  }

  private previous(): StakingStep {
    const { step } = this;
    switch (step.at) {
      case "review":
      case "allow":
        return step.from;
      case "amount":
        return { at: "validator", account: step.account };
      case "validator":
        return { at: this.choosing ? "choose" : "list" };
      default:
        return { at: "list" };
    }
  }

  protected override go(step: StakingStep): void {
    this.limit = ROWS_AT_ONCE;
    super.go(step);
  }

  openChoice(): void {
    this.go({ at: "choose" });
  }

  openValidator(account: string): void {
    this.choosing = this.step.at === "choose";
    this.go({ at: "validator", account });
  }

  openAmount(kind: StakeAmountAction["kind"]): void {
    if (this.step.at === "validator") this.go({ at: "amount", kind, account: this.step.account });
  }

  showMore(): void {
    this.limit += ROWS_AT_ONCE;
    this.host.draw();
  }

  /** Goes on with a typed amount if it is possible, or with everything there is to take out. */
  async enter(typed: string | null): Promise<void> {
    const { step } = this;
    if (step.at !== "amount") return;
    let action: StakeAmountAction;
    try {
      action = chooseStakeAmount(this.model(), step.kind, step.account, typed);
    } catch (error) {
      this.host.say(messageOf(error));
      return;
    }
    if (action.kind === "takeOut" || this.isAllowed(action.amount)) await this.review(action);
    else this.go({ at: "allow", action, from: step });
  }

  private isAllowed(amount: string): boolean {
    return !!this.overview && isStakeAllowed(this.overview, amount);
  }

  /** Lets the contract take exactly the amount that is shown, then goes on to the review. */
  async allow(): Promise<void> {
    const { step } = this;
    if (step.at !== "allow") return;
    const { action, from } = step;
    let allowed = false;
    await this.work(async (current) => {
      // An earlier permission may have arrived without its answer: then it is not paid twice.
      await this.load();
      if (!current()) return;
      if (!this.isAllowed(action.amount)) {
        const context = signingContextForPopup(this.host.state());
        if (!(await this.host.unlocked()) || !current()) return;
        this.show({ at: "sending", label: `Allowing ${stakeAmountText(action.amount)} XIAN` });
        await this.submit(stakingCalls.approve(action.amount), context, ALLOW_LABELS);
        await this.load();
        if (!current()) return;
      }
      this.show(step);
      allowed = this.isAllowed(action.amount);
    }, step);
    if (!allowed) return;
    this.show(from);
    await this.review(action);
  }

  /** Estimates the action and shows it with its fee. */
  async review(action: StakingAction): Promise<void> {
    const from = this.step;
    await this.work(async (current) => {
      const context = signingContextForPopup(this.host.state());
      let estimate: WalletFeeEstimate;
      try {
        estimate = await this.host.request({ type: "wallet_estimate_transaction", ...stakingActionCall(action) });
      } catch (error) {
        const refusal = stakingRefusal(messageOf(error));
        if (!refusal) throw error;
        // What the page shows was not true anymore.
        await this.load();
        throw new Error(refusal);
      }
      if (!current()) return;
      this.feePolicy = estimate.feePolicy;
      this.requireBalance(action, estimate.supply);
      this.go({ at: "review", action, from, estimate, context });
    });
  }

  /** Refuses an action whose fee the balance does not cover. */
  private requireBalance(action: StakingAction, chi: number): void {
    if (action.kind === "stake") {
      requireStakingRoom(this.model(), action, chi);
      return;
    }
    const shortfall = nativeSpendShortfall({ balance: this.model().balance, amount: "0", chi, feePolicy: this.feePolicy });
    if (shortfall) throw new Error(`Your balance does not cover the network fee of ${shortfall.fee} XIAN.`);
  }

  async send(): Promise<void> {
    const { step } = this;
    if (step.at !== "review") return;
    const { action, context, estimate, from } = step;
    const text = STAKING_TEXT[action.kind];
    await this.work(async (current) => {
      if (!(await this.host.unlocked()) || !current()) return;
      this.show({ at: "sending", label: text.sending });
      const labels = { finalized: text.done, accepted: text.done, failed: text.failed };
      let next: StakingStep = { at: "list" };
      try {
        const result = await this.submit(stakingActionCall(action), context, labels, estimate.supply);
        if (!shouldCloseReview(result)) next = from;
      } catch (error) {
        // The transaction may have arrived all the same: show what the network has, never this review again.
        await this.host.fail(new Error(stakingRefusal(messageOf(error)) ?? `${messageOf(error)} Look at your stake here before you try again.`));
      }
      await this.load();
      if (current()) this.go(next);
    }, { at: "list" });
  }

  protected override explain(message: string): string | null {
    return stakingRefusal(message);
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
