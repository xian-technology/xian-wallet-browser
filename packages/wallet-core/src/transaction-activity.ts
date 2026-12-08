import type { TransactionSubmission as ProviderSubmission } from "@xian-tech/provider";
import type { TransactionSubmission } from "@xian-tech/client";
import { isPrivatePaymentCall } from "@xian-tech/client/matrict-product";
import type { WalletActivityCall, WalletTransactionActivity } from "./types.js";

export type TransactionActivity = Omit<WalletTransactionActivity, "scope">;

export function transactionActivityStatus(
  result: Pick<ProviderSubmission, "accepted" | "admission" | "finalized" | "receipt">
): WalletTransactionActivity["status"] {
  if (result.finalized || result.receipt) return "finalized";
  const admission = result.admission ?? result.accepted;
  if (admission === "accepted" || admission === true) return "accepted";
  if (admission === "rejected" || admission === false) return "rejected";
  return "pending";
}

export function activityFromSubmission(
  call: WalletActivityCall,
  result: TransactionSubmission
): TransactionActivity | null {
  const { txHash: receiptHash, success, message, execution } = result.receipt ?? {};
  const txHash = (result.txHash ?? receiptHash)?.trim();
  if (!txHash) return null;
  const status = transactionActivityStatus(result);
  return {
    txHash,
    status,
    success: success ?? (status === "accepted" || status === "finalized"),
    call,
    message: message ?? result.message,
    execution
  };
}

export function publicTransactionActivity(activity: TransactionActivity): TransactionActivity {
  const { call, txHash, status, success } = activity;
  if (!call || !isPrivatePaymentCall(call)) return activity;
  const { contract, function: fn, kwargs } = call;
  return {
    txHash, status, success,
    call: {
      contract,
      function: fn,
      kwargs: contract === "currency" ? { to: kwargs.to, amount: kwargs.amount } : {}
    }
  };
}
