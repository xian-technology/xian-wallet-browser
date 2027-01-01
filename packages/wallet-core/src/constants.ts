import type { XianWalletCapabilities } from "@xian-tech/provider";

import type { WalletNetworkPreset } from "./types.js";

export const DEFAULT_RPC_URL = "http://127.0.0.1:26657";
export const DEFAULT_DASHBOARD_URL = "http://127.0.0.1:8080";
export const LOCAL_NETWORK_PRESET_ID = "local-node";
export const LOCAL_NETWORK_PRESET_NAME = "Local node";
/** Applies to new wallets; existing wallets and backups keep their password. */
export const MIN_WALLET_PASSWORD_LENGTH = 12;
export const UNLOCKED_SESSION_TIMEOUT_MS = 5 * 60 * 1000;
/**
 * How long a send without a known outcome keeps its nonce. Nodes drop a waiting
 * transaction after five minutes, and only one with the same nonce can run.
 */
export const PENDING_SEND_MS = 10 * 60_000;

export const DEFAULT_NETWORK_PRESETS: WalletNetworkPreset[] = [
  {
    id: LOCAL_NETWORK_PRESET_ID,
    name: LOCAL_NETWORK_PRESET_NAME,
    chainId: "xian-local-1",
    rpcUrl: DEFAULT_RPC_URL,
    dashboardUrl: DEFAULT_DASHBOARD_URL,
    builtin: true
  }
];

export const DEFAULT_WALLET_CAPABILITIES: XianWalletCapabilities = {
  getWalletInfo: true,
  prepareTransaction: true,
  signMessage: true,
  signTransaction: true,
  sendTransaction: true,
  sendCall: true,
  expectedSender: true,
  switchChain: true,
  watchAsset: true
};
