import { describe, expect, it } from "vitest";

import { OUT_OF_CHI_MESSAGE } from "./activity";
import { shouldCloseReview, transactionAccepted, transactionFinalStatus, type SendTransactionResult } from "./transaction-status";

const sent = { submitted: true, admission: "accepted", finalized: true, txHash: "TX" } satisfies SendTransactionResult;

describe("transaction final status", () => {
  it("reports a receipt whose execution failed as a failure", () => {
    const outOfChi = {
      ...sent,
      receipt: { success: false, message: { status: 1, result: "Out of chi.", chi_used: 500 } }
    };
    expect(shouldCloseReview(outOfChi)).toBe(false);
    expect(transactionAccepted(outOfChi)).toBe(false);
    expect(transactionFinalStatus(outOfChi, { failed: "Swap failed." })).toEqual({
      message: "Swap failed.",
      tone: "danger",
      icon: "danger",
      detail: OUT_OF_CHI_MESSAGE
    });

    const reverted = { ...sent, receipt: { success: false, message: "AssertionError('nope')" } };
    expect(transactionFinalStatus(reverted)).toMatchObject({
      message: "Transaction failed.",
      detail: "AssertionError('nope')"
    });
    expect(transactionFinalStatus({ ...sent, receipt: { success: false } })).toMatchObject({
      message: "Transaction failed.",
      detail: undefined
    });
  });

  it("reports a successful receipt as finalized", () => {
    const ok = { ...sent, receipt: { success: true } };
    expect(shouldCloseReview(ok)).toBe(true);
    expect(transactionAccepted(ok)).toBe(true);
    expect(transactionFinalStatus(ok)).toEqual({
      message: "Transaction finalized.",
      tone: "success",
      icon: "success"
    });
  });

  it("warns before retrying an uncertain private call without copying other pending replies", () => {
    const message = "This private transaction may still complete. Check its status before trying again.";
    const pending = { submitted: true, admission: "unknown", finalized: false, message } satisfies SendTransactionResult;
    expect(transactionFinalStatus(pending)).toMatchObject({ message, tone: "info" });
    expect(shouldCloseReview(pending)).toBe(true);
    expect(transactionFinalStatus({ ...pending, message: message + " secret" })).toMatchObject({ message: "Transaction pending." });
  });

  it("keeps the submission outcomes without a receipt", () => {
    expect(transactionFinalStatus({ ...sent, finalized: false }, { accepted: "Swap accepted." })).toMatchObject({
      message: "Swap accepted.",
      tone: "success"
    });
    expect(transactionAccepted({ ...sent, finalized: false })).toBe(true);
    const rejected = { submitted: true, admission: "rejected", finalized: false, message: " CheckTx failed " } satisfies SendTransactionResult;
    expect(shouldCloseReview(rejected)).toBe(false);
    expect(transactionAccepted(rejected)).toBe(false);
    expect(transactionFinalStatus(rejected)).toMatchObject({
      message: "Transaction failed.",
      tone: "danger",
      detail: "CheckTx failed"
    });
    expect(transactionFinalStatus({ submitted: false, admission: "unknown", finalized: false })).toMatchObject({
      tone: "danger",
      detail: undefined
    });
    expect(transactionFinalStatus({ submitted: true, admission: "unknown", finalized: false })).toMatchObject({
      message: "Transaction pending.", tone: "info"
    });
  });

  it("falls back to the default titles for empty labels", () => {
    const empty = { finalized: "", accepted: "", failed: "" };
    expect(transactionFinalStatus(sent, empty)?.message).toBe("Transaction finalized.");
    expect(transactionFinalStatus({ ...sent, finalized: false }, empty)?.message).toBe("Transaction accepted.");
    expect(transactionFinalStatus({ ...sent, receipt: { success: false } }, empty)?.message).toBe(
      "Transaction failed."
    );
  });

  it("keeps a submitted transaction with unknown admission pending", () => {
    const pending = {
      txHash: "TX", admission: "unknown", submitted: true, finalized: false
    } satisfies SendTransactionResult;

    expect(shouldCloseReview(pending)).toBe(true);
    expect(transactionAccepted(pending)).toBe(false);
    expect(transactionFinalStatus(pending)).toMatchObject({ message: "Transaction pending.", tone: "info" });
  });

  it("reports a refusal before CheckTx even when the node echoes the hash", () => {
    const refusal = {
      txHash: "TX", admission: "unknown", submitted: false, finalized: false, message: "mempool is full"
    } satisfies SendTransactionResult;

    expect(shouldCloseReview(refusal)).toBe(false);
    expect(transactionAccepted(refusal)).toBe(false);
    expect(transactionFinalStatus(refusal)).toMatchObject({
      message: "Transaction failed.", tone: "danger", detail: "mempool is full"
    });
  });

  it("uses the committed outcome even when a retry was not admitted", () => {
    const result = {
      ...sent, submitted: false, admission: "rejected", receipt: { success: true }
    } satisfies SendTransactionResult;

    expect(shouldCloseReview(result)).toBe(true);
    expect(transactionAccepted(result)).toBe(true);
    expect(transactionFinalStatus(result)?.message).toBe("Transaction finalized.");
  });
});
