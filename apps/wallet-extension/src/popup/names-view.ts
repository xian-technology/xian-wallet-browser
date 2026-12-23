import { fixedUnits } from "@xian-tech/dex";
import { nameCalls, type NameCall, type NameOffer, type NftPicture } from "@xian-tech/client";
import { formatChiWithXianCost, type ApprovalContext, type WalletName, type WalletNames } from "@xian-tech/wallet-core";

import { renderAccountSeal } from "../shared/account-seal";
import { renderSeal } from "../shared/brand";
import { escapeHtml, formatBalance } from "../shared/format";
import { ICONS } from "../shared/icons";
import {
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
      return renderPictures(model);
    case "review":
      return renderReview(model, step);
    case "sending":
      return `<div class="working" role="status">${renderSeal("seal-lg is-working")}<p>${escapeHtml(step.label)}…</p></div>`;
  }
}

const period = (days: number) => (days === 1 ? "1 day" : `${days} days`);
const terms = (offer: NameOffer) => `${offer.price} XIAN for ${period(offer.days)}`;
const day = (time: number) => new Date(time).toLocaleDateString(undefined, { dateStyle: "medium" });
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
    ? renderOwned(owned, model.account) + renderSearch(offer, model.busy)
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

function renderSearch(offer: NameOffer, busy: boolean): string {
  return `
    <form id="name-form" class="s-card stack">
      <h2 class="s-card-title">Find a name</h2>
      <label>Name <input id="name-text" class="mono" required maxlength="32" placeholder="e.g. alice" autocomplete="off" autocapitalize="off" spellcheck="false" /></label>
      <p class="hint">${offer.open
        ? `A free name costs ${escapeHtml(terms(offer))}. It has 3 to 32 characters: a to z and digits.`
        : "This network does not register new names at the moment."}</p>
      <button type="submit" class="button secondary" ${busy ? "disabled" : ""}>${busy ? `<span class="spinner"></span> Looking it up` : "Look up"}</button>
    </form>
  `;
}

function renderNameRow(name: WalletName, account: string): string {
  return renderRow({
    title: name.name,
    note: name.expires === null ? "Starts with the next block" : `Until ${day(name.expires)}`,
    leadHtml: renderAccountSeal(account, name.image),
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
      </div>
      ${name.expires === null ? `<div class="banner" role="status">The new period starts with the next block. You can change the name in a moment.</div>` : ""}
      ${renderGroup(renderNameActions(name, model))}
      ${name.primary ? `<p class="hint">This is your primary name. Wallets show it instead of your address.</p>` : ""}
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
  const pictures = name.avatar === null
    ? action("Set a picture", "One of your NFTs", ICONS.sparkles, "data-name-pictures")
    : action("Change picture", "One of your NFTs", ICONS.sparkles, "data-name-pictures") +
      action("Remove picture", "Your NFT stays yours", ICONS.trash, "data-name-unpicture");
  return (name.primary ? "" : action("Use as my name", "Wallets show it instead of your address", ICONS.check, "data-name-choose")) +
    pictures +
    action("Renew", offer ? terms(offer) : "", ICONS.repeat, "data-name-renew");
}

const OFFER_TEXT = {
  register: { title: "Register", note: "This name is free", period: "Period" },
  renew: { title: "Renew", note: "Renew it before it expires, or others can register it", period: "Adds" }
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
          renderSummaryRow(text.period, period(offer.days)) +
          (owned?.expires ? renderSummaryRow("Expires", day(owned.expires)) : "") +
          renderSummaryRow("You have", `${formatBalance(model.balance ?? "0", undefined)} XIAN`)
      )}
      ${renderOfferStep(offer, model.busy)}
    `
  );
}

/** What comes next: the approval, or the review once the registry may take the price. */
function renderOfferStep(offer: NameOffer, busy: boolean): string {
  const step = isApproved(offer)
    ? { hint: "The registry may take the price from your account. Next you see the fee.", button: "", action: "data-name-review", label: "Review" }
    : {
        hint: "Two steps, each with a network fee: allow the registry to take the price, then review and send.",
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

function renderPictures({ pictures, account, busy }: NamesModel): string {
  const rows = (pictures ?? []).map((picture, index) =>
    renderRow({
      title: picture.title,
      note: picture.avatar.replace(/^xsc005:/, ""),
      noteMono: true,
      leadHtml: renderAccountSeal(account, picture.image),
      endHtml: ICONS.chevronRight,
      attributes: { "data-name-picture": index, disabled: busy }
    })
  );
  return subPage(
    "Picture",
    `
      ${pictures === null
        ? `<div class="banner" role="status"><span class="spinner"></span> Looking for your NFTs</div>`
        : rows.length > 0
          ? renderGroup(rows.join(""), "Your NFTs")
          : renderEmpty(ICONS.sparkles, "No NFTs found", "If you own one, enter its collection and token below.")}
      <form id="picture-form" class="s-card stack">
        <h2 class="s-card-title">Another NFT of yours</h2>
        <label>Collection and token <input id="picture-text" class="mono" required placeholder="con_collection/token" autocomplete="off" autocapitalize="off" spellcheck="false" /></label>
        <p class="hint">Its picture must be stored on the chain: wallets do not load pictures from the web for others.</p>
        <button type="submit" class="button secondary" ${busy ? "disabled" : ""}>Review</button>
      </form>
    `
  );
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
