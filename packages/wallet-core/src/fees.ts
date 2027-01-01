import {
  chiToSupply, executionFee, feePolicyFromSimulation, feeReservation, type XianFeePolicy
} from "@xian-tech/client";

/** Chrome before 148 transports JSON. A rate can contain up to 61 decimal digits. */
export interface WalletFeePolicy extends Omit<XianFeePolicy, "chiRate"> {
  chiRate: string;
}

export interface WalletFeeEstimate {
  estimated: number;
  supply: number;
  estimatedFee: string | null;
  feePolicy: WalletFeePolicy | null;
}

type PolicyReader = { getFeePolicy?(): Promise<XianFeePolicy> };

/** A partial or contradictory quote is an error. Only missing quotes use the older path. */
export async function readFeePolicy(client: PolicyReader, simulation?: unknown): Promise<WalletFeePolicy | null> {
  const policy = feePolicyFromSimulation(simulation) ?? await client.getFeePolicy?.().catch(() => null);
  return policy ? { ...policy, chiRate: String(policy.chiRate) } : null;
}

export function sdkFeePolicy(policy: WalletFeePolicy): XianFeePolicy {
  return { ...policy, chiRate: BigInt(policy.chiRate) };
}

export function walletFeeEstimate(
  estimated: number, feePolicy: WalletFeePolicy | null, call: { contract: string; function: string }
): WalletFeeEstimate {
  const supply = chiToSupply(estimated, feePolicy?.maxTxChi, call);
  // The SDK validates the node's estimated_fee against executionFee, which also
  // prices older simulations once their committed policy is known.
  const estimatedFee = feePolicy && executionFee(estimated, sdkFeePolicy(feePolicy));
  return { estimated, supply, estimatedFee, feePolicy };
}

/** The maximum the sender must have available, including the margin. */
export function budgetXian(chi: number | bigint, policy: WalletFeePolicy): string {
  return feeReservation(chi, sdkFeePolicy(policy));
}

export function formatXianFee(amount: string): string {
  const [whole, fraction] = amount.split(".");
  return BigInt(whole!).toLocaleString("en-US") + (fraction ? "." + fraction : "") + " XIAN";
}
