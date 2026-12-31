import { fixedText, fixedUnits } from "@xian-tech/dex";

// Execution reserves a transaction's fee (chi_supplied / chi rate XIAN) from
// the sender's XIAN balance before it runs, and the call spends from what is
// left. The node's simulation sets aside the fee of its own estimate, which is
// a little less than the chi a wallet supplies: a XIAN spend that only fits
// without the fee fails there, or passes and then fails on chain.

/** The native token's contract: its balance pays every fee. */
export const NATIVE_TOKEN_CONTRACT = "currency";

const UNITS_PER_XIAN = 10n ** 30n;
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
  chiRate: number | null | undefined;
}

/** The XIAN units (10^-30 XIAN) `chi` costs at `chiRate` chi per XIAN, rounded up. */
function feeUnits(chi: bigint, chiRate: bigint): bigint {
  return (chi * UNITS_PER_XIAN + chiRate - 1n) / chiRate;
}

function unitsOf(value: string | null | undefined): bigint | null {
  try {
    return value == null ? null : fixedUnits(value);
  } catch {
    return null;
  }
}

function isCount(value: number | null | undefined): value is number {
  return value != null && Number.isSafeInteger(value) && value >= 0;
}

/** The spend in exact units, or null when an input is unknown or unreadable. */
function exactSpend(input: NativeSpendInput): { balance: bigint; amount: bigint; chi: bigint; rate: bigint } | null {
  const balance = unitsOf(input.balance);
  const amount = unitsOf(input.amount);
  if (balance == null || amount == null || !isCount(input.chi) || !isCount(input.chiRate) || input.chiRate === 0) {
    return null;
  }
  return { balance, amount, chi: BigInt(input.chi), rate: BigInt(input.chiRate) };
}

/**
 * Null when spending `amount` XIAN with `chi` supplied fits the balance (or
 * the inputs are unknown); otherwise the fee and the most the call can spend.
 * The maximum keeps one more chi of fee, since a longer amount can cost one
 * chi more.
 */
export function nativeSpendShortfall(input: NativeSpendInput): NativeSpendShortfall | null {
  const spend = exactSpend(input);
  if (spend == null || spend.amount * spend.rate + spend.chi * UNITS_PER_XIAN <= spend.balance * spend.rate) {
    return null;
  }
  const spendable = spend.balance - feeUnits(spend.chi + 1n, spend.rate);
  const max = spendable > 0n ? spendable - (spendable % SUGGESTED_STEP) : 0n;
  return { fee: fixedText(feeUnits(spend.chi, spend.rate)), max: fixedText(max) };
}

/** What a call that spends `amount` costs, and what its spender lacks for amount and fee together. */
export interface SpendEstimate<E> {
  estimate: E;
  chiRate: number | null;
  shortfall: NativeSpendShortfall | null;
}

/**
 * Estimates a call that spends `amount`. `balance` is the XIAN balance when it
 * spends XIAN, else null. The node sets the fee aside before it simulates, so a
 * call that lacks only the fee needs a smaller simulation to find the fee.
 */
export async function estimateSpend<E extends { supply: number }>(input: {
  balance: string | null | undefined;
  amount: string;
  estimate: (amount: string) => Promise<E>;
  chiRate: Promise<number | null>;
}): Promise<SpendEstimate<E>> {
  const { balance, amount } = input;
  const spend = async (asked: string): Promise<SpendEstimate<E>> => {
    const [estimate, chiRate] = await Promise.all([input.estimate(asked), input.chiRate]);
    return { estimate, chiRate, shortfall: nativeSpendShortfall({ balance, amount, chi: estimate.supply, chiRate }) };
  };
  try {
    return await spend(amount);
  } catch (error) {
    const [wanted, held] = [unitsOf(amount), unitsOf(balance)];
    if (wanted == null || held == null) throw error;
    // Half usually gives a usable swap quote. If even that leaves too little
    // for the fee, try the smallest amount Max can suggest.
    const half = (wanted < held ? wanted : held) / 2n;
    let part = await spend(fixedText(half)).catch(() => null);
    if (!part && half > SUGGESTED_STEP) {
      part = await spend(fixedText(SUGGESTED_STEP)).catch(() => null);
    }
    if (!part?.shortfall) throw error;
    return part;
  }
}

export function nativeShortfallMessage(shortfall: NativeSpendShortfall): string {
  return shortfall.max === "0"
    ? `Your XIAN balance does not cover the network fee (${shortfall.fee} XIAN).`
    : `The amount plus the network fee (${shortfall.fee} XIAN) exceeds your XIAN balance. You can spend at most ${shortfall.max} XIAN.`;
}
