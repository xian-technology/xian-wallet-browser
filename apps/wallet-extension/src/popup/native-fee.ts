import { budgetXian, type WalletFeePolicy } from "@xian-tech/wallet-core";
import { fixedText, fixedUnits } from "@xian-tech/dex";

// On paid networks execution reserves a transaction's fee (chi_supplied / chi rate XIAN) from
// the sender's XIAN balance before it runs, and the call spends from what is
// left. The node's simulation sets aside the fee of its own estimate, which is
// a little less than the chi a wallet supplies: a XIAN spend that only fits
// without the fee fails there, or passes and then fails on chain.

/** The native token's contract: its balance pays every fee. */
export const NATIVE_TOKEN_CONTRACT = "currency";

/** The suggested maximum is floored to 8 decimals, as balances are shown. */
const SUGGESTED_STEP = 10n ** 22n;

export interface NativeSpendShortfall {
  /** The fee of the estimated chi, in XIAN. */
  fee: string;
  /** The most the call can spend, in XIAN ("0" when the fee does not fit). */
  max: string;
}

export interface NativeSpendInput {
  balance: string | null | undefined;
  amount: string;
  chi: number;
  feePolicy: WalletFeePolicy | null;
}

function unitsOf(value: string | null | undefined): bigint | null {
  try {
    return value == null ? null : fixedUnits(value);
  } catch {
    return null;
  }
}

/**
 * Null when spending `amount` XIAN with `chi` supplied fits the balance (or
 * the inputs are unknown); otherwise the fee and the most the call can spend.
 * The maximum keeps one more chi of fee, since a longer amount can cost one
 * chi more.
 */
export function nativeSpendShortfall(input: NativeSpendInput): NativeSpendShortfall | null {
  const balance = unitsOf(input.balance);
  const amount = unitsOf(input.amount);
  const { feePolicy, chi } = input;
  if (balance == null || amount == null || !feePolicy || !Number.isSafeInteger(chi) || chi < 0 ||
      !/^[1-9]\d*$/.test(feePolicy.chiRate)) return null;
  const fee = budgetXian(chi, feePolicy);
  if (amount + fixedUnits(fee) <= balance) return null;
  const headroom = Math.min(chi + 1, feePolicy.maxTxChi);
  const spendable = balance - fixedUnits(budgetXian(headroom, feePolicy));
  const max = spendable > 0n ? spendable - (spendable % SUGGESTED_STEP) : 0n;
  return { fee, max: fixedText(max) };
}

/** What a call that spends `amount` costs, and what its spender lacks for amount and fee together. */
export interface SpendEstimate<E> {
  estimate: E;
  shortfall: NativeSpendShortfall | null;
}

/**
 * Estimates a call that spends `amount`. `balance` is the XIAN balance when it
 * spends XIAN, else null. The node sets the fee aside before it simulates, so a
 * call that lacks only the fee needs a smaller simulation to find the fee.
 */
export async function estimateSpend<E extends { supply: number; feePolicy: WalletFeePolicy | null }>(input: {
  balance: string | null | undefined;
  amount: string;
  estimate: (amount: string) => Promise<E>;
  max?: boolean;
}): Promise<SpendEstimate<E>> {
  const { balance, amount } = input;
  const spend = (estimate: E): SpendEstimate<E> => {
    const { supply: chi, feePolicy } = estimate;
    if (input.max && !feePolicy) throw Error("Max needs the network fee policy. Try again when the node can provide it.");
    return { estimate, shortfall: nativeSpendShortfall({ balance, amount, chi, feePolicy }) };
  };
  let estimate: E;
  try {
    estimate = await input.estimate(amount);
  } catch (error) {
    return estimateSmaller(balance, amount, error, value => input.estimate(value).then(spend));
  }
  return spend(estimate);
}

async function estimateSmaller<E>(
  balance: NativeSpendInput["balance"], amount: string, error: unknown,
  probe: (amount: string) => Promise<SpendEstimate<E>>
): Promise<SpendEstimate<E>> {
  const [wanted, held] = [unitsOf(amount), unitsOf(balance)];
  if (wanted == null || held == null) throw error;
  // Half usually gives a usable swap quote. If even that leaves too little
  // for the fee, try the smallest amount Max can suggest.
  const half = (wanted < held ? wanted : held) / 2n;
  let part = await probe(fixedText(half)).catch(() => null);
  if (!part && half > SUGGESTED_STEP) {
    part = await probe(fixedText(SUGGESTED_STEP)).catch(() => null);
  }
  if (!part?.shortfall) throw error;
  return part;
}

export function nativeShortfallMessage(shortfall: NativeSpendShortfall): string {
  return shortfall.max === "0"
    ? `Your XIAN balance does not cover the network fee (${shortfall.fee} XIAN).`
    : `The amount plus the network fee (${shortfall.fee} XIAN) exceeds your XIAN balance. You can spend at most ${shortfall.max} XIAN.`;
}

/** A second quote for the amount after fees is still Max. Adjust at most once. */
export class MaxAmount {
  private choice?: { token: string; amount: string; adjusted: boolean };

  clear(): void {
    this.choice = undefined;
  }

  fill(token: string, amount: string): void {
    this.choice = { token, amount, adjusted: false };
  }

  matches(token: string, amount: string): boolean {
    return this.choice?.token === token && this.choice.amount === amount;
  }

  adjust(token: string, amount: string, spendable: string): boolean {
    if (spendable === "0" || this.choice?.adjusted || !this.matches(token, amount)) return false;
    this.choice = { token, amount: spendable, adjusted: true };
    return true;
  }
}
