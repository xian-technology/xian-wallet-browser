import { stakeAmountText } from "@xian-tech/client";
import type { PopupState } from "@xian-tech/wallet-core";

import { renderSeal } from "../shared/brand";
import { ICONS } from "../shared/icons";
import type { WalletShellMode } from "../shared/preferences";
import type { Theme } from "../shared/theme";
import { renderGroup, renderRow, rowIcon } from "../shared/ui";

/** The pages behind the settings list. */
export const SETTINGS_PAGES = [
  "accounts",
  "names",
  "staking",
  "contacts",
  "phrase",
  "privateKey",
  "backup",
  "hybrid",
  "networks",
  "currency",
  "appearance",
  "window",
  "remove"
] as const;
export type SettingsPage = (typeof SETTINGS_PAGES)[number];

export const SETTINGS_TITLES: Record<SettingsPage, string> = {
  accounts: "Accounts",
  names: "Names",
  staking: "Staking",
  contacts: "Contacts",
  phrase: "Recovery phrase",
  privateKey: "Private key",
  backup: "Encrypted backup",
  hybrid: "Hybrid account keys",
  networks: "Networks",
  currency: "Currency",
  appearance: "Appearance",
  window: "Open wallet in",
  remove: "Remove wallet"
};

export const THEME_LABELS: Record<Theme, string> = { system: "System", light: "Light", dark: "Dark" };
export const SHELL_MODE_LABELS: Record<WalletShellMode, string> = { popup: "Popup", sidePanel: "Side panel" };

const DOCS_URL = "https://docs.xian.technology/tools/xian-wallet-browser";
const NETWORK_ATTENTION: Record<PopupState["networkStatus"], string | undefined> = {
  ready: undefined,
  unreachable: "Unreachable",
  mismatch: "Wrong chain"
};

export interface SettingsModel {
  accountCount: number;
  contactCount: number;
  /** The primary name of the account in use. */
  accountName: string | null;
  /** Stake that is free and not in the wallet yet, in XIAN. */
  stakeToFetch: string | null;
  hasRecoveryPhrase: boolean;
  /** New accounts have none that another wallet could read. */
  hasPrivateKey: boolean;
  phraseUnsaved: boolean;
  autoLock: boolean;
  networkName: string;
  networkStatus: PopupState["networkStatus"];
  explorerUrl: string | null;
  currency: string;
  theme: Theme;
  shellMode: WalletShellMode;
  version: string;
}

type SettingsTarget = { page: SettingsPage } | { href: string } | { toggle: "autoLock"; on: boolean };

export interface SettingsRow {
  title: string;
  icon: string;
  target: SettingsTarget;
  note?: string;
  value?: string;
  attention?: string;
}

export interface SettingsGroup {
  title: string;
  rows: SettingsRow[];
}

function pageRow(page: SettingsPage, icon: string, rest: Partial<SettingsRow> = {}): SettingsRow {
  return { title: SETTINGS_TITLES[page], icon, target: { page }, ...rest };
}

/** What the settings list holds, by category. Options this wallet lacks are left out. */
export function settingsGroups(model: SettingsModel): SettingsGroup[] {
  return [
    {
      title: "Wallet",
      rows: [
        pageRow("accounts", ICONS.layers, { value: String(model.accountCount) }),
        pageRow("names", ICONS.tag, { value: model.accountName ?? undefined }),
        pageRow("staking", ICONS.zap, { attention: model.stakeToFetch ? `${stakeAmountText(model.stakeToFetch)} XIAN free` : undefined }),
        pageRow("contacts", ICONS.contacts, { value: model.contactCount ? String(model.contactCount) : undefined }),
        { title: "Private XIAN", icon: ICONS.veil, target: { href: "private-payments.html#manage" } }
      ]
    },
    {
      title: "Backup",
      rows: [
        ...(model.hasRecoveryPhrase
          ? [pageRow("phrase", ICONS.list, { attention: model.phraseUnsaved ? "Not saved yet" : undefined })]
          : []),
        ...(model.hasPrivateKey ? [pageRow("privateKey", ICONS.key)] : []),
        pageRow("backup", ICONS.fileLock)
      ]
    },
    {
      title: "Security",
      rows: [
        {
          title: "Auto-lock",
          note: "After 5 minutes without activity",
          icon: ICONS.timer,
          target: { toggle: "autoLock", on: model.autoLock }
        },
        ...(model.hasRecoveryPhrase
          ? [{ title: "Change keys", note: "If somebody saw your recovery phrase", icon: ICONS.key, target: { href: "protect.html#keys" } }]
          : []),
        pageRow("hybrid", ICONS.shieldCheck)
      ]
    },
    {
      title: "Network",
      rows: [
        pageRow("networks", ICONS.network, {
          value: model.networkName,
          attention: NETWORK_ATTENTION[model.networkStatus]
        }),
        ...(model.explorerUrl
          ? [{ title: "Block explorer", icon: ICONS.globe, target: { href: model.explorerUrl } }]
          : [])
      ]
    },
    {
      title: "Preferences",
      rows: [
        pageRow("currency", ICONS.coins, { value: model.currency }),
        pageRow("appearance", ICONS.palette, { value: THEME_LABELS[model.theme] }),
        pageRow("window", ICONS.panel, { value: SHELL_MODE_LABELS[model.shellMode] })
      ]
    },
    {
      title: "About",
      rows: [{ title: "Help and guides", icon: ICONS.book, target: { href: DOCS_URL } }]
    }
  ];
}

function renderSettingsRow({ target, icon, ...row }: SettingsRow): string {
  const shared = { ...row, leadHtml: rowIcon(icon) };
  if ("page" in target) {
    return renderRow({ ...shared, endHtml: ICONS.chevronRight, attributes: { "data-settings-page": target.page } });
  }
  if ("href" in target) {
    return renderRow({ ...shared, tag: "a", endHtml: ICONS.externalLink, attributes: { href: target.href } });
  }
  return renderRow({
    ...shared,
    endHtml: `<span class="switch" aria-hidden="true"></span>`,
    attributes: { role: "switch", "aria-checked": String(target.on), "data-toggle-auto-lock": true }
  });
}

export function renderSettingsRoot(model: SettingsModel): string {
  return `
    <div class="page settings">
      <h1 class="tab-title">Settings</h1>
      ${settingsGroups(model)
        .map((group) => renderGroup(group.rows.map(renderSettingsRow).join(""), group.title))
        .join("")}
      <div class="stack">
        <button type="button" class="button secondary" data-lock>${ICONS.lock} Lock wallet</button>
        <button type="button" class="button quiet danger-text" data-settings-page="remove">Remove wallet</button>
      </div>
      <p class="settings-version">${renderSeal()} Xian Wallet ${model.version}</p>
    </div>
  `;
}

/** A page that picks one of a few values. */
export function renderChoices<T extends string>(
  labels: Record<T, string>,
  current: T,
  attribute: string,
  icons: Record<T, string>
): string {
  return renderGroup(
    (Object.keys(labels) as T[])
      .map((choice) =>
        renderRow({
          title: labels[choice],
          leadHtml: rowIcon(icons[choice]),
          endHtml: choice === current ? `<span class="row-check">${ICONS.check}</span>` : "",
          attributes: { [attribute]: choice, "aria-pressed": String(choice === current) }
        })
      )
      .join("")
  );
}
