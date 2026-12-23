import type { ApprovalView } from "@xian-tech/wallet-core";

import {
  bindTrustOptions,
  renderApproval,
  renderBroadTrustDialog,
  selectedTrust
} from "../shared/approval-view";
import { holdApproveButton } from "../shared/approve-delay";
import { escapeHtml } from "../shared/format";
import { sendRuntimeMessage } from "../shared/messages";

type ApprovalTrustScope = "exact" | "any";

const root = document.querySelector<HTMLElement>("#app");
const approvalId = new URLSearchParams(window.location.search).get("approvalId");
if (!root || !approvalId) {
  throw new Error("missing approval root or id");
}

let cancelApproveDelay = (): void => {};

const dialogRoot = document.createElement("div");
document.body.append(dialogRoot);

async function resolveApproval(approved: boolean, trust?: ApprovalTrustScope): Promise<void> {
  cancelApproveDelay();
  for (const button of document.querySelectorAll<HTMLButtonElement>("button")) {
    button.disabled = true;
  }
  try {
    await sendRuntimeMessage<null>({ type: "approval_resolve", approvalId: approvalId!, approved, trust });
  } finally {
    window.close();
  }
}

/** Broad trust is only given after the risk was spelled out once more. */
function confirmBroadTrust(view: ApprovalView): void {
  const setOpen = (open: boolean) => {
    root!.inert = open;
    dialogRoot.innerHTML = open ? renderBroadTrustDialog(view) : "";
  };
  setOpen(true);
  dialogRoot.querySelector("[data-cancel-broad-trust]")?.addEventListener("click", () => setOpen(false));
  dialogRoot
    .querySelector("[data-confirm-broad-trust]")
    ?.addEventListener("click", () => void resolveApproval(true, "any"));
}

async function render(): Promise<void> {
  const view = await sendRuntimeMessage<ApprovalView>({ type: "approval_get", approvalId: approvalId! });
  root!.innerHTML = renderApproval(view);
  bindTrustOptions(root!);
  root!.querySelector("[data-reject]")?.addEventListener("click", () => void resolveApproval(false));
  const approveButton = root!.querySelector<HTMLButtonElement>("[data-approve]");
  if (!approveButton) {
    return;
  }
  cancelApproveDelay = holdApproveButton(approveButton, approvalId!);
  approveButton.addEventListener("click", () => {
    const trust = selectedTrust(root!);
    if (trust === "broad") {
      confirmBroadTrust(view);
    } else {
      void resolveApproval(true, trust);
    }
  });
}

void render().catch((error) => {
  root.innerHTML = `
    <section class="page approval">
      <h1 class="approval-title">Approval unavailable</h1>
      <p class="banner banner-danger">${escapeHtml(error instanceof Error ? error.message : String(error))}</p>
    </section>
  `;
});
