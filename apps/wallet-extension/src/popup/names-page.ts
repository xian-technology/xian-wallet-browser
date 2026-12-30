import { fixedUnits } from "@xian-tech/dex";
import { nameCalls, namePrice, xianName, type NameOffer, type NameStanding, type NameTerm, type NftPicture } from "@xian-tech/client";
import { signingContextForPopup, type WalletNames } from "@xian-tech/wallet-core";

import { NATIVE_TOKEN_CONTRACT, nativeSpendShortfall } from "./native-fee";
import { callOf, isApproved, isPaid, textOf, xian, type NameChange, type NamesModel, type NamesStep } from "./names-view";
import { StepPage, type PageHost } from "./step-page";
import { shouldCloseReview, type TransactionFlashLabels } from "./transaction-status";

/** How long to wait before asking again for the start time of a registration. */
const START_TIME_DELAY_MS = 1_500;

/** What the names page needs from the popup around it. */
export interface NamesHost extends PageHost {
  remembered(): Promise<string[]>;
  remember(name: string): Promise<void>;
}

const STANDING_TEXT: Record<Exclude<NameStanding, "free" | "own">, string> = {
  taken: "This name belongs to somebody else.",
  contract: "This is the name of a contract. It cannot be registered.",
  invalid: "A name has 3 to 32 characters: a to z and digits."
};

const APPROVAL_LABELS: TransactionFlashLabels = {
  sent: "Approval sent.",
  finalized: "Approval complete.",
  accepted: "Approval accepted.",
  failed: "Approval failed."
};

/** The names of the account in use: what the page shows and what its buttons do. */
export class NamesPage extends StepPage<NamesStep, NamesHost> {
  private offer: NameOffer | null | undefined;
  private owned: WalletNames | null = null;
  private pictures: NftPicture[] | null = null;

  constructor(host: NamesHost) {
    super(host, { at: "list" });
  }

  model(): NamesModel {
    const { publicKey, assetBalances } = this.host.state();
    return {
      account: publicKey ?? "",
      balance: assetBalances[NATIVE_TOKEN_CONTRACT] ?? null,
      step: this.step,
      offer: this.offer,
      owned: this.owned,
      pictures: this.pictures,
      error: this.error,
      busy: this.busy
    };
  }

  protected forget(): void {
    this.offer = undefined;
    this.owned = null;
    this.pictures = null;
  }

  protected async read(current: () => boolean): Promise<void> {
    try {
      const offer = await this.host.request<NameOffer | null>({ type: "wallet_get_name_offer" });
      const owned = offer
        ? await this.host.request<WalletNames>({ type: "wallet_get_names", remembered: await this.host.remembered() })
        : { names: [], complete: true };
      if (!current()) return;
      Object.assign(this, { offer, owned, error: null });
    } catch (error) {
      if (!current()) return;
      this.error = error instanceof Error ? error.message : String(error);
      if (this.owned) this.host.say(`The names could not be refreshed. ${this.error}`);
    }
    if (this.owned?.names.some(({ expires }) => expires === null)) this.later(() => void this.load(), START_TIME_DELAY_MS);
  }

  back(): void {
    this.go(this.previous());
  }

  private previous(): NamesStep {
    const { step } = this;
    switch (step.at) {
      case "review":
        return step.from;
      case "offer":
        return step.change.kind === "renew" ? { at: "name", name: step.change.name } : { at: "list" };
      case "pictures":
        return { at: "name", name: step.name };
      default:
        return { at: "list" };
    }
  }

  openName(name: string): void {
    this.go({ at: "name", name });
  }

  openOffer(name: string): void {
    this.go({ at: "offer", change: { kind: "renew", name, term: "period" } });
  }

  chooseTerm(term: NameTerm): void {
    const { step } = this;
    if (step.at === "offer") this.go({ at: "offer", change: { ...step.change, term } });
  }

  async openPictures(name: string): Promise<void> {
    this.pictures = null;
    this.go({ at: "pictures", name });
    const { turn } = this;
    const pictures = await this.host.request<NftPicture[]>({ type: "wallet_get_name_pictures" }).catch(() => []);
    if (turn !== this.turn) return;
    this.pictures = pictures;
    this.host.draw();
  }

  /** Opens a name of the account, or offers a free one. */
  async lookUp(text: string): Promise<void> {
    await this.work(async (current) => {
      const standing = await this.host.request<NameStanding>({ type: "wallet_get_name_standing", name: text });
      if (!current()) return;
      const name = xianName(text) ?? "";
      if (standing === "own") {
        await this.host.remember(name);
        await this.load();
        if (current()) this.openName(name);
      } else if (standing !== "free") {
        this.host.say(STANDING_TEXT[standing]);
      } else if (this.offer?.open) {
        this.go({ at: "offer", change: { kind: "register", name, term: "period" } });
      } else {
        this.host.say("This name is free, but this network does not register new names at the moment.");
      }
    });
  }

  /** Lets the registry take exactly the price that is shown, then goes on to the review. */
  async approve(): Promise<void> {
    const { step, offer } = this;
    if (step.at !== "offer" || !offer) return;
    const { balance } = this.model();
    const { term } = step.change;
    const price = namePrice(offer, term);
    if (balance !== null && fixedUnits(balance) < fixedUnits(price)) {
      this.host.say(`The name costs ${xian(price)}. This account has ${xian(balance)}.`);
      return;
    }
    await this.work(async (current) => {
      const context = signingContextForPopup(this.host.state());
      if (!(await this.host.unlocked()) || !current()) return;
      this.show({ at: "sending", label: `Approving ${xian(price)}` });
      await this.submit(nameCalls.approve(price), context, APPROVAL_LABELS);
      const next = await this.host.request<NameOffer | null>({ type: "wallet_get_name_offer" });
      if (!current()) return;
      this.offer = next;
      this.go(step);
      // The price may have risen meanwhile: then the offer shows the new one.
      if (next && isApproved(next, term)) await this.review(step.change);
    }, step);
  }

  async pickPicture(index: number): Promise<void> {
    const picture = this.pictures?.[index];
    if (this.step.at === "pictures" && picture) {
      await this.review({ kind: "picture", name: this.step.name, picture });
    }
  }

  async lookUpPicture(text: string): Promise<void> {
    const { step } = this;
    if (step.at !== "pictures") return;
    let picture: NftPicture | null = null;
    await this.work(async (current) => {
      picture = await this.host.request<NftPicture | null>({ type: "wallet_get_name_picture", text });
      if (!picture && current()) this.host.say("This account has no such NFT with a picture on the chain.");
    });
    if (picture && this.step === step) await this.review({ kind: "picture", name: step.name, picture });
  }

  /** Estimates the change and shows it with its fee. */
  async review(change: NameChange): Promise<void> {
    const from = this.step;
    const { offer } = this;
    // Its fee cannot be estimated right until the time of the name is known.
    if (this.owned?.names.some(({ name, expires }) => name === change.name && expires === null)) return;
    await this.work(async (current) => {
      const context = signingContextForPopup(this.host.state());
      const [estimate, chiRate] = await Promise.all([
        this.host.request<{ estimated: number; supply: number }>({ type: "wallet_estimate_transaction", ...callOf(change) }),
        this.host.request<number | null>({ type: "wallet_get_chi_rate" })
      ]);
      if (!current()) return;
      const amount = isPaid(change) && offer ? namePrice(offer, change.term) : "0";
      const shortfall = nativeSpendShortfall({ balance: this.model().balance, amount, chi: estimate.supply, chiRate });
      if (shortfall) {
        this.host.say(`Your balance does not cover this and the network fee of ${shortfall.fee} XIAN.`);
      } else {
        this.go({ at: "review", change, from, estimate, chiRate, context });
      }
    });
  }

  async send(): Promise<void> {
    const { step } = this;
    if (step.at !== "review") return;
    const { change, context, estimate } = step;
    const text = textOf(change);
    await this.work(async (current) => {
      if (!(await this.host.unlocked()) || !current()) return;
      this.show({ at: "sending", label: `${text.sending} ${change.name}` });
      // First, since this page may be closed before the answer.
      if (change.kind === "register") await this.host.remember(change.name);
      const labels = { finalized: text.done, accepted: text.done, failed: text.failed };
      const result = await this.submit(callOf(change), context, labels, estimate.supply);
      if (!current()) return;
      if (shouldCloseReview(result)) {
        await this.load();
        if (current()) this.openName(change.name);
      } else {
        this.go(step.from);
      }
    }, step);
  }
}
