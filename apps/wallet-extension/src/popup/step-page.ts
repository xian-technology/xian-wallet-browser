import type { ApprovalContext } from "@xian-tech/wallet-core";

import type { PopupRuntimeState, sendRuntimeMessage } from "../shared/messages";
import type { SendTransactionResult, TransactionFlashLabels } from "./transaction-status";

/** What a page of steps needs from the popup around it. */
export interface PageHost {
  request: typeof sendRuntimeMessage;
  /** The unlocked wallet. */
  state(): PopupRuntimeState;
  /** Asks the background; false means the lock screen is up already. */
  unlocked(): Promise<boolean>;
  draw(): void;
  say(message: string): void;
  fail(error: unknown): Promise<void>;
  announce(result: SendTransactionResult, labels: TransactionFlashLabels): void;
  /** A transaction changed what the rest of the wallet shows. */
  changed(): void;
}

interface PageCall {
  contract: string;
  function: string;
  kwargs: Record<string, unknown>;
}

/**
 * A page that leads through steps for the account in use. Answers that arrive
 * after the user went elsewhere are dropped.
 */
export abstract class StepPage<Step, Host extends PageHost = PageHost> {
  step: Step;
  protected error: string | null = null;
  protected busy = false;
  /** Counts what the user did; work that started before is out of date. */
  protected turn = 0;
  /** Counts the accounts the page was opened for. */
  private visit = 0;
  private loading: Promise<void> | null = null;
  private outdated = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(protected readonly host: Host, private readonly start: Step) {
    this.step = start;
  }

  /** Reads what the page shows. A failure is kept for the page, not thrown. */
  protected abstract read(current: () => boolean): Promise<void>;
  /** Drops everything that belongs to the account. */
  protected abstract forget(): void;

  /** Starts over for the account in use. */
  async open(): Promise<void> {
    this.close();
    await this.load();
  }

  close(): void {
    this.turn++;
    this.visit++;
    this.outdated = false;
    clearTimeout(this.timer);
    this.step = this.start;
    this.error = null;
    this.busy = false;
    this.forget();
  }

  /** One read at a time: a node answers only a few such questions at once. */
  load(): Promise<void> {
    this.outdated = true;
    this.loading ??= this.readUntilCurrent().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  private async readUntilCurrent(): Promise<void> {
    while (this.outdated) {
      this.outdated = false;
      clearTimeout(this.timer);
      const { visit } = this;
      const current = () => visit === this.visit;
      await this.read(current);
      if (current()) this.host.draw();
    }
  }

  /** Does something once, later, unless the page reads or closes before. */
  protected later(action: () => void, delay: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(action, delay);
  }

  protected async submit(
    call: PageCall,
    reviewedContext: ApprovalContext,
    labels: TransactionFlashLabels,
    chi?: number
  ): Promise<SendTransactionResult> {
    const result = this.explained(await this.host.request<SendTransactionResult>({
      type: "wallet_send_direct_transaction",
      reviewedContext,
      ...call,
      chi
    }));
    this.host.announce(result, labels);
    this.host.changed();
    return result;
  }

  /** What a refusal of the contract means for the user, or null to show it as it is. */
  protected explain(_message: string): string | null {
    return null;
  }

  private explained(result: SendTransactionResult): SendTransactionResult {
    const explain = <Message>(message: Message) =>
      typeof message === "string" ? (this.explain(message) as Message | null) ?? message : message;
    return {
      ...result,
      message: explain(result.message),
      ...(result.receipt ? { receipt: { ...result.receipt, message: explain(result.receipt.message) } } : {})
    };
  }

  protected go(step: Step): void {
    this.turn++;
    this.busy = false;
    this.show(step);
  }

  protected show(step: Step): void {
    this.step = step;
    this.host.draw();
  }

  /** One thing at a time; a failure is reported and leads back to `failed`. */
  protected async work(action: (current: () => boolean) => Promise<void>, failed: Step = this.step): Promise<void> {
    if (this.busy) return;
    const turn = ++this.turn;
    const current = () => turn === this.turn;
    this.busy = true;
    this.host.draw();
    try {
      await action(current);
    } catch (error) {
      if (!current()) return;
      this.step = failed;
      await this.host.fail(error);
    }
    if (current()) {
      this.busy = false;
      this.host.draw();
    }
  }
}
