import { transactionActivityStatus } from "@xian-tech/wallet-core";
import type { TransactionSubmission } from "@xian-tech/provider";
import { failureMessage } from "./activity";

/** What a wallet send returns to the popup: the SDK submission, with a receipt once executed. */
export type SendTransactionResult = Pick<TransactionSubmission,
  "submitted" | "accepted" | "admission" | "finalized" | "txHash" | "message" | "receipt"
>;

export interface TransactionFlashLabels {
  sent?: string;
  finalized?: string;
  accepted?: string;
  failed?: string;
}

export interface TransactionFinalStatus {
  message: string;
  tone: "success" | "danger" | "info";
  icon: "success" | "danger" | "info";
  detail?: string;
}

/** The receipt of an executed transaction whose execution failed, if any. */
function failedReceipt(result: SendTransactionResult): SendTransactionResult["receipt"] {
  return result.receipt?.success === false ? result.receipt : undefined;
}

export function transactionAccepted(result: SendTransactionResult): boolean {
  const status = transactionActivityStatus(result);
  return (status === "finalized" || status === "accepted") && !failedReceipt(result);
}

function failedStatus(labels: TransactionFlashLabels, detail: string | null): TransactionFinalStatus {
  return {
    message: labels.failed || "Transaction failed.",
    tone: "danger",
    icon: "danger",
    detail: detail || undefined
  };
}

/** The outcome of a submission whose execution has no failed receipt. */
function submissionStatus(
  result: SendTransactionResult,
  labels: TransactionFlashLabels
): TransactionFinalStatus | null {
  const status = transactionActivityStatus(result);
  if (status === "finalized") {
    return { message: labels.finalized || "Transaction finalized.", tone: "success", icon: "success" };
  }
  if (status === "accepted") {
    return { message: labels.accepted || "Transaction accepted.", tone: "success", icon: "success" };
  }
  if (status === "pending" && result.txHash) {
    return { message: "Transaction pending.", tone: "info", icon: "info" };
  }
  if (status === "rejected" || result.submitted === false) {
    return failedStatus(labels, failureMessage(result.message)?.trim() ?? null);
  }
  return null;
}

/** The final flash for a send: an executed failure (e.g. out of chi) wins over finalized. */
export function transactionFinalStatus(
  result: SendTransactionResult,
  labels: TransactionFlashLabels = {}
): TransactionFinalStatus | null {
  const failed = failedReceipt(result);
  return failed ? failedStatus(labels, failureMessage(failed.message)) : submissionStatus(result, labels);
}
