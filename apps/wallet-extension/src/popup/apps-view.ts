import type { PopupRuntimeState } from "../shared/messages";
import { escapeAttribute, formatTimestamp, safeOriginLabel } from "../shared/format";
import { ICONS } from "../shared/icons";
import { renderEmpty, renderGroup, renderRow, rowIcon } from "../shared/ui";
import { renderAppFavicon } from "./app-favicon";
import { assetColor } from "./assets";

export type AppsModel = Pick<PopupRuntimeState, "connectedOrigins" | "trustedDappPolicies" | "connectedDappMetadata">;
type Policy = AppsModel["trustedDappPolicies"][number];

function policyScope(policy: Policy): string {
  const call = policy.contract && policy.function ? `${policy.contract}.${policy.function}` : policy.label;
  return call || policy.methods.map((method) => method.replace("xian_", "")).join(", ");
}

function policyNote(policy: Policy): string {
  const fixedArguments = policy.kwargs ? ` (${Object.keys(policy.kwargs).length})` : "";
  return [
    policy.argumentScope === "any" ? "Any arguments" : `Exact arguments${fixedArguments}`,
    policy.chainId,
    policy.expiresAt == null ? "No expiry" : `Expires ${formatTimestamp(policy.expiresAt)}`,
    policy.lastUsedAt == null ? "" : `Used ${formatTimestamp(policy.lastUsedAt)}`
  ].filter(Boolean).join(" · ");
}

function renderPolicy(policy: Policy): string {
  return renderRow({
    title: `Runs ${policyScope(policy)} without asking`,
    note: policyNote(policy),
    tag: "div",
    className: "row-wrap",
    leadHtml: rowIcon(policy.argumentScope === "any" ? ICONS.alertTriangle : ICONS.shieldCheck),
    actionsHtml: `<button type="button" class="button small secondary" data-remove-trusted-policy="${escapeAttribute(policy.id)}">Revoke</button>`
  });
}

function renderApp(origin: string, model: AppsModel): string {
  const host = safeOriginLabel(origin);
  const metadata = model.connectedDappMetadata[origin];
  const name = metadata?.name?.trim() || host;
  const app = renderRow({
    title: name,
    note: name === host ? origin : host,
    tag: "div",
    leadHtml: renderAppFavicon({
      letter: (name.charAt(0) || "?").toUpperCase(),
      background: assetColor(origin),
      iconUrl: metadata?.iconUrl
    }),
    actionsHtml: `<button type="button" class="button small secondary" data-disconnect-origin="${escapeAttribute(origin)}">Disconnect</button>`
  });
  const policies = model.trustedDappPolicies.filter((policy) => policy.origin === origin);
  return renderGroup(app + policies.map(renderPolicy).join(""));
}

export function renderApps(model: AppsModel): string {
  const origins = model.connectedOrigins;
  const list = origins.length > 0
    ? `<p class="lead">These sites can see your address and ask for approvals.</p>${origins.map((origin) => renderApp(origin, model)).join("")}`
    : renderEmpty(
        ICONS.grid,
        "No connected apps",
        "Choose “Connect wallet” on a site that uses Xian. It then shows up here, and you can end the connection at any time."
      );
  return `
    <div class="page">
      <h1 class="tab-title">Connected apps</h1>
      ${list}
      ${origins.length > 1 ? `<button type="button" class="button quiet" data-disconnect-all>Disconnect all</button>` : ""}
    </div>
  `;
}
