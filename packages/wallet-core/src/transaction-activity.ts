import type { TransactionSubmission as ProviderSubmission } from "@xian-tech/provider";
import type { TransactionSubmission } from "@xian-tech/client";
import { isPrivatePaymentCall } from "@xian-tech/client/matrict-product";
import type { WalletActivityCall, WalletTransactionActivity } from "./types.js";

export type TransactionActivity = Omit<WalletTransactionActivity, "scope">;

export function transactionActivityStatus(
  result: Pick<ProviderSubmission, "admission" | "finalized">
): WalletTransactionActivity["status"] {
  if (result.finalized) return "finalized";
  return result.admission === "unknown" ? "pending" : result.admission;
}

export function activityFromSubmission(
  call: WalletActivityCall,
  result: TransactionSubmission
): TransactionActivity | null {
  // An RPC refusal can echo the hash without establishing a submission to track.
  if (!result.submitted && !result.finalized) return null;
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
