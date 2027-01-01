import { privatePaymentMessage } from "@xian-tech/client";
import { transactionActivityStatus } from "@xian-tech/wallet-core";
import type { TransactionSubmission } from "@xian-tech/provider";
import { failureMessage } from "./activity";

/** What a wallet send returns to the popup: the SDK submission, with a receipt once executed. */
export type SendTransactionResult = Pick<TransactionSubmission,
  "submitted" | "admission" | "finalized" | "txHash" | "message" | "receipt"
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

/** A pending transaction can commit before a second press assigns a fresh nonce. */
export function shouldCloseReview(result: SendTransactionResult): boolean {
  return transactionAccepted(result) ||
    (result.submitted && transactionActivityStatus(result) === "pending");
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
): TransactionFinalStatus {
  const status = transactionActivityStatus(result);
  if (status === "finalized" || status === "accepted") {
    return { message: labels[status] || `Transaction ${status}.`, tone: "success", icon: "success" };
  }
  if (status === "rejected" || !result.submitted) {
    return failedStatus(labels, failureMessage(result.message)?.trim() ?? null);
  }
  const unknown = privatePaymentMessage("unknown");
  const message = result.message === unknown ? unknown : "Transaction pending.";
  return { message, tone: "info", icon: "info" };
}

/** The final flash for a send: an executed failure (e.g. out of chi) wins over finalized. */
export function transactionFinalStatus(
  result: SendTransactionResult,
  labels: TransactionFlashLabels = {}
): TransactionFinalStatus {
  const failed = failedReceipt(result);
  return failed ? failedStatus(labels, failureMessage(failed.message)) : submissionStatus(result, labels);
}
