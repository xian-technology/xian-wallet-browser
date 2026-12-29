import {
  APPS_TEXT, SHOWN_CONNECTED_APPS, XIAN_APPS, appRuleText, appsOverview,
  type AppAddresses, type AppConnection, type AppsOverview, type ConnectedApp, type ListedApp
} from "@xian-tech/client";

import type { PopupRuntimeState } from "../shared/messages";
import { escapeAttribute, escapeHtml, formatTimestamp } from "../shared/format";
import { ICONS } from "../shared/icons";
import { renderEmpty, renderGroup, renderIconButton, renderRow, renderSheet, rowIcon } from "../shared/ui";
import { renderAppFavicon, renderKnownAppIcon } from "./app-favicon";
import { assetColor } from "./assets";

export type AppsModel = Pick<PopupRuntimeState, "connectedOrigins" | "trustedDappPolicies" | "connectedDappMetadata" | "knownChainId" | "accounts">;

function overview(model: AppsModel, addresses?: AppAddresses): AppsOverview {
  const connections = model.connectedOrigins.map((origin): AppConnection => {
    const { name, iconUrl } = model.connectedDappMetadata[origin] ?? {};
    return { id: origin, url: origin, name, icon: iconUrl };
  });
  return appsOverview({ chainId: model.knownChainId, connections: connections.reverse(), addresses });
}

const KNOWN_ICONS = new Set(XIAN_APPS.map(({ icon }) => icon));

const appIcon = ({ icon, letter, host }: ConnectedApp): string =>
  icon && KNOWN_ICONS.has(icon) ? renderKnownAppIcon(icon) : renderAppFavicon({ letter, background: assetColor(host), iconUrl: icon });

/** Where the app is, unless its name says so already. */
const appHost = ({ name, host }: ConnectedApp): string | undefined => (name === host ? undefined : host);

function renderConnected(app: ConnectedApp): string {
  return renderRow({
    title: app.name,
    note: appHost(app),
    tag: app.url ? "a" : "div",
    leadHtml: appIcon(app),
    attributes: { href: app.url },
    actionsHtml: renderIconButton(APPS_TEXT.manage(app.name), ICONS.more, { "data-manage-app": app.connection.id })
  });
}

function renderListed(app: ListedApp): string {
  return renderRow({
    title: app.name,
    note: app.about,
    tag: "a",
    leadHtml: renderKnownAppIcon(app.icon),
    attributes: { href: app.url },
    endHtml: ICONS.externalLink
  });
}

const renderList = (apps: ListedApp[], title: string): string => (apps.length > 0 ? renderGroup(apps.map(renderListed).join(""), title) : "");

function renderConnectedList(connected: ConnectedApp[], showAll: boolean): string {
  if (connected.length === 0) return "";
  const shown = showAll ? connected : connected.slice(0, SHOWN_CONNECTED_APPS);
  const toggle = connected.length > SHOWN_CONNECTED_APPS
    ? `<button type="button" class="text-button" data-toggle-all-apps>${showAll ? APPS_TEXT.showFewer : APPS_TEXT.showAll(connected.length)}</button>`
    : "";
  return renderGroup(shown.map(renderConnected).join(""), APPS_TEXT.connected, toggle);
}

export function renderApps(model: AppsModel, { showAll, addresses }: { showAll: boolean; addresses?: AppAddresses }): string {
  const { connected, apps, developers, empty } = overview(model, addresses);
  return `
    <div class="page">
      <h1 class="tab-title">Apps</h1>
      ${renderConnectedList(connected, showAll)}
      ${renderList(apps, APPS_TEXT.apps)}
      ${renderList(developers, APPS_TEXT.developers)}
      ${empty ? renderEmpty(ICONS.grid, empty.title, empty.note) : ""}
      ${connected.length > 1 ? `<button type="button" class="button quiet" data-disconnect-all-prompt>${APPS_TEXT.disconnectAll}</button>` : ""}
    </div>
  `;
}

function renderRule(policy: AppsModel["trustedDappPolicies"][number], accounts: AppsModel["accounts"]): string {
  const { title, note, broad } = appRuleText(policy, formatTimestamp, accounts);
  return renderRow({
    title,
    note,
    tag: "div",
    className: "row-wrap",
    leadHtml: rowIcon(broad ? ICONS.alertTriangle : ICONS.shieldCheck),
    actionsHtml: `<button type="button" class="button small secondary" data-remove-trusted-policy="${escapeAttribute(policy.id)}">${APPS_TEXT.revoke}</button>`
  });
}

/** What a connected app may do, and the way to end it. Empty once the app is no longer connected. */
export function renderAppSheet(model: AppsModel, origin: string, addresses?: AppAddresses): string {
  const app = overview(model, addresses).connected.find(({ connection }) => connection.id === origin);
  if (!app) return "";
  const rules = model.trustedDappPolicies.filter((policy) => policy.origin === origin);
  const rights = [
    renderRow({ title: APPS_TEXT.seesAddress, tag: "div", leadHtml: rowIcon(ICONS.eye) }),
    renderRow({
      title: APPS_TEXT.asksToSign,
      note: rules.length > 0 ? APPS_TEXT.asksExcept : APPS_TEXT.asksAlways,
      tag: "div",
      leadHtml: rowIcon(ICONS.pencil)
    }),
    ...rules.map((policy) => renderRule(policy, model.accounts))
  ];
  const open = app.url
    ? `<a class="button" href="${escapeAttribute(app.url)}" target="_blank" rel="noopener">${escapeHtml(APPS_TEXT.open)}</a>`
    : "";
  return renderSheet({
    id: "app-title",
    title: app.name,
    note: appHost(app),
    leadHtml: appIcon(app),
    close: {},
    bodyHtml: `
      ${renderGroup(rights.join(""), APPS_TEXT.mayDo)}
      <div class="app-dialog-actions">
        <button type="button" class="button secondary danger-text" data-disconnect-origin="${escapeAttribute(origin)}" data-app-name="${escapeAttribute(app.name)}">${APPS_TEXT.disconnect}</button>
        ${open}
      </div>
    `
  });
}
