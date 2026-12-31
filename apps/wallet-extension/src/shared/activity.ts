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
