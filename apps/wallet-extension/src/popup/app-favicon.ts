import { escapeAttribute, escapeHtml } from "../shared/format";

/** The icon of an app that the wallet knows: it is part of the wallet, so it is there at once. */
export const renderKnownAppIcon = (icon: string): string =>
  `<img class="app-icon" src="${escapeAttribute(icon)}" alt="" width="36" height="36" />`;

/**
 * A connected dapp's icon frame: the dapp's own icon (collected from its page)
 * over a letter placeholder. Without an icon only the placeholder shows; no
 * third-party favicon service is asked, so nobody learns which dapps the user
 * connected.
 */
export function renderAppFavicon(icon: {
  letter: string;
  background: string;
  iconUrl: string | undefined;
}): string {
  const image = icon.iconUrl
    ? `<img class="app-favicon" data-app-favicon src="${escapeAttribute(icon.iconUrl)}" alt="" width="32" height="32" />`
    : "";
  return `<div class="app-favicon-frame" style="--app-favicon-bg: ${escapeAttribute(icon.background)}">
          <span class="app-favicon-placeholder" aria-hidden="true">${escapeHtml(icon.letter)}</span>
          ${image}
        </div>`;
}
