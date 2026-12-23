import type { ApprovalView } from "@xian-tech/wallet-core";
import { describe, expect, it } from "vitest";

import { approvalSigns, renderApproval, renderBroadTrustDialog } from "./approval-view";

const view: ApprovalView = {
  id: "approval-1",
  kind: "sendCall",
  origin: "https://swap.example",
  createdAt: 0,
  title: "Send contract call",
  description: "Broadcasts a call.",
  chainId: "xian-local-1",
  approveLabel: "Approve call",
  payload: '{"to":"<b>"}',
  payloadLabel: "Raw call",
  warnings: ["Check <the> arguments."],
  highlights: ["currency.transfer"],
  details: [
    { label: "Contract", value: "currency", monospace: true },
    { label: "Chi", value: "500 (~20 XIAN)" },
    { label: "Argument: to", value: "bob", tone: "warning" }
  ]
} as ApprovalView;

const trustSuggestion = {
  label: "Trust this call",
  description: "Same arguments only",
  exactScope: "exact",
  broadLabel: "Trust every call",
  broadDescription: "Any arguments",
  broadWarning: "This site can move funds.",
  broadScope: "any"
} as NonNullable<ApprovalView["trustSuggestion"]>;

describe("renderApproval", () => {
  it("says who asks, on which chain, and what for", () => {
    const html = renderApproval(view);
    expect(html).toContain("swap.example");
    expect(html).toContain("xian-local-1");
    expect(html).toMatch(/<h1[^>]*>Send contract call<\/h1>/);
  });

  it("shows the fee apart from the call it pays for", () => {
    const html = renderApproval(view);
    const [summary, fee] = html.split("Transaction fee");
    expect(summary).toContain("currency");
    expect(summary).not.toContain("500 (~20 XIAN)");
    expect(fee).toContain("500 (~20 XIAN)");
  });

  it("escapes everything the site chose", () => {
    const html = renderApproval(view);
    expect(html).not.toContain("<the>");
    expect(html).not.toContain('"<b>"');
    expect(html).toContain("Check &lt;the&gt; arguments.");
  });

  it("opens the message of a signature request, and only that", () => {
    expect(renderApproval({ ...view, kind: "signMessage" })).toMatch(/<details[^>]* open>/);
    expect(renderApproval(view)).not.toMatch(/<details[^>]* open>/);
  });

  it("offers trust only when the wallet suggests it", () => {
    expect(renderApproval(view)).not.toContain("data-trust");
    const html = renderApproval({ ...view, trustSuggestion });
    expect(html).toContain('data-trust="exact"');
    expect(html).toContain('data-trust="broad"');
  });

  it("says so when a request has no summary", () => {
    expect(renderApproval({ ...view, details: [] })).toContain("Read the raw payload");
    expect(renderApproval({ ...view, details: undefined })).toContain("Read the raw payload");
  });
});

describe("approvalSigns", () => {
  it("reserves the seal for requests that sign", () => {
    const signing = (["connect", "switchChain", "watchAsset", "signMessage", "signTransaction", "sendTransaction", "sendCall"] as const)
      .filter(approvalSigns);
    expect(signing).toEqual(["signMessage", "signTransaction", "sendTransaction", "sendCall"]);
    expect(renderApproval(view)).toMatch(/class="button sign"[^>]*>Approve call/);
    expect(renderApproval({ ...view, kind: "connect", approveLabel: "Connect" })).not.toContain("button sign");
  });
});

describe("renderBroadTrustDialog", () => {
  it("repeats the risk before broad trust is given", () => {
    expect(renderBroadTrustDialog({ ...view, trustSuggestion })).toContain("This site can move funds.");
    expect(renderBroadTrustDialog(view)).toBe("");
  });
});
