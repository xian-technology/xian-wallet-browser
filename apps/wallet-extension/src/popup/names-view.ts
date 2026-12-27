import { fixedUnits } from "@xian-tech/dex";
import { nameCalls, type NameCall, type NameOffer, type NftPicture } from "@xian-tech/client";
import { formatChiWithXianCost, type ApprovalContext, type WalletName, type WalletNames } from "@xian-tech/wallet-core";

import { renderAccountSeal } from "../shared/account-seal";
import { renderSeal } from "../shared/brand";
import { escapeHtml, formatKnownBalance } from "../shared/format";
import { ICONS } from "../shared/icons";
import {
  renderAttributes,
  renderCard,
  renderEmpty,
  renderFeeCard,
  renderGroup,
  renderPageHeader,
  renderRow,
  renderSummaryRow,
  rowIcon
} from "../shared/ui";

/** A change that costs the price of a name. */
export interface PaidNameChange {
  kind: "register" | "renew";
  name: string;
}

export type NameChange =
  | PaidNameChange
  | { kind: "choose" | "unpicture"; name: string }
  | { kind: "picture"; name: string; picture: NftPicture };

/** Where the user is on the names page. */
export type NamesStep =
  | { at: "list" }
  | { at: "name"; name: string }
  | { at: "offer"; change: PaidNameChange }
  | { at: "pictures"; name: string }
  | {
      at: "review";
      change: NameChange;
      from: NamesStep;
      estimate: { estimated: number; supply: number };
      chiRate: number | null;
      context: ApprovalContext;
    }
  | { at: "sending"; label: string };

export interface NamesModel {
  account: string;
  /** In XIAN. */
  balance: string | null;
  step: NamesStep;
  /** Null on a network without a registry, undefined until it is known. */
  offer: NameOffer | null | undefined;
  owned: WalletNames | null;
  pictures: NftPicture[] | null;
  error: string | null;
  busy: boolean;
}

interface ChangeText {
  title: string;
  send: string;
  sending: string;
  done: string;
  failed: string;
}

export const CHANGE_TEXT: Record<NameChange["kind"], ChangeText> = {
  register: { title: "Register this name", send: "Register name", sending: "Registering", done: "Name registered.", failed: "The name was not registered." },
  renew: { title: "Renew this name", send: "Renew name", sending: "Renewing", done: "Name renewed.", failed: "The name was not renewed." },
  choose: { title: "Show this name for your account", send: "Use this name", sending: "Choosing", done: "This is your name now.", failed: "Your name did not change." },
  picture: { title: "Set this picture", send: "Set picture", sending: "Setting the picture of", done: "Picture set.", failed: "The picture was not set." },
  unpicture: { title: "Remove the picture", send: "Remove picture", sending: "Removing the picture of", done: "Picture removed.", failed: "The picture was not removed." }
};

export function callOf(change: NameChange): NameCall {
  switch (change.kind) {
    case "register":
      return nameCalls.register(change.name);
    case "renew":
      return nameCalls.renew(change.name);
    case "choose":
      return nameCalls.choose(change.name);
    case "picture":
      return nameCalls.picture(change.name, change.picture.avatar);
    case "unpicture":
      return nameCalls.picture(change.name, null);
  }
}

export function isPaid(change: NameChange): change is PaidNameChange {
  return change.kind === "register" || change.kind === "renew";
}

export function isApproved(offer: NameOffer): boolean {
  return fixedUnits(offer.approved) >= fixedUnits(offer.price);
}

export function renderNames(model: NamesModel): string {
  const { step } = model;
  switch (step.at) {
    case "list":
      return renderList(model);
    case "name":
      return renderName(model, step.name);
    case "offer":
      return renderOffer(model, step.change);
    case "pictures":
      return renderPictures(model, step.name);
    case "review":
      return renderReview(model, step);
    case "sending":
      return `<div class="working" role="status">${renderSeal("seal-lg is-working")}<p>${escapeHtml(step.label)}…</p></div>`;
  }
}

const period = (days: number) => (days === 1 ? "1 day" : `${days} days`);
const terms = (offer: NameOffer) => `${offer.price} XIAN for ${period(offer.days)}`;
const day = (time: number) => new Date(time).toLocaleDateString(undefined, { dateStyle: "medium" });
const DAY_MS = 86_400_000;
const expiresSoon = ({ expires }: WalletName) => expires !== null && expires - Date.now() <= 30 * DAY_MS;
const page = (headerHtml: string, bodyHtml: string) => `<div class="page">${headerHtml}${bodyHtml}</div>`;
const subPage = (title: string, bodyHtml: string) => page(renderPageHeader(title, { "data-names-back": true }), bodyHtml);

function renderList(model: NamesModel): string {
  return page(renderPageHeader("Names", { "data-settings-back": true }), renderListBody(model));
}

function renderListBody(model: NamesModel): string {
  const { offer, owned, error } = model;
  if (error !== null && !owned) {
    return `
      <div class="banner banner-warning">The names could not be loaded. ${escapeHtml(error)}</div>
      <button type="button" class="button secondary" data-names-retry>Try again</button>
    `;
  }
  if (offer === undefined || !owned) {
    return `<div class="rows is-loading" role="status" aria-label="Loading names">${`<div class="row"><span class="skeleton row-icon"></span><span class="skeleton">Loading names</span></div>`.repeat(2)}</div>`;
  }
  return offer
    ? renderOwned(owned, model.account) + renderSearch(offer, owned.names.length === 0, model.busy)
    : renderEmpty(ICONS.tag, "No names here", "This network has no name registry.");
}

function renderOwned({ names, complete }: WalletNames, account: string): string {
  return `
    ${names.length > 0
      ? renderGroup(names.map((name) => renderNameRow(name, account)).join(""))
      : renderEmpty(ICONS.tag, "No names yet", "With a name, others can pay you without your address.")}
    ${complete ? "" : `<p class="hint">This node keeps no index, so names may be missing here. Look up a name of yours to add it.</p>`}
  `;
}

function renderSearch(offer: NameOffer, first: boolean, busy: boolean): string {
  const text = offer.open
    ? { title: first ? "Get a name" : "Get another name", hint: `A free name costs ${terms(offer)}. It has 3 to 32 characters: a to z and digits.` }
    : { title: "Look up a name", hint: "This network does not register new names at the moment." };
  return `
    <form id="name-form" class="s-card stack">
      <h2 class="s-card-title">${text.title}</h2>
      <label>Name <input id="name-text" class="mono" required maxlength="32" placeholder="e.g. alice" autocomplete="off" autocapitalize="off" spellcheck="false" /></label>
      <p class="hint">${escapeHtml(text.hint)}</p>
      <button type="submit" class="button${first && offer.open ? "" : " secondary"}" ${busy ? "disabled" : ""}>${busy ? `<span class="spinner"></span> Looking it up` : "Look up"}</button>
    </form>
  `;
}

function renderNameRow(name: WalletName, account: string): string {
  return renderRow({
    title: name.name,
    note: name.expires === null ? "Starts with the next block" : `Until ${day(name.expires)}`,
    leadHtml: renderAccountSeal(account, name.image),
    attention: expiresSoon(name) ? "Expires soon" : undefined,
    endHtml: `${name.primary ? `<span class="pill">Primary</span>` : ""}${ICONS.chevronRight}`,
    attributes: { "data-name-open": name.name }
  });
}

function renderName(model: NamesModel, text: string): string {
  const name = model.owned?.names.find((item) => item.name === text);
  if (!name) {
    return renderList(model);
  }
  return subPage(
    "Name",
    `
      <div class="statement">
        ${renderAccountSeal(model.account, name.image)}
        <strong>${escapeHtml(name.name)}</strong>
        <span class="muted">${name.expires === null ? "Registered" : `Yours until ${escapeHtml(day(name.expires))}`}</span>
        ${name.primary ? `<span class="pill">Primary name</span>` : ""}
      </div>
      ${name.expires === null ? `<div class="banner" role="status">The new period starts with the next block. You can change the name in a moment.</div>` : ""}
      ${expiresSoon(name) ? `<div class="banner banner-warning">This name expires soon. Renew it, or others can register it.</div>` : ""}
      ${renderGroup(renderNameActions(name, model))}
    `
  );
}

function renderNameActions(name: WalletName, { offer, busy }: NamesModel): string {
  const action = (title: string, note: string, icon: string, attribute: string) =>
    renderRow({
      title,
      note,
      leadHtml: rowIcon(icon),
      endHtml: ICONS.chevronRight,
      attributes: { [attribute]: name.name, disabled: name.expires === null || busy }
    });
  const renew = action("Renew", offer ? terms(offer) : "", ICONS.repeat, "data-name-renew");
  const rows = [
    name.primary ? "" : action("Use as my name", "Wallets show it instead of your address", ICONS.check, "data-name-choose"),
    action("Picture", "One of your NFTs", ICONS.sparkles, "data-name-pictures")
  ];
  return (expiresSoon(name) ? [renew, ...rows] : [...rows, renew]).join("");
}

const OFFER_TEXT = {
  register: { title: "Register", note: "This name is free" },
  renew: { title: "Renew", note: "Renew it before it expires, or others can register it" }
} as const;

function renderOffer(model: NamesModel, change: PaidNameChange): string {
  const { offer } = model;
  if (!offer) {
    return renderList(model);
  }
  const text = OFFER_TEXT[change.kind];
  const owned = model.owned?.names.find(({ name }) => name === change.name);
  return subPage(
    text.title,
    `
      <div class="statement">
        ${renderAccountSeal(model.account, owned?.image)}
        <strong>${escapeHtml(change.name)}</strong>
        <span class="muted">${text.note}</span>
      </div>
      ${renderCard(
        "",
        renderSummaryRow("Price", `${offer.price} XIAN`) +
          renderSummaryRow("Period", period(offer.days)) +
          renderSummaryRow("Yours until", day((owned?.expires ?? Date.now()) + offer.days * DAY_MS)) +
          renderSummaryRow("You have", formatKnownBalance(model.balance, undefined, "XIAN"))
      )}
      ${renderOfferStep(offer, model.busy)}
    `
  );
}

/** What comes next: the approval, or the review once the registry may take the price. */
function renderOfferStep(offer: NameOffer, busy: boolean): string {
  const step = isApproved(offer)
    ? { hint: "Step 2 of 2: the registry may take the price from your account. Next you see the fee.", button: "", action: "data-name-review", label: "Review" }
    : {
        hint: "Step 1 of 2: allow the registry to take the price from your account. Each step has a network fee.",
        button: "sign",
        action: "data-name-approve",
        label: `Approve ${offer.price} XIAN`
      };
  return `
    <p class="hint">${step.hint}</p>
    <footer class="page-actions">
      <button type="button" class="button secondary" data-names-back>Cancel</button>
      <button type="button" class="button ${step.button}" ${step.action} ${busy ? "disabled" : ""}>
        ${busy ? `<span class="spinner"></span> Estimating the fee` : escapeHtml(step.label)}
      </button>
    </footer>
  `;
}

function renderPictures({ pictures, owned, account, busy }: NamesModel, text: string): string {
  const avatar = owned?.names.find(({ name }) => name === text)?.avatar ?? null;
  return subPage(
    "Picture",
    `
      ${renderPictureTiles(pictures, avatar, account, busy)}
      ${avatar === null ? "" : renderGroup(renderRow({
        title: "Remove picture",
        note: "Your NFT stays yours",
        leadHtml: rowIcon(ICONS.trash),
        endHtml: ICONS.chevronRight,
        attributes: { "data-name-unpicture": text, disabled: busy }
      }))}
      <details ${pictures?.length === 0 ? `id="picture-only" open` : `id="picture-other"`} class="disclosure">
        <summary>Another NFT of yours</summary>
        <form id="picture-form" class="stack">
          <label>Collection and token <input id="picture-text" class="mono" required placeholder="con_collection/token" autocomplete="off" autocapitalize="off" spellcheck="false" /></label>
          <p class="hint">Its picture must be stored on the chain: wallets do not load pictures from the web for others.</p>
          <button type="submit" class="button secondary" ${busy ? "disabled" : ""}>Review</button>
        </form>
      </details>
    `
  );
}

function renderPictureTiles(pictures: NftPicture[] | null, avatar: string | null, account: string, busy: boolean): string {
  if (pictures === null) {
    return `<div class="banner" role="status"><span class="spinner"></span> Looking for your NFTs</div>`;
  }
  if (pictures.length === 0) {
    return renderEmpty(ICONS.sparkles, "No NFTs found", "If you own one, enter its collection and token below.");
  }
  const tiles = pictures.map((picture, index) => {
    const current = picture.avatar === avatar;
    const attributes = renderAttributes({
      "data-name-picture": index,
      title: picture.avatar.replace(/^xsc005:/, ""),
      "aria-current": current ? "true" : undefined,
      disabled: current || busy
    });
    return `<button type="button" class="picture-tile" ${attributes}>
      ${renderAccountSeal(account, picture.image)}
      <span>${escapeHtml(picture.title)}</span>
      ${current ? `<span class="pill">In use</span>` : ""}
    </button>`;
  });
  return `<section class="group"><div class="group-head"><h2 class="group-title">Your NFTs</h2></div><div class="picture-tiles">${tiles.join("")}</div></section>`;
}

function renderReview(model: NamesModel, { change, estimate, chiRate }: Extract<NamesStep, { at: "review" }>): string {
  const text = CHANGE_TEXT[change.kind];
  const call = callOf(change);
  const picture = change.kind === "picture" ? change.picture : null;
  return subPage(
    "Review",
    `
      <div class="statement">
        ${renderAccountSeal(model.account, picture?.image)}
        <span class="muted">${escapeHtml(text.title)}</span>
        <strong>${escapeHtml(change.name)}</strong>
        ${picture ? `<span class="muted">${escapeHtml(picture.title)}</span>` : ""}
      </div>
      ${renderCard(
        "Transaction summary",
        (isPaid(change) && model.offer
          ? renderSummaryRow("Price", `${model.offer.price} XIAN`) + renderSummaryRow("Period", period(model.offer.days))
          : "") +
          (picture ? renderSummaryRow("Picture", picture.avatar, { monospace: true }) : "") +
          renderSummaryRow("Contract", call.contract) +
          renderSummaryRow("Function", call.function)
      )}
      ${renderFeeCard(formatChiWithXianCost(estimate.estimated, chiRate) ?? "Not available")}
      <footer class="page-actions">
        <button type="button" class="button secondary" data-names-back>Cancel</button>
        <button type="button" class="button sign" data-name-send>${text.send}</button>
      </footer>
    `
  );
}
