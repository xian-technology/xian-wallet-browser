import type { TransactionSubmission as ProviderSubmission } from "@xian-tech/provider";
import type { TransactionSubmission } from "@xian-tech/client";
import { isPrivatePaymentCall, privatePaymentMessage } from "@xian-tech/client/matrict-product";
import type { WalletActivityCall, WalletTransactionActivity } from "./types.js";

export type TransactionActivity = Omit<WalletTransactionActivity, "scope">;

export function transactionActivityStatus(
  result: Pick<ProviderSubmission, "admission" | "finalized">
): WalletTransactionActivity["status"] {
  if (result.finalized) return "finalized";
  return result.admission === "unknown" ? "pending" : result.admission;
}

function submissionStatus(call: WalletActivityCall, result: TransactionSubmission) {
  // A saved private transaction can be recovered until its outcome is known.
  const refused = !result.submitted && !result.finalized && !isPrivatePaymentCall(call);
  return refused ? "rejected" : transactionActivityStatus(result);
}

export function activityFromSubmission(
  call: WalletActivityCall,
  result: TransactionSubmission
): TransactionActivity | null {
  const { txHash: receiptHash, success, message, execution } = result.receipt ?? {};
  const txHash = (result.txHash ?? receiptHash)?.trim();
  if (!txHash) return null;
  const status = submissionStatus(call, result);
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

/** Keep private node replies out of the popup and the result returned to a site. */
export function publicSubmission(call: WalletActivityCall, result: TransactionSubmission): TransactionSubmission {
  if (!isPrivatePaymentCall(call)) return result;
  const { submitted, admission, finalized, txHash, mode, nonce, chiSupplied, receipt } = result;
  const outcome = { submitted, admission, finalized, txHash, mode, nonce, chiSupplied, response: {} };
  if (finalized && receipt) {
    return { ...outcome, receipt: { success: receipt.success, txHash, response: {} } };
  }
  if (admission === "accepted") return outcome;
  // Generic sends use submitted to close the review once a transaction can
  // still land. The private wallet also retains the original result for recovery.
  const pending = admission === "unknown" && Boolean(txHash);
  return { ...outcome, submitted: submitted || pending, message: privatePaymentMessage(admission, result.message) };
}
