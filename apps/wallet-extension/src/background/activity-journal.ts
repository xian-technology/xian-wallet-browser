import type { WalletTransactionActivity } from "@xian-tech/wallet-core";
import { activityNetworkKey } from "../shared/activity";
import type { WalletActivityChangedRuntimeMessage } from "../shared/messages";
import { upsertLocalActivityTx, type StoredLocalActivityTx } from "../shared/storage";

function transactionEntry(
  activity: WalletTransactionActivity,
  previous: StoredLocalActivityTx | undefined
): StoredLocalActivityTx | undefined {
  const { call, scope, txHash, status, success, message } = activity;
  const payload = call && {
    sender: scope.publicKey, contract: call.contract, function: call.function, kwargs: call.kwargs
  };
  const transaction = payload ?? previous;
  if (!transaction) return undefined;
  return {
    tx_hash: txHash,
    sender: scope.publicKey,
    contract: transaction.contract,
    function: transaction.function,
    payload: payload ?? previous?.payload,
    created_at: previous?.created_at ?? new Date().toISOString(),
    local: true,
    local_status: status,
    success,
    result: message === undefined ? undefined : { message }
  };
}

export async function recordTransactionActivity(activity: WalletTransactionActivity): Promise<void> {
  const { scope, txHash, execution } = activity;
  const networkKey = activityNetworkKey(scope, scope.publicKey);
  await upsertLocalActivityTx(networkKey, txHash, previous => transactionEntry(activity, previous)).catch(() => undefined);
  const notice: WalletActivityChangedRuntimeMessage = {
    type: "wallet_activity_changed", networkKey, txHash, execution
  };
  void chrome.runtime.sendMessage(notice).catch(() => undefined);
}
