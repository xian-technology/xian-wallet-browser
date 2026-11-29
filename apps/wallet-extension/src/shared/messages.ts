import type {
  XianDappPolicyArgumentScope,
  XianProviderRequest
} from "@xian-tech/provider";
import type {
  ApprovalContext,
  ApprovalView,
  PopupState,
  ProviderRequestStartResult,
  ProviderRequestStatusResult,
  ShieldedWalletHistoryStatus,
  WalletAssetBalanceSnapshot,
  WalletBackup,
  WalletConnectedDappMetadata,
  WalletCreateResult,
  WalletDexSnapshot
} from "@xian-tech/wallet-core";

import type { WalletShellMode } from "./preferences";

export const PAGE_BRIDGE_SOURCE = "xian-wallet-shell";

export interface SerializedError {
  name?: string;
  message: string;
  code?: number;
  data?: unknown;
}

export interface PageProviderRequestMessage {
  source: typeof PAGE_BRIDGE_SOURCE;
  direction: "request";
  id: string;
  request: XianProviderRequest;
}

export interface PageProviderResponseMessage {
  source: typeof PAGE_BRIDGE_SOURCE;
  direction: "response";
  id: string;
  success: boolean;
  result?: unknown;
  error?: SerializedError;
}

export interface PageProviderEventMessage {
  source: typeof PAGE_BRIDGE_SOURCE;
  direction: "event";
  event: string;
  args: unknown[];
}

export type PageBridgeMessage =
  | PageProviderRequestMessage
  | PageProviderResponseMessage
  | PageProviderEventMessage;

export interface ProviderRequestRuntimeMessage {
  type: "provider_request";
  origin: string;
  requestId: string;
  request: XianProviderRequest;
  dappMetadata?: WalletConnectedDappMetadata;
}

export interface ProviderRequestStatusRuntimeMessage {
  type: "provider_request_status";
  origin?: string;
  requestId: string;
  consume?: boolean;
}

export interface WalletTransactionSubmittedRuntimeMessage {
  type: "wallet_transaction_submitted";
  origin: string;
  requestId: string;
  method: "xian_sendTransaction" | "xian_sendCall";
  autoApproved: boolean;
  submitted?: boolean;
  accepted?: boolean | null;
  finalized?: boolean;
  /** The transaction executed and failed: never shown as a success. */
  executionFailed?: boolean;
  txHash?: string;
  sender?: string;
  contract?: string;
  function?: string;
  kwargs?: Record<string, unknown>;
  message?: unknown;
  execution?: unknown;
}

export interface WalletCreateRuntimeMessage {
  type: "wallet_create";
  password: string;
  privateKey?: string;
  mnemonic?: string;
  createWithMnemonic?: boolean;
  networkName?: string;
  expectedChainId?: string;
  rpcUrl?: string;
  dashboardUrl?: string;
  allowInsecureHttp?: boolean;
}

export interface WalletUnlockRuntimeMessage {
  type: "wallet_unlock";
  password: string;
}

export interface WalletLockRuntimeMessage {
  type: "wallet_lock";
}

export interface WalletRemoveRuntimeMessage {
  type: "wallet_remove";
}

export interface WalletUpdateSettingsRuntimeMessage {
  type: "wallet_update_settings";
  networkName?: string;
  expectedChainId?: string;
  rpcUrl: string;
  dashboardUrl?: string;
  allowInsecureHttp?: boolean;
}

export interface WalletSaveNetworkPresetRuntimeMessage {
  type: "wallet_save_network_preset";
  id?: string;
  name: string;
  chainId?: string;
  rpcUrl: string;
  dashboardUrl?: string;
  allowInsecureHttp?: boolean;
  makeActive?: boolean;
}

export interface WalletSwitchNetworkRuntimeMessage {
  type: "wallet_switch_network";
  presetId: string;
}

export interface WalletRemoveNetworkPresetRuntimeMessage {
  type: "wallet_remove_network_preset";
  presetId: string;
}

export interface WalletDisconnectOriginRuntimeMessage {
  type: "wallet_disconnect_origin";
  origin: string;
}

export interface WalletDisconnectAllOriginsRuntimeMessage {
  type: "wallet_disconnect_all_origins";
}

export interface WalletRemoveTrustedDappPolicyRuntimeMessage {
  type: "wallet_remove_trusted_dapp_policy";
  policyId: string;
}

export interface WalletRemoveAssetRuntimeMessage {
  type: "wallet_remove_asset";
  contract: string;
}

export interface WalletGetPopupStateRuntimeMessage {
  type: "wallet_get_popup_state";
}

export interface WalletGetAssetBalancesRuntimeMessage {
  type: "wallet_get_asset_balances";
}

export interface WalletGetDetectedAssetsRuntimeMessage {
  type: "wallet_get_detected_assets";
}

export interface WalletGetTokenMetadataRuntimeMessage {
  type: "wallet_get_token_metadata";
  contract: string;
}

export interface WalletTrackAssetRuntimeMessage {
  type: "wallet_track_asset";
  asset: {
    contract: string;
    name?: string;
    symbol?: string;
    icon?: string;
    decimals?: number;
  };
}

export interface WalletUpdateAssetsRuntimeMessage {
  type: "wallet_update_assets";
  assets: Array<{ contract: string; hidden?: boolean; order?: number }>;
}

export interface WalletUpdateAssetDecimalsRuntimeMessage {
  type: "wallet_update_asset_decimals";
  contract: string;
  decimals: number;
}

export interface WalletEstimateTransactionRuntimeMessage {
  type: "wallet_estimate_transaction";
  contract: string;
  function: string;
  kwargs: Record<string, unknown>;
}

export interface WalletGetChiRateRuntimeMessage {
  type: "wallet_get_chi_rate";
}

export interface WalletSendDirectTransactionRuntimeMessage {
  type: "wallet_send_direct_transaction";
  contract: string;
  function: string;
  kwargs: Record<string, unknown>;
  chi?: number;
  reviewedContext: ApprovalContext;
}

export interface WalletGetContractMethodsRuntimeMessage {
  type: "wallet_get_contract_methods";
  contract: string;
}

export interface WalletGetDexSnapshotRuntimeMessage {
  type: "wallet_get_dex_snapshot";
}

export interface WalletAddAccountRuntimeMessage {
  type: "wallet_add_account";
}

export interface WalletSwitchAccountRuntimeMessage {
  type: "wallet_switch_account";
  index: number;
}

export interface WalletRenameAccountRuntimeMessage {
  type: "wallet_rename_account";
  index: number;
  name: string;
}

export interface WalletRemoveAccountRuntimeMessage {
  type: "wallet_remove_account";
  index: number;
}

export interface WalletExportRuntimeMessage {
  type: "wallet_export";
  password: string;
}

export interface WalletImportBackupRuntimeMessage {
  type: "wallet_import_backup";
  backup: WalletBackup;
  password: string;
}

export interface WalletSaveShieldedSnapshotRuntimeMessage {
  type: "wallet_save_shielded_snapshot";
  stateSnapshot: string;
  label?: string;
}

export interface WalletExportShieldedSnapshotRuntimeMessage {
  type: "wallet_export_shielded_snapshot";
  snapshotId: string;
  password: string;
}

export interface WalletRemoveShieldedSnapshotRuntimeMessage {
  type: "wallet_remove_shielded_snapshot";
  snapshotId: string;
}

export interface WalletGetShieldedSnapshotHistoryRuntimeMessage {
  type: "wallet_get_shielded_snapshot_history";
  snapshotId: string;
  limit?: number;
}

export interface WalletRevealMnemonicRuntimeMessage {
  type: "wallet_reveal_mnemonic";
  password: string;
}

export interface WalletRevealPrivateKeyRuntimeMessage {
  type: "wallet_reveal_private_key";
  password: string;
}

export interface WalletSetShellModeRuntimeMessage {
  type: "wallet_set_shell_mode";
  shellMode: WalletShellMode;
}

export interface WalletGetAutoLockRuntimeMessage {
  type: "wallet_get_auto_lock";
}

export interface WalletSetAutoLockRuntimeMessage {
  type: "wallet_set_auto_lock";
  enabled: boolean;
}

export interface ContactsGetRuntimeMessage {
  type: "contacts_get";
}

export interface ContactsSaveRuntimeMessage {
  type: "contacts_save";
  contacts: Array<{ id: string; name: string; address: string }>;
}

export interface ApprovalGetRuntimeMessage {
  type: "approval_get";
  approvalId: string;
}

export interface ApprovalResolveRuntimeMessage {
  type: "approval_resolve";
  approvalId: string;
  approved: boolean;
  trust?: XianDappPolicyArgumentScope;
}

export interface ProviderEventRuntimeMessage {
  type: "provider_event";
  event: string;
  args: unknown[];
  targetOrigin?: string;
}

export type RuntimeMessage =
  | ProviderRequestRuntimeMessage
  | ProviderRequestStatusRuntimeMessage
  | WalletCreateRuntimeMessage
  | WalletUnlockRuntimeMessage
  | WalletLockRuntimeMessage
  | WalletRemoveRuntimeMessage
  | WalletUpdateSettingsRuntimeMessage
  | WalletSaveNetworkPresetRuntimeMessage
  | WalletSwitchNetworkRuntimeMessage
  | WalletRemoveNetworkPresetRuntimeMessage
  | WalletDisconnectOriginRuntimeMessage
  | WalletDisconnectAllOriginsRuntimeMessage
  | WalletRemoveTrustedDappPolicyRuntimeMessage
  | WalletRemoveAssetRuntimeMessage
  | WalletGetPopupStateRuntimeMessage
  | WalletGetAssetBalancesRuntimeMessage
  | WalletGetDetectedAssetsRuntimeMessage
  | WalletGetTokenMetadataRuntimeMessage
  | WalletTrackAssetRuntimeMessage
  | WalletUpdateAssetsRuntimeMessage
  | WalletUpdateAssetDecimalsRuntimeMessage
  | WalletEstimateTransactionRuntimeMessage
  | WalletGetChiRateRuntimeMessage
  | WalletSendDirectTransactionRuntimeMessage
  | WalletGetContractMethodsRuntimeMessage
  | WalletGetDexSnapshotRuntimeMessage
  | WalletAddAccountRuntimeMessage
  | WalletSwitchAccountRuntimeMessage
  | WalletRenameAccountRuntimeMessage
  | WalletRemoveAccountRuntimeMessage
  | {type:"wallet_private_payments";input:import("@xian-tech/client/matrict-product").PrivateWalletCommand}
  | WalletAccountSecurityMessage
  | WalletExportRuntimeMessage
  | WalletImportBackupRuntimeMessage
  | WalletSaveShieldedSnapshotRuntimeMessage
  | WalletExportShieldedSnapshotRuntimeMessage
  | WalletRemoveShieldedSnapshotRuntimeMessage
  | WalletGetShieldedSnapshotHistoryRuntimeMessage
  | WalletRevealMnemonicRuntimeMessage
  | WalletRevealPrivateKeyRuntimeMessage
  | WalletSetShellModeRuntimeMessage
  | WalletGetAutoLockRuntimeMessage
  | WalletSetAutoLockRuntimeMessage
  | ContactsGetRuntimeMessage
  | ContactsSaveRuntimeMessage
  | ApprovalGetRuntimeMessage
  | ApprovalResolveRuntimeMessage
  | ProviderEventRuntimeMessage;

export type ProviderRequestRuntimeResult =
  | ProviderRequestStartResult
  | ProviderRequestStatusResult;

export type PopupRuntimeState = PopupState & {
  shellMode: WalletShellMode;
};
export type WalletCreateRuntimeResult = Omit<WalletCreateResult, "popupState"> & {
  popupState: PopupRuntimeState;
};
export type WalletAssetBalanceRuntimeResult = WalletAssetBalanceSnapshot;
export type ShieldedSnapshotHistoryRuntimeResult = ShieldedWalletHistoryStatus;
export type WalletDexSnapshotRuntimeResult = WalletDexSnapshot;

export interface RuntimeFailure {
  ok: false;
  error: SerializedError;
}

export interface RuntimeSuccess<T> {
  ok: true;
  result: T;
}

export type RuntimeResponse<T> = RuntimeSuccess<T> | RuntimeFailure;

export function isPageBridgeMessage(value: unknown): value is PageBridgeMessage {
  return (
    typeof value === "object" &&
    value != null &&
    (value as { source?: string }).source === PAGE_BRIDGE_SOURCE
  );
}

export function serializeError(error: unknown): SerializedError {
  if (typeof error === "object" && error != null) {
    const maybeError = error as {
      name?: unknown;
      message?: unknown;
      code?: unknown;
      data?: unknown;
    };
    return {
      name:
        typeof maybeError.name === "string" ? maybeError.name : "Error",
      message:
        typeof maybeError.message === "string"
          ? maybeError.message
          : String(error),
      code:
        typeof maybeError.code === "number" ? maybeError.code : undefined,
      data: maybeError.data
    };
  }
  return {
    name: "Error",
    message: String(error)
  };
}

export function ok<T>(result: T): RuntimeSuccess<T> {
  return { ok: true, result };
}

export function fail(error: unknown): RuntimeFailure {
  return { ok: false, error: serializeError(error) };
}

export async function sendRuntimeMessage<T>(
  message: RuntimeMessage
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response: RuntimeResponse<T>) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      if (!response) {
        reject(new Error("extension returned no response"));
        return;
      }
      if (!response.ok) {
        const error = new Error(response.error.message) as Error & {
          code?: number;
          data?: unknown;
          name: string;
        };
        error.name = response.error.name ?? "Error";
        error.code = response.error.code;
        error.data = response.error.data;
        reject(error);
        return;
      }
      resolve(response.result);
    });
  });
}

export function makeBridgeId(): string {
  return globalThis.crypto.randomUUID();
}

export function popupStateBanner(state: PopupState): string {
  if (!state.hasWallet) {
    return "No wallet created yet.";
  }
  if (!state.unlocked) {
    return "Wallet is locked.";
  }
  if (state.networkStatus === "mismatch") {
    return `Wallet unlocked, but ${state.activeNetworkName ?? "the active preset"} does not match the resolved chain.`;
  }
  if (state.networkStatus === "unreachable") {
    return `Wallet unlocked on ${state.activeNetworkName ?? "the active preset"}, but the RPC is currently unreachable.`;
  }
  return `Wallet unlocked on ${state.activeNetworkName ?? "the active preset"} (${state.chainId ?? "unknown chain"}).`;
}

export interface WalletAccountSecurityMessage { type: "wallet_account_security"; input: Parameters<import("@xian-tech/wallet-core").WalletController["accountSecurity"]>[0] }
