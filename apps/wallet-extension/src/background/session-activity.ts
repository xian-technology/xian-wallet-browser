// Messages the wallet UI sends on its own (state refreshes, balance polling,
// lookups) and dapp traffic. Neither is user activity, so neither may keep an
// unlocked wallet from auto-locking.
const PASSIVE_MESSAGE_TYPES = new Set([
  "provider_request",
  "provider_request_status",
  "wallet_get_popup_state",
  "wallet_get_asset_balances",
  "wallet_get_detected_assets",
  "wallet_get_token_metadata",
  "wallet_get_fee_policy",
  "wallet_get_upgrade",
  "wallet_get_key_change",
  "wallet_lookup_account",
  "wallet_get_name_offer",
  "wallet_get_names",
  "wallet_get_name_standing",
  "wallet_get_name_pictures",
  "wallet_get_name_picture",
  "wallet_get_staking",
  "wallet_get_staking_rewards",
  "wallet_get_stake_to_fetch",
  "wallet_get_xian_price",
  "wallet_get_contract_methods",
  "wallet_get_dex_snapshot",
  "wallet_get_auto_lock",
  "contacts_get",
  "approval_get"
]);

export function countsAsWalletActivity(type: string): boolean {
  return !PASSIVE_MESSAGE_TYPES.has(type);
}
