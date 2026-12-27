import {
  awaitsPayout,
  costWarning,
  daysText,
  stakeAmountText,
  stakeFacts,
  stakingCalls,
  stakingRoom,
  takeOutFacts,
  validatorStatus,
  type LeavingStake,
  type OwnStake,
  type StakePosition,
  type StakingCall,
  type StakingOverview,
  type StakingRoom,
  type StakingValidator
} from "@xian-tech/client";
import { formatChiWithXianCost, truncateAddress, type ApprovalContext } from "@xian-tech/wallet-core";

import { renderAccountSeal } from "../shared/account-seal";
import { renderSeal } from "../shared/brand";
import { escapeHtml } from "../shared/format";
import { ICONS } from "../shared/icons";
import { renderCard, renderEmpty, renderFeeCard, renderGroup, renderPageHeader, renderRow, renderSummaryRow, rowIcon } from "../shared/ui";

/** Rows of a long list that are drawn at once. */
export const ROWS_AT_ONCE = 25;

export interface AmountAction {
  kind: "stake" | "takeOut";
  validator: string;
  amount: string;
}

export type StakingAction = AmountAction | { kind: "collect"; validator: string } | { kind: "fetch"; id: number };

/** Where the user is on the staking page. */
export type StakingStep =
  | { at: "list" }
  | { at: "choose" }
  | { at: "validator"; account: string }
  | { at: "amount"; kind: AmountAction["kind"]; account: string }
  /** The first of the two transactions of staking. */
  | { at: "allow"; action: AmountAction; from: StakingStep }
  | {
      at: "review";
      action: StakingAction;
      from: StakingStep;
      estimate: { estimated: number; supply: number };
      chiRate: number | null;
      context: ApprovalContext;
    }
  | { at: "sending"; label: string };

export interface StakingModel {
  /** In XIAN; null while it is unknown. */
  balance: string | null;
  chiRate: number | null;
  step: StakingStep;
  /** Null on a network without staking, undefined until it is known. */
  overview: StakingOverview | null | undefined;
  /** Null if the node keeps no history, undefined until it is known. */
  received: string | null | undefined;
  /** How many rows of a list are shown. */
  limit: number;
  error: string | null;
  busy: boolean;
}

export const ACTION_TEXT: Record<StakingAction["kind"], { title: string; sending: string; done: string; failed: string }> = {
  stake: { title: "Stake", sending: "Staking", done: "Staked.", failed: "Nothing was staked." },
  takeOut: { title: "Take out", sending: "Taking out", done: "On its way out. Come back when it is free.", failed: "Nothing was taken out." },
  collect: { title: "Collect rewards", sending: "Collecting the rewards", done: "Rewards collected.", failed: "The rewards were not collected." },
  fetch: { title: "Move to wallet", sending: "Moving it to your wallet", done: "It is in your wallet.", failed: "It was not moved." }
};

export function callOf(action: StakingAction): StakingCall {
  switch (action.kind) {
    case "stake":
      return stakingCalls.stake(action.validator, action.amount);
    case "takeOut":
      return stakingCalls.takeOut(action.validator, action.amount);
    case "collect":
      return stakingCalls.collect(action.validator);
    case "fetch":
      return stakingCalls.fetch(action.id);
  }
}

export function positionWith(overview: StakingOverview, account: string): StakePosition | undefined {
  return overview.positions.find(({ validator }) => validator.account === account);
}

/** How much can be staked with a validator, or null while balance or fees are unknown. `chi` is the exact cost, once known. */
export function roomFor({ balance, chiRate, overview }: Pick<StakingModel, "balance" | "chiRate" | "overview">, account: string, chi?: number): StakingRoom | null {
  if (balance === null || chiRate === null || !overview) return null;
  const others = overview.positions.filter(({ validator, amount }) => validator.account !== account && amount !== "0");
  return stakingRoom({ balance, chiRate, stakes: others.length + 1, chi });
}

export function renderStaking(model: StakingModel): string {
  const { step, overview } = model;
  if (step.at === "sending") {
    return `<div class="working" role="status">${renderSeal("seal-lg is-working")}<p>${escapeHtml(step.label)}…</p></div>`;
  }
  return (overview && renderStep(model, overview, step)) ||
    page(renderPageHeader("Staking", { "data-settings-back": true }), overview ? renderOverview(model, overview) : renderMissing(model));
}

/** A step below the overview, or null if what it is about is gone. */
function renderStep(model: StakingModel, overview: StakingOverview, step: Exclude<StakingStep, { at: "sending" }>): string | null {
  switch (step.at) {
    case "list":
      return null;
    case "choose":
      return subPage("Choose a validator", renderChoice(model, overview));
    case "review":
      return renderReview(model, overview, step);
    default: {
      const account = step.at === "allow" ? step.action.validator : step.account;
      const validator = overview.validators.find((entry) => entry.account === account);
      if (!validator) return null;
      if (step.at === "validator") return subPage("Validator", renderValidator(model, overview, validator));
      return step.at === "amount"
        ? subPage(ACTION_TEXT[step.kind].title, renderAmountForm(model, overview, validator, step.kind))
        : subPage("Stake", renderAllow(model, overview, validator, step.action));
    }
  }
}

const page = (headerHtml: string, bodyHtml: string) => `<div class="page">${headerHtml}${bodyHtml}</div>`;
const subPage = (title: string, bodyHtml: string) => page(renderPageHeader(title, { "data-staking-back": true }), bodyHtml);
const xian = (amount: string) => `${stakeAmountText(amount)} XIAN`;
const moment = (time: number) => new Date(time).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const nameOf = ({ name, account }: StakingValidator) => name ?? truncateAddress(account);
const warning = (text: string | null) => (text ? `<div class="banner banner-warning">${escapeHtml(text)}</div>` : "");
const renderFacts = (facts: string[]) => `<ul class="facts">${facts.map((fact) => `<li>${escapeHtml(fact)}</li>`).join("")}</ul>`;

function renderMissing({ overview, error }: StakingModel): string {
  if (overview === null) return renderEmpty(ICONS.layers, "No staking here", "This network has no staking that the wallet can use.");
  if (error !== null) {
    return `
      <div class="banner banner-warning">Your stake could not be loaded, so its amounts are unknown. ${escapeHtml(error)}</div>
      <button type="button" class="button secondary" data-staking-retry>Try again</button>
    `;
  }
  return `<div class="rows is-loading" role="status" aria-label="Loading your stake">${`<div class="row"><span class="skeleton row-icon"></span><span class="skeleton">Loading your stake</span></div>`.repeat(3)}</div>`;
}

/* ── Overview ──────────────────────────────────────────────── */

function renderOverview(model: StakingModel, overview: StakingOverview): string {
  const { positions, leaving, own } = overview;
  const ready = leaving.filter((entry) => awaitsPayout(entry));
  const waiting = leaving.filter((entry) => !ready.includes(entry));
  return `
    ${renderList(ready.map((entry) => renderLeaving(entry, model.busy)), "Ready to move to your wallet", model.limit)}
    ${positions.length + leaving.length > 0
      ? renderTotals(model, overview)
      : renderEmpty(ICONS.layers, "Nothing staked yet", "Stake XIAN with a validator, one of the computers that run the network, and get a part of the fees people pay.")}
    ${renderList(positions.map(renderPosition), "Your stake", positions.length)}
    ${renderList(waiting.map((entry) => renderLeaving(entry, model.busy)), "On its way out", model.limit)}
    ${own ? renderOwn(own) : ""}
    <footer class="page-actions">
      <button type="button" class="button" data-stake-choose>Stake XIAN</button>
    </footer>
  `;
}

function renderList(rows: string[], title: string, limit: number): string {
  if (rows.length === 0) return "";
  const more = rows.length > limit
    ? renderRow({ title: "Show more", note: `${rows.length - limit} more`, leadHtml: rowIcon(ICONS.list), endHtml: ICONS.chevronDown, attributes: { "data-staking-more": true } })
    : "";
  return renderGroup(rows.slice(0, limit).join("") + more, title);
}

function renderTotals({ received }: StakingModel, { totals }: StakingOverview): string {
  const past = received === undefined ? "…" : received === null ? "unknown" : xian(received);
  return renderCard(
    "",
    renderSummaryRow("Staked", xian(totals.staked)) +
      renderSummaryRow("Rewards to collect", xian(totals.rewards)) +
      renderSummaryRow("On its way out", xian(totals.leaving)) +
      renderSummaryRow("Rewards received so far", past)
  ) + (received === null ? `<p class="hint">This node keeps no history, so it can't tell how much you have received so far.</p>` : "");
}

function renderPosition({ validator, amount, rewards }: StakePosition): string {
  const { label, text } = validatorStatus(validator);
  return renderRow({
    title: nameOf(validator),
    note: `${xian(amount)} · Rewards ${stakeAmountText(rewards)}`,
    leadHtml: renderAccountSeal(validator.account),
    attention: text ? label : undefined,
    endHtml: ICONS.chevronRight,
    attributes: { "data-stake-validator": validator.account }
  });
}

/** Taken out stake: when it is free, why it is not, or the button that fetches it. */
function renderLeaving(entry: LeavingStake, busy: boolean): string {
  const from = entry.own ? "your own stake" : nameOf(entry.validator);
  const row = { title: xian(entry.amount), leadHtml: rowIcon(ICONS.timer) };
  if (awaitsPayout(entry)) {
    return renderRow({
      ...row,
      note: `Free. From ${from}`,
      endHtml: `<span class="pill pill-seal">Move to wallet</span>`,
      attributes: { "data-stake-fetch": entry.id, disabled: busy }
    });
  }
  return renderRow({ ...row, note: `${waitText(entry)} From ${from}`, tag: "div" });
}

function waitText({ amount, validator, free, days }: LeavingStake): string {
  if (amount === "0") return "Penalties took all of it.";
  if (free === null) return `Free in ${daysText(days)}, the date comes with the next block.`;
  return validator.penalty && free <= Date.now()
    ? "Held back until a penalty is decided."
    : `Free on ${moment(free)}.`;
}

function renderOwn({ validator, amount, bonus, bonusUntil }: OwnStake): string {
  const { label, text } = validatorStatus(validator);
  return renderCard(
    "Your own validator",
    renderSummaryRow("Own stake", xian(amount)) +
      (bonus === "0" || bonusUntil === null ? "" : renderSummaryRow("Locked part", `${xian(bonus)} until ${moment(bonusUntil)}`)) +
      renderSummaryRow("Stake of everybody", xian(validator.total)) +
      renderSummaryRow("State", label, text ? { tone: "warning" } : {})
  ) + `<p class="hint">This account is a validator itself. Its own stake is managed with the validator's tools, not here.</p>`;
}

/* ── Validators ────────────────────────────────────────────── */

function renderChoice({ limit }: StakingModel, { validators }: StakingOverview): string {
  const row = (validator: StakingValidator) => {
    const { label, text } = validatorStatus(validator);
    return renderRow({
      title: nameOf(validator),
      note: `Keeps ${validator.fee} % · ${stakeAmountText(validator.total)} XIAN staked${validator.name ? ` · ${truncateAddress(validator.account)}` : ""}`,
      leadHtml: renderAccountSeal(validator.account),
      attention: text ? label : undefined,
      endHtml: ICONS.chevronRight,
      attributes: { "data-stake-validator": validator.account, disabled: !validator.open }
    });
  };
  const open = validators.filter((validator) => validator.open);
  const closed = validators.filter((validator) => !validator.open);
  if (validators.length === 0) return renderEmpty(ICONS.layers, "No validators", "Nobody else runs a validator on this network yet.");
  return `
    <p class="hint">Validators run the network. Each keeps a part of the rewards for itself. Anybody can choose any name, so compare the address if you look for somebody you know.</p>
    ${renderList(open.map(row), "", limit)}
    ${renderList(closed.map(row), "Take no new stake now", limit)}
  `;
}

function renderValidator({ busy }: StakingModel, overview: StakingOverview, validator: StakingValidator): string {
  const position = positionWith(overview, validator.account);
  const { label, text } = validatorStatus(validator);
  const action = (title: string, note: string, icon: string, attribute: string, disabled = false) =>
    renderRow({ title, note, leadHtml: rowIcon(icon), endHtml: ICONS.chevronRight, attributes: { [attribute]: validator.account, disabled: disabled || busy } });
  const actions = [
    validator.open ? action(position ? "Stake more" : "Stake here", "XIAN from your wallet", ICONS.plus, "data-stake-add") : "",
    position && position.rewards !== "0" ? action("Collect rewards", xian(position.rewards), ICONS.sparkles, "data-stake-collect") : "",
    position ? action("Take out", `Free after ${daysText(overview.terms.days)}`, ICONS.arrowDown, "data-stake-out", validator.penalty) : ""
  ].join("");
  return `
    <div class="statement">
      ${renderAccountSeal(validator.account)}
      <strong>${escapeHtml(nameOf(validator))}</strong>
      ${position ? `<span class="muted">You have ${escapeHtml(xian(position.amount))} here</span>` : ""}
    </div>
    ${warning(text)}
    ${actions ? renderGroup(actions) : ""}
    ${position ? renderCard("Your stake", renderPositionRows(position)) : ""}
    ${renderCard(
      "Validator",
      renderSummaryRow("State", label) +
        renderSummaryRow("Keeps of the rewards", `${validator.fee} %`) +
        renderSummaryRow("Stake of everybody", xian(validator.total)) +
        renderSummaryRow("Address", validator.account, { monospace: true })
    )}
  `;
}

function renderPositionRows({ amount, rewards, rewardsTo }: StakePosition): string {
  return renderSummaryRow("Worth now", xian(amount)) +
    renderSummaryRow("Rewards to collect", xian(rewards)) +
    (rewardsTo ? renderSummaryRow("Rewards go to", rewardsTo, { monospace: true, tone: "warning" }) : "");
}

/* ── One step at a time ────────────────────────────────────── */

function renderAmountForm(model: StakingModel, overview: StakingOverview, validator: StakingValidator, kind: AmountAction["kind"]): string {
  const position = positionWith(overview, validator.account);
  const { hint, all } = kind === "stake" ? stakeLimits(model, validator) : takeOutLimits(position);
  if (!all) return hint;
  return `
    <form id="stake-form" class="s-card stack">
      <label>Amount in XIAN <input id="stake-amount" type="text" inputmode="decimal" required placeholder="0" autocomplete="off" /></label>
      ${hint}
      ${all}
      <button type="submit" class="button" ${model.busy ? "disabled" : ""}>${model.busy ? `<span class="spinner"></span> Working out the fee` : "Next"}</button>
    </form>
    ${renderCard("", renderSummaryRow(kind === "stake" ? "With" : "From", nameOf(validator)) + (position ? renderPositionRows(position) : ""))}
    ${position && position.rewards !== "0" ? `<p class="hint">The open rewards are paid out as well.</p>` : ""}
  `;
}

interface Limits {
  hint: string;
  /** The button that takes the most, or "" if no amount is possible. */
  all: string;
}

function stakeLimits(model: StakingModel, { account }: StakingValidator): Limits {
  const room = roomFor(model, account);
  if (!room) {
    const text = "Your balance or the network fee is unknown at the moment, so the wallet can't tell how much has to stay for fees.";
    return { hint: `${warning(text)}<button type="button" class="button secondary" data-staking-retry>Try again</button>`, all: "" };
  }
  const stays = `${xian(room.reserve)} stay in your wallet, so that you can always pay for taking it out again`;
  if (room.max === "0") {
    return { hint: warning(`You have ${xian(model.balance!)}. Staking costs up to ${xian(room.fee)}, and ${stays}. So there is nothing left to stake.`), all: "" };
  }
  return {
    hint: `<p class="hint">You can stake up to ${escapeHtml(xian(room.max))}. ${escapeHtml(stays)}, and staking costs up to ${escapeHtml(xian(room.fee))}.</p>`,
    all: `<button type="button" class="text-button" data-stake-most="${escapeHtml(room.max)}">Use the most</button>`
  };
}

function takeOutLimits(position: StakePosition | undefined): Limits {
  return position
    ? { hint: `<p class="hint">You have ${escapeHtml(xian(position.amount))} here.</p>`, all: `<button type="button" class="button secondary" data-stake-everything>Take out everything</button>` }
    : { hint: warning("You have no stake here."), all: "" };
}

function renderAllow(model: StakingModel, overview: StakingOverview, validator: StakingValidator, { amount }: AmountAction): string {
  const room = roomFor(model, validator.account);
  return `
    ${renderStatement("You stake", xian(amount), `with ${nameOf(validator)}`)}
    ${renderFacts(stakeFacts(overview.terms, validator))}
    ${warning(validatorStatus(validator).text)}
    ${warning(costWarning("stake", amount, 0, model.chiRate))}
    ${renderCard("", room ? renderSummaryRow("Fees of both steps", `up to ${xian(room.fee)}`) + renderSummaryRow("Stays for taking out", `at least ${xian(room.reserve)}`) : renderSummaryRow("Fees", "unknown"))}
    <p class="hint">Step 1 of 2: allow the staking contract to take exactly this amount. Nothing is staked before step 2.</p>
    ${renderActions(`Allow ${xian(amount)}`, "data-stake-allow", model.busy)}
  `;
}

function renderReview(model: StakingModel, overview: StakingOverview, step: Extract<StakingStep, { at: "review" }>): string {
  const { action, estimate, chiRate } = step;
  const about = subject(overview, action);
  if (!about) return subPage("Review", warning("This has changed in the meantime. Go back and look again."));
  const send = action.kind === "stake" || action.kind === "takeOut" ? `${ACTION_TEXT[action.kind].title} ${xian(action.amount)}` : ACTION_TEXT[action.kind].title;
  const call = callOf(action);
  return subPage(
    "Review",
    `
      ${renderStatement(...about.statement)}
      ${renderFacts(about.facts)}
      ${about.warnings.map(warning).join("")}
      ${warning(costWarning(action.kind, about.amount, estimate.supply, chiRate))}
      ${renderCard("Transaction summary", about.rows + renderSummaryRow("Contract", call.contract) + renderSummaryRow("Function", call.function))}
      ${renderFeeCard(formatChiWithXianCost(estimate.estimated, chiRate) ?? "Not available")}
      ${action.kind === "stake" ? `<p class="hint">Step 2 of 2: this stakes the amount.</p>` : ""}
      ${renderActions(send, "data-stake-send", model.busy)}
    `
  );
}

interface Subject {
  statement: [title: string, amount: string, note: string];
  /** What the step moves, to compare it with the fee. */
  amount: string;
  facts: string[];
  warnings: (string | null)[];
  rows: string;
}

/** What a review says about an action, or null if there is nothing to act on anymore. */
function subject(overview: StakingOverview, action: StakingAction): Subject | null {
  if (action.kind === "fetch") {
    const entry = overview.leaving.find(({ id }) => id === action.id);
    return entry ? {
      statement: ["You move to your wallet", xian(entry.amount), ""],
      amount: entry.amount,
      facts: ["After this you can spend it like the rest of your balance."],
      warnings: [],
      rows: renderSummaryRow("From", entry.own ? "Your own stake" : nameOf(entry.validator))
    } : null;
  }
  const validator = overview.validators.find(({ account }) => account === action.validator);
  const position = positionWith(overview, action.validator);
  if (!validator || (!position && action.kind !== "stake")) return null;
  const rewards = position && position.rewards !== "0" ? position : null;
  const paid = rewards
    ? renderSummaryRow(action.kind === "collect" ? "Rewards" : "Rewards paid as well", `at least ${xian(rewards.rewards)}`) +
      (rewards.rewardsTo ? renderSummaryRow("Rewards go to", rewards.rewardsTo, { monospace: true, tone: "warning" }) : "")
    : "";
  switch (action.kind) {
    case "stake":
      return {
        statement: ["You stake", xian(action.amount), `with ${nameOf(validator)}`],
        amount: action.amount,
        facts: stakeFacts(overview.terms, validator),
        warnings: [validatorStatus(validator).text],
        rows: renderSummaryRow("With", nameOf(validator)) + paid
      };
    case "takeOut": {
      const { facts, warning: harm } = takeOutFacts(overview, position!, action.amount);
      return {
        statement: ["You take out", xian(action.amount), `from ${nameOf(validator)}`],
        amount: action.amount,
        facts,
        warnings: [harm],
        rows: renderSummaryRow("From", nameOf(validator)) + paid
      };
    }
    case "collect":
      return {
        statement: ["You collect", xian(position!.rewards), `from ${nameOf(validator)}`],
        amount: position!.rewards,
        facts: [position!.rewardsTo ? "The rewards go to the other address below, not to this account." : "The rewards go to your balance at once. Your stake stays where it is."],
        warnings: [],
        rows: renderSummaryRow("From", nameOf(validator)) + paid
      };
  }
}

function renderStatement(title: string, amount: string, note: string): string {
  return `
    <div class="statement">
      <span class="muted">${escapeHtml(title)}</span>
      <strong>${escapeHtml(amount)}</strong>
      ${note ? `<span class="muted">${escapeHtml(note)}</span>` : ""}
    </div>
  `;
}

function renderActions(label: string, attribute: string, busy: boolean): string {
  return `
    <footer class="page-actions">
      <button type="button" class="button secondary" data-staking-back>Cancel</button>
      <button type="button" class="button sign" ${attribute} ${busy ? "disabled" : ""}>${busy ? `<span class="spinner"></span> Working out the fee` : escapeHtml(label)}</button>
    </footer>
  `;
}
