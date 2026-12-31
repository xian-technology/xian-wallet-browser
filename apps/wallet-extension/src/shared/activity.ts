import { isPrivatePaymentCall } from "@xian-tech/client/matrict-product";
import type { WalletTransactionActivity } from "@xian-tech/wallet-core";

/**
 * The local journal and `/txs_by_sender` share a receipt shape. Older
 * versions of the index omit some block and payload fields.
 */
export interface ActivityTx {
  tx_hash: string;
  contract: string;
  function: string;
  sender: string;
  success: boolean;
  chi_used?: number | null;
  created_at?: string | null;
  block_height?: number | null;
  block_hash?: string | null;
  block_time?: string | number | null;
  tx_index?: number | null;
  nonce?: number | null;
  status_code?: number | null;
  result?: unknown;
  payload?: ActivityPayload | string | null;
  kwargs?: Record<string, unknown>;
  envelope?: unknown;
  local?: boolean;
  chainUnknown?: boolean;
  local_status?: WalletTransactionActivity["status"];
}

export interface ActivityPayload {
  sender?: string;
  nonce?: number;
  contract?: string;
  function?: string;
  kwargs?: Record<string, unknown>;
  stamps_supplied?: number;
  [key: string]: unknown;
}

export function activityPayload(tx: ActivityTx): ActivityPayload | null {
  if (typeof tx.payload === "string") {
    try {
      const parsed = JSON.parse(tx.payload) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as ActivityPayload)
        : null;
    } catch {
      return null;
    }
  }
  return tx.payload ?? null;
}

export function activityKwargs(tx: ActivityTx): Record<string, unknown> {
  return activityPayload(tx)?.kwargs ?? {};
}

/** Historical entries and indexed receipts may still include the raw call and node response. */
export function publicActivity(tx: ActivityTx): ActivityTx {
  const { contract, function: fn } = tx;
  const kwargs = activityPayload(tx)?.kwargs ?? tx.kwargs ?? {};
  if (!isPrivatePaymentCall({ contract, function: fn, kwargs })) return tx;
  const { to, amount } = kwargs;
  return {
    ...tx,
    payload: { kwargs: contract === "currency" ? { to, amount } : {} },
    kwargs: undefined,
    envelope: undefined,
    result: undefined
  };
}

/** Both the local journal and indexed history need these fields to identify and display a transaction. */
export function isActivityRecord(value: unknown): value is {
  tx_hash: string; sender: string; contract: string; function: string; success: boolean
} {
  if (!value || typeof value !== "object") return false;
  const tx = value as Record<string, unknown>;
  return typeof tx.tx_hash === "string" && tx.tx_hash.trim() !== "" &&
    typeof tx.sender === "string" && typeof tx.contract === "string" &&
    typeof tx.function === "string" && typeof tx.success === "boolean";
}

export function activityNetworkKey(
  network: { activeNetworkId?: string; rpcUrl: string; configuredChainId?: string },
  publicKey: string
): string {
  const account = `${network.activeNetworkId ?? network.rpcUrl}|${network.rpcUrl}|${publicKey}`;
  return `${account}|chain:${encodeURIComponent(network.configuredChainId ?? "")}`;
}

/** Name hints and previous versions of the journal used this key. */
export function accountStorageKey(networkKey: string): string {
  return networkKey.replace(/\|chain:[^|]*$/, "");
}

export function normalizedActivityTxHash(hash: string): string {
  return hash.trim().toUpperCase();
}
