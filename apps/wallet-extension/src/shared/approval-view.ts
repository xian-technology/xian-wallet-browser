import type { ApprovalView } from "@xian-tech/wallet-core";

import { escapeAttribute, escapeHtml, formatTimestamp, safeOriginLabel } from "./format";
import { ICONS } from "./icons";
import { renderCard, renderDialog, renderFeeCard, renderSummaryRow } from "./ui";

/** The request a site makes, as shown in the approval window and in the wallet. */

type ApprovalDetailItem = NonNullable<ApprovalView["details"]>[number];
export type TrustChoice = "exact" | "broad";

const KIND_LABELS: Record<ApprovalView["kind"], string> = {
  connect: "Connection",
  switchChain: "Network change",
  watchAsset: "Token",
  signMessage: "Signature",
  signTransaction: "Prepared signature",
  sendTransaction: "Prepared transaction",
  sendCall: "Transaction"
};

/** Whether approving puts the account's signature on something: these get the seal. */
export function approvalSigns(kind: ApprovalView["kind"]): boolean {
  return kind !== "connect" && kind !== "switchChain" && kind !== "watchAsset";
}

function isFee(detail: ApprovalDetailItem): boolean {
  return detail.label.toLowerCase() === "chi";
}

function renderDetail(detail: ApprovalDetailItem): string {
  return renderSummaryRow(detail.label, detail.value, {
    monospace: detail.monospace,
    tone: detail.tone === "default" ? undefined : detail.tone
  });
}

function renderTrustOption(approvalId: string, choice: TrustChoice, label: string, description: string): string {
  return `
    <label class="trust-option trust-${choice}" data-trust-option="${choice}">
      <input id="trust-${choice}-${escapeAttribute(approvalId)}" data-trust="${choice}" type="checkbox" />
      <span class="row-icon" aria-hidden="true">${choice === "exact" ? ICONS.shieldCheck : ICONS.alertTriangle}</span>
      <span class="row-text">
        <span class="row-title">${escapeHtml(label)}</span>
        <span class="row-note">${escapeHtml(description)}</span>
      </span>
      <span class="switch" aria-hidden="true"></span>
    </label>
  `;
}

/** The ids name the request, so a switch set for one never carries over to the next. */
function renderTrustOptions({ id, trustSuggestion: suggestion }: ApprovalView): string {
  if (!suggestion) {
    return "";
  }
  return `
    <div class="rows">
      ${renderTrustOption(id, "exact", suggestion.label, suggestion.description)}
      ${renderTrustOption(id, "broad", suggestion.broadLabel, suggestion.broadDescription)}
    </div>
  `;
}

function renderNotices(view: ApprovalView): string {
  const warnings = (view.warnings ?? []).map((warning) => `<p>${escapeHtml(warning)}</p>`).join("");
  const highlights = (view.highlights ?? []).map((item) => `<span class="pill">${escapeHtml(item)}</span>`).join("");
  return `
    ${highlights ? `<div class="tag-list">${highlights}</div>` : ""}
    ${warnings ? `<div class="banner banner-warning">${warnings}</div>` : ""}
  `;
}

export function renderApproval(view: ApprovalView): string {
  const details = view.details ?? [];
  const fee = details.find(isFee);
  const summary = details.filter((detail) => detail !== fee).map(renderDetail).join("") ||
    `<p class="muted">This request has no summary. Read the raw payload below.</p>`;
  const site = safeOriginLabel(view.origin);

  return `
    <article class="page approval" data-approval-id="${escapeHtml(view.id)}">
      <header class="approval-from">
        <span class="app-favicon-frame" aria-hidden="true">${escapeHtml(site.charAt(0).toUpperCase())}</span>
        <span class="row-text">
          <span class="row-title">${escapeHtml(site)}</span>
          <span class="row-note">${escapeHtml(view.chainId ?? "Chain unknown")} · ${escapeHtml(formatTimestamp(view.createdAt))}</span>
        </span>
        <span class="pill">${escapeHtml(KIND_LABELS[view.kind])}</span>
      </header>
      <div>
        <h1 class="approval-title">${escapeHtml(view.title)}</h1>
        <p class="muted">${escapeHtml(view.description)}</p>
      </div>
      ${renderNotices(view)}
      ${renderCard("Summary", summary)}
      ${fee ? renderFeeCard(fee.value) : ""}
      ${view.payload
        ? `<details id="approval-payload" class="disclosure"${view.kind === "signMessage" ? " open" : ""}>
            <summary>${escapeHtml(view.payloadLabel ?? "Raw payload")}</summary>
            <pre class="approval-payload">${escapeHtml(view.payload)}</pre>
          </details>`
        : ""}
      ${renderTrustOptions(view)}
      <footer class="page-actions">
        <button type="button" class="button secondary" data-reject>Reject</button>
        <button type="button" class="button${approvalSigns(view.kind) ? " sign" : ""}" data-approve>${escapeHtml(view.approveLabel ?? "Approve")}</button>
      </footer>
    </article>
  `;
}

export function renderBroadTrustDialog(view: ApprovalView): string {
  const suggestion = view.trustSuggestion;
  return suggestion
    ? renderDialog({
        id: "broad-trust-title",
        title: "Enable broad auto-approval?",
        copy: suggestion.broadWarning,
        value: suggestion.broadLabel,
        actions: [
          { label: "Cancel", className: "secondary", attributes: { "data-cancel-broad-trust": true } },
          { label: "Enable", className: "danger", attributes: { "data-confirm-broad-trust": true } }
        ]
      })
    : "";
}

/** One of the two trust switches at most is on. */
export function bindTrustOptions(root: ParentNode, onChange: () => void = () => {}): void {
  const options = [...root.querySelectorAll<HTMLInputElement>("[data-trust]")];
  for (const option of options) {
    option.addEventListener("change", () => {
      for (const other of options) {
        other.checked = other === option && option.checked;
      }
      onChange();
    });
  }
}

export function selectedTrust(root: ParentNode): TrustChoice | undefined {
  return root.querySelector<HTMLInputElement>("[data-trust]:checked")?.dataset.trust as TrustChoice | undefined;
}
