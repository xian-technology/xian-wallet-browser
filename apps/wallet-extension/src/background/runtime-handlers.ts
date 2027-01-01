import type { WalletController } from "@xian-tech/wallet-core";

import type { PopupRuntimeState } from "../shared/messages";
import type { WalletShellMode } from "../shared/preferences";
import {
  loadAutoLock,
  loadContacts,
  updateContacts
} from "../shared/storage";
import { setAutoLock } from "./auto-lock";
import { disjointHandlerGroups, type RuntimeHandlerTable } from "./runtime-dispatch";

/** What the runtime handlers need from the background worker. */
export interface RuntimeHandlerContext {
  controller: WalletController;
  getPopupRuntimeState(): Promise<PopupRuntimeState>;
  setShellMode(shellMode: WalletShellMode): Promise<PopupRuntimeState>;
  updateApprovalBadge(): Promise<void>;
}

function walletHandlers({ controller, getPopupRuntimeState }: RuntimeHandlerContext) {
  return {
    wallet_get_popup_state: () => getPopupRuntimeState(),
    wallet_create: async (message) => ({
      ...(await controller.createOrImportWallet(message)),
      popupState: await getPopupRuntimeState()
    }),
    wallet_unlock: (message) => controller.unlockWallet(message.password),
    wallet_lock: () => controller.lockWallet(),
    wallet_remove: () => controller.removeWallet(),
    wallet_private_payments: message=>controller.privatePayments(message.input),
    wallet_receive_address: () => controller.receiveAddress(),
    wallet_open_account_file: (message) => controller.openAccountFile(message.file, message.password, message.address),
    wallet_get_upgrade: () => controller.getUpgrade(),
    wallet_save_upgrade_backup: (message) => controller.saveUpgradeBackup(message.password),
    wallet_confirm_upgrade_backup: (message) =>
      controller.confirmUpgradeBackup(message.backup, message.password),
    wallet_send_upgrade: (message) => controller.sendUpgrade(message.cost),
    wallet_get_key_change: () => controller.getKeyChange(),
    wallet_save_key_change_backup: (message) => controller.saveKeyChangeBackup(message.password),
    wallet_confirm_key_change: (message) => controller.confirmKeyChange(message.file, message.password),
    wallet_send_key_change: (message) => controller.sendKeyChange(message.cost, message.old),
    wallet_open_changed_keys: (message) => controller.openChangedKeys(message.file, message.password),
    wallet_add_account: () => controller.addAccount(),
    wallet_switch_account: (message) => controller.switchAccount(message.index, message.address),
    wallet_rename_account: (message) =>
      controller.renameAccount(message.index, message.name),
    wallet_remove_account: (message) => controller.removeAccount(message.index),
    wallet_export: (message) => controller.exportWallet(message.password),
    wallet_import_backup: (message) =>
      controller.importWalletBackup(message.backup, message.password),
    wallet_reveal_mnemonic: (message) => controller.revealMnemonic(message.password),
    wallet_reveal_private_key: (message) =>
      controller.revealPrivateKey(message.password)
  } satisfies Partial<RuntimeHandlerTable>;
}

function assetHandlers({ controller }: RuntimeHandlerContext) {
  return {
    wallet_get_asset_balances: () => controller.getAssetBalanceSnapshot(),
    wallet_get_detected_assets: () => controller.getDetectedAssets(),
    wallet_get_token_metadata: (message) =>
      controller.getTokenMetadata(message.contract),
    wallet_track_asset: (message) => controller.trackAsset(message.asset),
    wallet_update_assets: (message) => controller.updateAssetSettings(message.assets),
    wallet_update_asset_decimals: (message) =>
      controller.updateWatchedAssetDecimals(message.contract, message.decimals),
    wallet_remove_asset: (message) => controller.removeWatchedAsset(message.contract),
    wallet_get_dex_snapshot: () => controller.getDexSnapshot()
  } satisfies Partial<RuntimeHandlerTable>;
}

function transactionHandlers({ controller }: RuntimeHandlerContext) {
  return {
    wallet_estimate_transaction: (message) =>
      controller.estimateTransactionChi({
        contract: message.contract,
        function: message.function,
        kwargs: message.kwargs
      }),
    wallet_get_fee_policy: () => controller.getFeePolicy(),
    wallet_send_direct_transaction: (message) =>
      controller.sendDirectTransaction({
        contract: message.contract,
        function: message.function,
        kwargs: message.kwargs,
        chi: message.chi,
        reviewedContext: message.reviewedContext
      }),
    wallet_get_contract_methods: (message) =>
      controller.getContractMethods(message.contract)
  } satisfies Partial<RuntimeHandlerTable>;
}

function nameHandlers({ controller }: RuntimeHandlerContext) {
  return {
    wallet_lookup_account: (message) => controller.lookupAccount(message.text),
    wallet_get_name_offer: () => controller.getNameOffer(),
    wallet_get_names: (message) => controller.getNames(message.remembered),
    wallet_get_name_standing: (message) => controller.getNameStanding(message.name),
    wallet_get_name_pictures: () => controller.getNamePictures(),
    wallet_get_name_picture: (message) => controller.getNamePicture(message.text),
    wallet_get_staking: () => controller.getStaking(),
    wallet_get_staking_rewards: () => controller.getStakingRewards(),
    wallet_get_stake_to_fetch: () => controller.getStakeToFetch(),
    wallet_get_xian_price: (message) => controller.getXianPrice(message.currency)
  } satisfies Partial<RuntimeHandlerTable>;
}

function networkHandlers({ controller }: RuntimeHandlerContext) {
  return {
    wallet_update_settings: (message) => controller.updateSettings(message),
    wallet_save_network_preset: (message) => controller.saveNetworkPreset(message),
    wallet_switch_network: (message) => controller.switchNetwork(message.presetId),
    wallet_remove_network_preset: (message) =>
      controller.removeNetworkPreset(message.presetId),
    wallet_disconnect_origin: (message) => controller.disconnectOrigin(message.origin),
    wallet_disconnect_all_origins: () => controller.disconnectAllOrigins(),
    wallet_remove_trusted_dapp_policy: (message) =>
      controller.removeTrustedDappPolicy(message.policyId)
  } satisfies Partial<RuntimeHandlerTable>;
}

function preferenceHandlers({ getPopupRuntimeState, setShellMode }: RuntimeHandlerContext) {
  return {
    wallet_set_shell_mode: (message) => setShellMode(message.shellMode),
    wallet_get_auto_lock: () => loadAutoLock(),
    wallet_set_auto_lock: async (message) => {
      await setAutoLock(message.enabled);
      return getPopupRuntimeState();
    },
    contacts_get: () => loadContacts(),
    contacts_add: ({ contact }) => updateContacts((contacts) => [...contacts, contact]),
    contacts_remove: ({ id }) => updateContacts((contacts) => contacts.filter((contact) => contact.id !== id))
  } satisfies Partial<RuntimeHandlerTable>;
}

function approvalHandlers({ controller, updateApprovalBadge }: RuntimeHandlerContext) {
  return {
    approval_get: (message) => controller.getApprovalView(message.approvalId),
    approval_resolve: async (message) => {
      const result = await controller.resolveApproval(
        message.approvalId,
        message.approved,
        { trust: message.trust }
      );
      void updateApprovalBadge();
      return result;
    }
  } satisfies Partial<RuntimeHandlerTable>;
}

function providerHandlers({ controller }: RuntimeHandlerContext) {
  return {
    provider_request: (message) =>
      controller.startProviderRequest(
        message.requestId,
        message.origin,
        message.request,
        { dappMetadata: message.dappMetadata }
      ),
    provider_request_status: (message) =>
      controller.getProviderRequestStatus(message.requestId, {
        origin: message.origin,
        consume: message.consume
      })
  } satisfies Partial<RuntimeHandlerTable>;
}

/**
 * The background's answer to every runtime message type, grouped by area.
 * Each type is handled by exactly one group: a missing type fails the
 * RuntimeHandlerTable return type, a type in two groups fails
 * disjointHandlerGroups.
 */
export function createRuntimeHandlers(
  context: RuntimeHandlerContext
): RuntimeHandlerTable {
  const [
    wallet,
    assets,
    transactions,
    names,
    network,
    preferences,
    approvals,
    provider
  ] = disjointHandlerGroups(
    walletHandlers(context),
    assetHandlers(context),
    transactionHandlers(context),
    nameHandlers(context),
    networkHandlers(context),
    preferenceHandlers(context),
    approvalHandlers(context),
    providerHandlers(context)
  );
  return {
    ...wallet,
    ...assets,
    ...transactions,
    ...names,
    ...network,
    ...preferences,
    ...approvals,
    ...provider
  };
}
