import type { NamedAccount } from "@xian-tech/client";
import type { PopupRuntimeState } from "../shared/messages";
import { truncateAddress } from "@xian-tech/wallet-core";

import { renderAccountSeal } from "../shared/account-seal";
import { escapeAttribute, escapeHtml } from "../shared/format";
import { ICONS } from "../shared/icons";
import { renderGroup, renderIconButton, renderRow, renderSheet, rowIcon, type Attributes } from "../shared/ui";

/** The frame around every page of the unlocked wallet. */

const NAV_TABS = [
  { tab: "home", label: "Home", icon: ICONS.home },
  { tab: "activity", label: "Activity", icon: ICONS.clock },
  { tab: "apps", label: "Apps", icon: ICONS.grid },
  { tab: "security", label: "Settings", icon: ICONS.settings }
] as const;
export type NavTab = (typeof NAV_TABS)[number]["tab"];

/** A page of the wallet: which one, and how many steps below its tab. */
export interface View {
  key: string;
  depth: number;
}

/** How the next page comes in, or null when the same page is only drawn again. */
export function enterDirection(from: View | null, to: View): "forward" | "back" | "fade" | null {
  if (from?.key === to.key) {
    return null;
  }
  if (!from || from.depth === to.depth) {
    return "fade";
  }
  return to.depth > from.depth ? "forward" : "back";
}

type ShownAccount = PopupRuntimeState["accounts"][number];

/** An account may be in the list twice, with its old and its new address. */
export const isActiveAccount = (state: PopupRuntimeState, { index, publicKey }: ShownAccount): boolean =>
  index === state.activeAccountIndex && publicKey === state.publicKey;

export function activeAccount(state: PopupRuntimeState): ShownAccount | undefined {
  return state.accounts.find((account) => isActiveAccount(state, account)) ?? state.accounts[0];
}

/** What a tap on an account in a list needs to use it. */
export const switchAttributes = (state: PopupRuntimeState, account: ShownAccount): Attributes => ({
  "data-switch-account": account.index,
  "data-address": account.publicKey,
  "aria-current": isActiveAccount(state, account) ? "true" : undefined
});

export const NO_ADDRESS = "No address on this network";
export const renderAddAccount = (): string =>
  renderRow({ title: "Add account", leadHtml: rowIcon(ICONS.plus), attributes: { "data-add-account-prompt": true } });
export const ACCOUNT_FILE_PAGE = "protect.html#file";
export const renderOpenAccountFile = (): string =>
  renderRow({ title: "Open an account from a file", tag: "a", leadHtml: rowIcon(ICONS.fileLock), endHtml: ICONS.externalLink, attributes: { href: ACCOUNT_FILE_PAGE } });

const imageOf = (account: string | undefined, profile: NamedAccount | null): string | null =>
  profile?.account === account ? profile?.image ?? null : null;

export function renderHeader(state: PopupRuntimeState, profile: NamedAccount | null = null): string {
  const account = activeAccount(state);
  const name = `${renderAccountSeal(account?.publicKey ?? "", imageOf(account?.publicKey, profile))}<span class="header-name">${escapeHtml(account?.name ?? "Account")}</span>`;
  const network = state.activeNetworkName ?? "Network";
  return `
    <header class="wallet-header">
      <button type="button" class="header-account" data-toggle-account-menu aria-haspopup="dialog" title="Switch account">${name}${ICONS.chevronDown}</button>
      <button type="button" class="chip header-network" data-open-networks data-status="${state.networkStatus}" title="${escapeAttribute(`Network: ${network}`)}">
        <span class="status-dot" aria-hidden="true"></span><span class="header-name">${escapeHtml(network)}</span>
      </button>
      ${renderIconButton("Refresh", ICONS.refresh, { "data-refresh": true })}
      ${renderIconButton("Lock wallet", ICONS.lock, { "data-lock": true })}
    </header>
  `;
}

export function renderNav(active: string, previous: string): string {
  const indexOf = (tab: string) => Math.max(0, NAV_TABS.findIndex((item) => item.tab === tab));
  return `
    <nav class="wallet-nav" style="--from: ${indexOf(previous)}; --to: ${indexOf(active)}">
      ${NAV_TABS.map(
        ({ tab, label, icon }) =>
          `<button type="button" class="nav-item" data-tab="${tab}" ${tab === active ? 'aria-current="page"' : ""}>${icon}<span>${label}</span></button>`
      ).join("")}
    </nav>
  `;
}

export function renderAccountsSheet(state: PopupRuntimeState, profile: NamedAccount | null = null): string {
  const accounts = state.accounts.map((account) => renderRow({
    title: account.name,
    note: account.publicKey ? truncateAddress(account.publicKey) : NO_ADDRESS,
    noteMono: Boolean(account.publicKey),
    leadHtml: renderAccountSeal(account.publicKey ?? "", imageOf(account.publicKey, profile)),
    endHtml: isActiveAccount(state, account) ? `<span class="row-check">${ICONS.check}</span>` : "",
    attributes: switchAttributes(state, account)
  }));
  const manage = renderRow({
    title: "Manage accounts",
    leadHtml: rowIcon(ICONS.pencil),
    attributes: { "data-settings-page": "accounts" }
  });
  return renderSheet({
    id: "accounts-title",
    title: "Accounts",
    bodyHtml: renderGroup(accounts.join("")) + renderGroup(renderAddAccount() + renderOpenAccountFile() + manage),
    close: { "data-toggle-account-menu": true }
  });
}
