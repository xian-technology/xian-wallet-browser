import { describe, expect, it } from "vitest";
import type { TransactionSubmission } from "@xian-tech/client";
import { activityFromSubmission } from "../src/transaction-activity";

const call = { contract: "currency", function: "transfer", kwargs: { to: "bob", amount: "5" } };
const refused: TransactionSubmission = {
  submitted: false, admission: "unknown", finalized: false, txHash: "TX", mode: "checktx", nonce: 1, chiSupplied: 100, response: {}
};

describe("the journal entry of a transaction", () => {
  it("is a refusal if the node did not take it", () => {
    expect(activityFromSubmission(call, refused)).toMatchObject({ txHash: "TX", status: "rejected", success: false });
  });

  it("is final if the network carried it out although the node refused it", () => {
    expect(activityFromSubmission(call, { ...refused, finalized: true })).toMatchObject({ txHash: "TX", status: "finalized", success: true });
  });
});
