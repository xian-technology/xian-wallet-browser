import type { FiatCurrency } from "@xian-tech/client";
import type {
  XianDappPolicyArgumentScope,
  XianProviderRequest
} from "@xian-tech/provider";
import {
  serializeError,
  type WalletSerializedError
} from "@xian-tech/wallet-core";
import type {
  ApprovalContext,
  ApprovalView,
  PopupState,
  ProviderRequestStartResult,
  ProviderRequestStatusResult,
  WalletAssetBalanceSnapshot,
  WalletBackup,
  WalletConnectedDappMetadata,
  WalletCreateResult,
  WalletDexSnapshot
} from "@xian-tech/wallet-core";

import type { WalletShellMode } from "./preferences";

export const PAGE_BRIDGE_SOURCE = "xian-wallet-shell";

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
  error?: WalletSerializedError;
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

export interface WalletActivityChangedRuntimeMessage {
  type: "wallet_activity_changed";
  networkKey: string;
  txHash: string;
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
  dollarToken?: string;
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

export interface WalletLookupAccountRuntimeMessage {
  type: "wallet_lookup_account";
  /** A name or an account. */
  text: string;
}

export interface WalletGetNameOfferRuntimeMessage {
  type: "wallet_get_name_offer";
}

export interface WalletGetNamesRuntimeMessage {
  type: "wallet_get_names";
  remembered: string[];
}

export interface WalletGetNameStandingRuntimeMessage {
  type: "wallet_get_name_standing";
  name: string;
}

export interface WalletGetNamePicturesRuntimeMessage {
  type: "wallet_get_name_pictures";
}

export interface WalletGetStakingRuntimeMessage {
  type: "wallet_get_staking" | "wallet_get_staking_rewards" | "wallet_get_stake_to_fetch";
}

export interface WalletGetXianPriceRuntimeMessage {
  type: "wallet_get_xian_price";
  currency: FiatCurrency;
}

export interface WalletGetNamePictureRuntimeMessage {
  type: "wallet_get_name_picture";
  /** `collection/token` */
  text: string;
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

export interface WalletGetFeePolicyRuntimeMessage {
  type: "wallet_get_fee_policy";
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
  /** Which of its addresses, for an account that has two on this network. */
  address?: string;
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

/** The active account on its way to new keys, see `WalletUpgrade`. */
export interface WalletGetUpgradeRuntimeMessage {
  type: "wallet_get_upgrade";
}

export interface WalletSaveUpgradeBackupRuntimeMessage {
  type: "wallet_save_upgrade_backup";
  password: string;
}

export interface WalletConfirmUpgradeBackupRuntimeMessage {
  type: "wallet_confirm_upgrade_backup";
  backup: WalletBackup;
  password: string;
}

export interface WalletSendUpgradeRuntimeMessage {
  type: "wallet_send_upgrade";
  /** In XIAN, as the holder saw it. */
  cost: string;
}

/** The active account on its way to other keys, see `WalletKeyChange`. */
export interface WalletGetKeyChangeRuntimeMessage {
  type: "wallet_get_key_change";
}

export interface WalletSaveKeyChangeBackupRuntimeMessage {
  type: "wallet_save_key_change_backup";
  password: string;
}

export interface WalletSendKeyChangeRuntimeMessage {
  type: "wallet_send_key_change";
  /** In XIAN, as the holder saw it. */
  cost: string;
  /** The backup file from before, if the recovery phrase can't change the keys. */
  old?: { file: string; password: string };
}

/** Adds the account of a backup file. */
export interface WalletOpenAccountFileRuntimeMessage {
  type: "wallet_open_account_file";
  file: string;
  password: string;
  /** Which one, if the file has several. */
  address?: string;
}

/** The address of the active account, checked against the network before somebody pays to it. */
export interface WalletReceiveAddressRuntimeMessage {
  type: "wallet_receive_address";
}

/** In localStorage: the wallet was made for the account of a file that is not open yet. */
export const ACCOUNT_FILE_WAITS_KEY = "xian-account-file-waits";

/** The master backup file of the active account: opened again before its keys change, or opened to use them here. */
export interface WalletKeyFileRuntimeMessage {
  type: "wallet_confirm_key_change" | "wallet_open_changed_keys";
  file: string;
  password: string;
}

export interface WalletImportBackupRuntimeMessage {
  type: "wallet_import_backup";
  backup: WalletBackup;
  password: string;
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

export interface ContactsAddRuntimeMessage {
  type: "contacts_add";
  contact: { id: string; name: string; address: string };
}

export interface ContactsRemoveRuntimeMessage {
  type: "contacts_remove";
  id: string;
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
  | WalletLookupAccountRuntimeMessage
  | WalletGetNameOfferRuntimeMessage
  | WalletGetNamesRuntimeMessage
  | WalletGetNameStandingRuntimeMessage
  | WalletGetNamePicturesRuntimeMessage
  | WalletGetNamePictureRuntimeMessage
  | WalletGetStakingRuntimeMessage
  | WalletGetXianPriceRuntimeMessage
  | WalletTrackAssetRuntimeMessage
  | WalletUpdateAssetsRuntimeMessage
  | WalletUpdateAssetDecimalsRuntimeMessage
  | WalletEstimateTransactionRuntimeMessage
  | WalletGetFeePolicyRuntimeMessage
  | WalletSendDirectTransactionRuntimeMessage
  | WalletGetContractMethodsRuntimeMessage
  | WalletGetDexSnapshotRuntimeMessage
  | WalletAddAccountRuntimeMessage
  | WalletSwitchAccountRuntimeMessage
  | WalletRenameAccountRuntimeMessage
  | WalletRemoveAccountRuntimeMessage
  | {type:"wallet_private_payments";input:import("@xian-tech/client/matrict-product").PrivateWalletCommand}
  | WalletOpenAccountFileRuntimeMessage
  | WalletReceiveAddressRuntimeMessage
  | WalletGetUpgradeRuntimeMessage
  | WalletSaveUpgradeBackupRuntimeMessage
  | WalletConfirmUpgradeBackupRuntimeMessage
  | WalletSendUpgradeRuntimeMessage
  | WalletGetKeyChangeRuntimeMessage
  | WalletSaveKeyChangeBackupRuntimeMessage
  | WalletSendKeyChangeRuntimeMessage
  | WalletKeyFileRuntimeMessage
  | WalletExportRuntimeMessage
  | WalletImportBackupRuntimeMessage
  | WalletRevealMnemonicRuntimeMessage
  | WalletRevealPrivateKeyRuntimeMessage
  | WalletSetShellModeRuntimeMessage
  | WalletGetAutoLockRuntimeMessage
  | WalletSetAutoLockRuntimeMessage
  | ContactsGetRuntimeMessage
  | ContactsAddRuntimeMessage
  | ContactsRemoveRuntimeMessage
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
export type WalletDexSnapshotRuntimeResult = WalletDexSnapshot;

export interface RuntimeFailure {
  ok: false;
  error: WalletSerializedError;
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

export function ok<T>(result: T): RuntimeSuccess<T> {
  return { ok: true, result };
}

export function fail(error: unknown): RuntimeFailure {
  return { ok: false, error: serializeError(error) };
}

/** The browser ended the background before it answered: what was asked for may have been done. */
export class LostAnswerError extends Error {
  constructor() {
    super("The browser stopped the wallet before it answered. It may have gone through all the same: look at Activity before you try again.");
  }
}

export async function sendRuntimeMessage<T>(
  message: RuntimeMessage
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response: RuntimeResponse<T>) => {
      if (chrome.runtime.lastError) {
        const { message = "" } = chrome.runtime.lastError;
        reject(/closed before a response/.test(message) ? new LostAnswerError() : new Error(message));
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
  if (state.networkStatus === "unconfigured") return "Enter the expected chain ID in Settings → Networks before signing.";
  if (state.networkStatus === "mismatch") {
    return `Wallet unlocked, but ${state.activeNetworkName ?? "the active preset"} does not match the resolved chain.`;
  }
  if (state.networkStatus === "unreachable") {
    return `Wallet unlocked on ${state.activeNetworkName ?? "the active preset"}, but the RPC is currently unreachable.`;
  }
  return `Wallet unlocked on ${state.activeNetworkName ?? "the active preset"} (${state.chainId ?? "unknown chain"}).`;
}
