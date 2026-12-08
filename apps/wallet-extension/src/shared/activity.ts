export function activityNetworkKey(
  network: { activeNetworkId?: string; rpcUrl: string },
  publicKey: string
): string {
  return `${network.activeNetworkId ?? network.rpcUrl}|${network.rpcUrl}|${publicKey}`;
}

export function normalizedActivityTxHash(hash: string): string {
  return hash.trim().toUpperCase();
}
