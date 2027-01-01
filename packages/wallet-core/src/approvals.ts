import { chiEstimateMargin, encodeRuntime } from "@xian-tech/client";
import { isTreasuryPayoutCall, type TreasuryPayoutView, type XianProviderRequest } from "@xian-tech/provider";

import { budgetXian, formatXianFee, type WalletFeePolicy } from "./fees.js";
import type {
  ApprovalDetail,
  ApprovalKind,
  ApprovalTrustSuggestion,
  ApprovalView,
  PendingApprovalRecord,
  StoredProviderRequest
} from "./types.js";
import {
  HIDDEN_CHARACTERS_WARNING,
  revealHiddenCharacters
} from "./text-safety.js";

/** Only a pending request can own a review and only until it is claimed. */
export function isAwaitingApproval(
  request: StoredProviderRequest | undefined, approvalId: string, origin: string
): boolean {
  return request?.status === "pending" && !request.execution &&
    request.approvalId === approvalId && request.origin === origin;
}

function prettyJson(value: unknown): string {
  return JSON.stringify(JSON.parse(encodeRuntime(value)), null, 2);
}

function payloadForRequest(request: XianProviderRequest): unknown {
  if (Array.isArray(request.params)) {
    return request.params[0] ?? null;
  }
  return request.params ?? null;
}

function stringifyValue(value: unknown): string {
  if (value == null) {
    return "Not provided";
  }
  if (typeof value === "string") {
    return value;
  }
  if (
    typeof value === "number" ||
    typeof value === "bigint" ||
    typeof value === "boolean"
  ) {
    return String(value);
  }
  return prettyJson(value);
}

function numericValue(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "bigint") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (typeof value === "string" && /^-?\d+(?:\.\d+)?$/.test(value.trim())) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function exactIntegerValue(value: unknown): bigint | null {
  if (typeof value === "bigint") {
    return value;
  }
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) {
    return BigInt(value.trim());
  }
  return null;
}

/** A number as the wallet writes every amount: 1,234.5, whatever the browser's language. */
export function formatNumber(
  value: number | bigint,
  options: Intl.NumberFormatOptions = { maximumFractionDigits: 8 }
): string {
  return typeof value === "bigint" ? value.toLocaleString("en-US") : value.toLocaleString("en-US", options);
}

function formatChiAmount(value: unknown, chi: number | null): string {
  const exactChi = exactIntegerValue(value);
  if (exactChi != null) {
    return formatNumber(exactChi);
  }
  return chi == null ? stringifyValue(value) : formatNumber(chi);
}

export function formatChiWithXianCost(
  value: unknown,
  feePolicy: WalletFeePolicy | number | null | undefined
): string | null {
  if (
    value == null ||
    value === "" ||
    (typeof value === "number" && Number.isNaN(value))
  ) {
    return null;
  }

  const chi = numericValue(value);
  const formattedChi = formatChiAmount(value, chi);
  if (feePolicy && typeof feePolicy === "object" && chi !== null) {
    const amount = budgetXian(chi, feePolicy);
    const prefix = feePolicy.txFeeMode === "paid_metered" ? "~" : "";
    return `${formattedChi} (${prefix}${formatXianFee(amount)})`;
  }
  return legacyChiCost(formattedChi, chi, typeof feePolicy === "number" ? feePolicy : null);
}

// Existing library callers may still pass an explicit numeric rate.
function legacyChiCost(formattedChi: string, chi: number | null, chiRate: number | null): string {
  const cost = xianCost(chi, chiRate);
  return cost == null ? formattedChi : `${formattedChi} (~${formatNumber(cost)} XIAN)`;
}

/** Extra chi not worth a warning: half of the 10-chi margin a DEX adds to a swap. */
const ACCEPTED_EXTRA_CHI = 5;

export type UnusedChiSeverity = "none" | "caution" | "high";

export interface UnusedChiCost {
  supplied: number;
  estimated: number;
  /** Supplied chi the call leaves unused. */
  unused: number;
  /** What the unused chi costs: half of it, rounded down (execution revision 14). */
  extraChi: number;
  /** none: at most ACCEPTED_EXTRA_CHI or half the margin; high: the extra at least doubles the fee. */
  severity: UnusedChiSeverity;
}

function isChiCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/**
 * What a chi limit costs beyond what the call needs: a paid transaction pays
 * the chi it uses plus half of the chi it supplies but leaves unused.
 */
export function unusedChiCost(input: {
  supplied: number;
  estimated: number;
  /** The margin the wallet itself would add for this call. */
  margin?: number;
}): UnusedChiCost | null {
  const { supplied, estimated, margin = 0 } = input;
  if (!isChiCount(supplied) || !isChiCount(estimated)) {
    return null;
  }
  const unused = Math.max(supplied - estimated, 0);
  const extraChi = Math.floor(unused / 2);
  const accepted = Math.max(ACCEPTED_EXTRA_CHI, Math.floor(margin / 2));
  const severity = extraChi <= accepted ? "none" : extraChi >= estimated ? "high" : "caution";
  return { supplied, estimated, unused, extraChi, severity };
}

/** The sentence that tells the user what the unused chi costs, or null when nothing does. */
export function unusedChiWarning(
  cost: UnusedChiCost,
  feePolicy: WalletFeePolicy | number | null | undefined
): string | null {
  if (cost.severity === "none" || !feePolicy || (typeof feePolicy === "object" && feePolicy.txFeeMode === "free_metered")) {
    return null;
  }
  const extra = formatChiWithXianCost(cost.extraChi, feePolicy);
  const needed = `${formatNumber(cost.estimated)} chi`;
  if (cost.severity === "high") {
    const multiple = formatNumber(Math.round(cost.supplied / cost.estimated));
    return `This chi limit is ${multiple}x what the call needs (${needed}). Half of unused chi is charged: about ${extra} extra.`;
  }
  return `This chi limit leaves ${formatNumber(cost.unused)} chi unused. Half of unused chi is charged: about ${extra} more than the call needs (${needed}).`;
}

/** The XIAN that `chi` costs at `chiRate` chi per XIAN, or null when it has no finite value. */
function xianCost(chi: number | null, chiRate: number | null | undefined): number | null {
  if (chi == null || typeof chiRate !== "number" || !Number.isFinite(chiRate) || chiRate <= 0) {
    return null;
  }
  const cost = chi / chiRate;
  return Number.isFinite(cost) ? cost : null;
}

function compactDetail(
  label: string,
  value: unknown,
  options?: {
    monospace?: boolean;
    tone?: ApprovalDetail["tone"];
  }
): ApprovalDetail | null {
  if (
    value == null ||
    value === "" ||
    (typeof value === "number" && Number.isNaN(value))
  ) {
    return null;
  }

  return {
    label,
    value: stringifyValue(value),
    monospace: options?.monospace,
    tone: options?.tone
  };
}

function siteDetail(approval: PendingApprovalRecord): ApprovalDetail | null {
  return compactDetail("Site", approval.origin, { monospace: true });
}

function compactDetails(
  details: Array<ApprovalDetail | null>
): ApprovalDetail[] {
  return details.filter((detail): detail is ApprovalDetail => detail != null);
}

function trustedDappSuggestion(
  contract: string,
  fn: string,
  requestLabel: string
): ApprovalTrustSuggestion {
  const target = `${contract}.${fn}`;
  return {
    label: `Auto-approve this exact ${target}`,
    description:
      `For the next 30 days, this site can repeat matching ${requestLabel} with the same arguments on this account and network.`,
    broadLabel: `Auto-approve any ${target}`,
    broadDescription:
      `For the next 30 days, this site can send matching ${requestLabel} even if recipients, amounts, routes, or other arguments change.`,
    broadWarning:
      "Broad auto-approval can move funds or execute contract logic without another prompt. Use it only for dapps you fully trust.",
    exactScope: "exact",
    broadScope: "any"
  };
}

function payloadRecord(payload: unknown): Record<string, unknown> {
  return typeof payload === "object" && payload != null
    ? (payload as Record<string, unknown>)
    : {};
}

function nestedOrSelf(
  root: Record<string, unknown>,
  key: string
): Record<string, unknown> {
  const nested = root[key];
  return typeof nested === "object" && nested != null
    ? (nested as Record<string, unknown>)
    : root;
}

/** `payload[key]` when it is an object, else the payload itself (flat request shapes). */
function requestPart(payload: unknown, key: "tx" | "intent" | "options"): Record<string, unknown> {
  return nestedOrSelf(payloadRecord(payload), key);
}

function messagePreview(message: string): string {
  if (message.length <= 160) {
    return message;
  }
  return `${message.slice(0, 157)}...`;
}

export function approvalKindFromMethod(method: string): ApprovalKind {
  switch (method) {
    case "xian_requestAccounts":
      return "connect";
    case "xian_switchChain":
      return "switchChain";
    case "xian_signMessage":
      return "signMessage";
    case "xian_signTransaction":
      return "signTransaction";
    case "xian_sendTransaction":
      return "sendTransaction";
    case "xian_sendCall":
      return "sendCall";
    case "xian_watchAsset":
      return "watchAsset";
    default:
      throw new Error(`unsupported approval method: ${method}`);
  }
}

export interface ApprovalViewOptions {
  account?: string;
  chainId?: string;
  targetChainId?: string;
  feePolicy?: WalletFeePolicy | null;
  /** @deprecated Pass the complete policy when available. */
  chiRate?: number | null;
  /** The simulated chi of a transaction whose chi limit the site chose. */
  estimatedChi?: number | null;
  /** What a call about a payout of the treasury pays: its arguments only have the number. */
  payout?: TreasuryPayoutView | null;
}

// Every builder lists its details and highlights, even when empty.
type ApprovalViewBody = Omit<
  ApprovalView,
  "id" | "origin" | "kind" | "account" | "chainId" | "createdAt" | "details" | "highlights"
> & { details: ApprovalDetail[]; highlights: string[] };

type ApprovalViewBuilder = (
  approval: PendingApprovalRecord,
  payload: unknown,
  options: ApprovalViewOptions | undefined
) => ApprovalViewBody;

function connectView(
  approval: PendingApprovalRecord,
  _payload: unknown,
  options: ApprovalViewOptions | undefined
): ApprovalViewBody {
  return {
    title: "Connect wallet",
    description:
      "Allow this site to view your active address and request wallet actions.",
    approveLabel: "Connect",
    details: compactDetails([
      siteDetail(approval),
      compactDetail("Account", options?.account, { monospace: true }),
      compactDetail("Network", options?.chainId),
      compactDetail("Access", "View your address and request approvals")
    ]),
    highlights: [
      "Connection does not send a transaction or move funds.",
      "Future signing and transaction requests will still need explicit approval."
    ],
    warnings: [
      "Only connect sites you trust. You can revoke site access from the wallet at any time."
    ],
    payload: prettyJson({
      origin: approval.origin,
      account: options?.account ?? null,
      chainId: options?.chainId ?? null
    }),
    payloadLabel: "Connection request"
  };
}

function requestedChainId(
  payload: unknown,
  options: ApprovalViewOptions | undefined
): string | undefined {
  const chainId = payloadRecord(payload).chainId;
  return options?.targetChainId ?? (typeof chainId === "string" ? chainId : undefined);
}

function switchChainView(
  approval: PendingApprovalRecord,
  payload: unknown,
  options: ApprovalViewOptions | undefined
): ApprovalViewBody {
  const targetChainId = requestedChainId(payload, options);
  return {
    title: "Switch network",
    description:
      "Allow this site to change the wallet network used by every connected site.",
    approveLabel: "Switch network",
    details: compactDetails([
      siteDetail(approval),
      compactDetail("Account", options?.account, { monospace: true }),
      compactDetail("Current network", options?.chainId),
      compactDetail("Requested network", targetChainId)
    ]),
    highlights: [
      `Switch from ${stringifyValue(options?.chainId)} to ${stringifyValue(
        targetChainId
      )}`
    ],
    warnings: [
      "Switching changes the signing and transaction context for all connected sites."
    ],
    payload: prettyJson({
      origin: approval.origin,
      account: options?.account ?? null,
      fromChainId: options?.chainId ?? null,
      toChainId: targetChainId ?? null
    }),
    payloadLabel: "Network switch request"
  };
}

function signMessageView(
  approval: PendingApprovalRecord,
  payload: unknown,
  options: ApprovalViewOptions | undefined
): ApprovalViewBody {
  const message =
    typeof payload === "object" && payload != null
      ? String((payload as { message?: unknown }).message ?? "")
      : String(payload ?? "");
  return {
    title: "Sign message",
    description:
      "Review the exact message carefully. Message signing should never be used as a substitute for transaction approval.",
    approveLabel: "Sign message",
    details: compactDetails([
      siteDetail(approval),
      compactDetail("Account", options?.account, { monospace: true }),
      compactDetail("Network", options?.chainId),
      compactDetail("Length", `${message.length} characters`),
      compactDetail("Preview", messagePreview(message))
    ]),
    highlights: message.length > 0 ? [messagePreview(message)] : [],
    warnings: [
      "Do not sign messages you do not understand.",
      "Never sign a message that looks like a transaction payload or seed phrase request."
    ],
    payload: message,
    payloadLabel: "Full message"
  };
}

function exactMarkerText(value: Record<string, unknown>): string | null {
  const keys = Object.keys(value);
  if (keys.length !== 1) {
    return null;
  }
  const marker = value.__fixed__ ?? value.__big_int__;
  return typeof marker === "string" ? marker : null;
}

function argumentText(value: unknown): string {
  if (value === null) {
    return "null";
  }
  if (typeof value === "object" && !Array.isArray(value)) {
    const marker = exactMarkerText(value as Record<string, unknown>);
    if (marker != null) {
      return marker;
    }
  }
  return stringifyValue(value);
}

function argumentDetails(kwargs: unknown): ApprovalDetail[] {
  if (typeof kwargs !== "object" || kwargs == null || Array.isArray(kwargs)) {
    return [];
  }
  return Object.entries(kwargs).map(([name, value]) => ({
    label: `Argument: ${name}`,
    value: argumentText(value),
    monospace: true
  }));
}

function preparedTransactionDetails(
  approval: PendingApprovalRecord,
  txPayload: Record<string, unknown>,
  options: ApprovalViewOptions | undefined,
  chiTone: ApprovalDetail["tone"]
): ApprovalDetail[] {
  return compactDetails([
    siteDetail(approval),
    compactDetail("Sender", txPayload.sender, { monospace: true }),
    compactDetail("Contract", txPayload.contract, { monospace: true }),
    compactDetail("Function", txPayload.function),
    compactDetail("Network", txPayload.chain_id ?? options?.chainId),
    compactDetail("Nonce", txPayload.nonce),
    compactDetail(
      "Chi",
      formatChiWithXianCost(txPayload.chi_supplied, options?.feePolicy ?? options?.chiRate),
      { tone: chiTone }
    ),
    ...argumentDetails(txPayload.kwargs)
  ]);
}

function targetTrustSuggestion(
  target: Record<string, unknown>,
  requestLabel: string
): ApprovalTrustSuggestion | undefined {
  return typeof target.contract === "string" &&
    typeof target.function === "string" &&
    !isTreasuryPayoutCall({ contract: target.contract, function: target.function })
    ? trustedDappSuggestion(target.contract, target.function, requestLabel)
    : undefined;
}

interface PreparedTransactionWording {
  title: string;
  description: string;
  approveLabel: string;
  chiTone: ApprovalDetail["tone"];
  highlights: (txPayload: Record<string, unknown>) => string[];
  warning: string;
  trustLabel: string;
}

function preparedTransactionView(
  wording: PreparedTransactionWording
): ApprovalViewBuilder {
  return (approval, payload, options) => {
    const txPayload = nestedOrSelf(requestPart(payload, "tx"), "payload");
    return {
      title: wording.title,
      description: wording.description,
      approveLabel: wording.approveLabel,
      details: preparedTransactionDetails(approval, txPayload, options, wording.chiTone),
      highlights: wording.highlights(txPayload),
      warnings: [wording.warning],
      trustSuggestion: targetTrustSuggestion(txPayload, wording.trustLabel),
      payload: prettyJson(payload),
      payloadLabel: "Raw transaction"
    };
  };
}

const signTransactionView = preparedTransactionView({
  title: "Sign prepared transaction",
  description:
    "The site already prepared a full transaction payload. Verify the sender, target contract, function, and chi budget before signing.",
  approveLabel: "Sign transaction",
  chiTone: undefined,
  highlights: (txPayload) => [targetLabel(txPayload)],
  warning:
    "Prepared transactions may perform arbitrary contract actions. Inspect the raw payload if anything looks unfamiliar.",
  trustLabel: "prepared-signature requests"
});

const sendTransactionView = preparedTransactionView({
  title: "Send prepared transaction",
  description:
    "The site supplied a full unsigned transaction. Approving will sign and broadcast it from your wallet.",
  approveLabel: "Send transaction",
  chiTone: "warning",
  highlights: () => ["This request can broadcast immediately after approval."],
  warning: "Broadcasting a transaction may move funds or execute irreversible contract logic.",
  trustLabel: "prepared-transaction broadcasts"
});

const SEND_CALL_INTENT_WARNING =
  "The wallet will fill the sender and nonce at approval time. Confirm the contract and arguments match your intent.";
const UNKNOWN_CHI_WARNING =
  "The wallet could not estimate chi for this call. The chi limit will be chosen when it is sent.";

function intentKwargs(
  intent: Record<string, unknown>
): Record<string, unknown> | undefined {
  return typeof intent.kwargs === "object" && intent.kwargs != null
    ? (intent.kwargs as Record<string, unknown>)
    : undefined;
}

function targetLabel(target: Record<string, unknown>): string {
  return `${stringifyValue(target.contract ?? "unknown")}.${stringifyValue(
    target.function ?? "unknown"
  )}`;
}

function sendCallChiDetail(
  chi: unknown,
  options: ApprovalViewOptions | undefined,
  unusedCost: UnusedChiCost | null
): ApprovalDetail | null {
  return chi == null || chi === ""
    ? compactDetail("Chi", "Not estimated", { tone: "danger" })
    : compactDetail("Chi", formatChiWithXianCost(chi, options?.feePolicy ?? options?.chiRate), {
        tone: unusedCost?.severity === "high" ? "danger" : "warning"
      });
}

/** What the site's chi limit costs beyond the simulated need, when both are known. */
function siteChiCost(
  chi: unknown,
  intent: Record<string, unknown>,
  options: ApprovalViewOptions | undefined
): UnusedChiCost | null {
  if (options?.feePolicy?.txFeeMode === "free_metered") return null;
  return typeof chi === "number" && typeof options?.estimatedChi === "number"
    ? unusedChiCost({
        supplied: chi,
        estimated: options.estimatedChi,
        margin: chiEstimateMargin({ contract: String(intent.contract), function: String(intent.function) })
      })
    : null;
}

function sendCallView(
  approval: PendingApprovalRecord,
  payload: unknown,
  options: ApprovalViewOptions | undefined
): ApprovalViewBody {
  const intent = requestPart(payload, "intent");
  const kwargs = intentKwargs(intent);
  const chi = intent.chiSupplied ?? intent.chi;
  const unusedCost = siteChiCost(chi, intent, options);
  const chiDetail = sendCallChiDetail(chi, options, unusedCost);
  const chiKnown = chi != null && chi !== "";
  const unusedWarning = unusedCost ? unusedChiWarning(unusedCost, options?.feePolicy ?? options?.chiRate) : null;
  return {
    title: "Send contract call",
    description:
      "The wallet will prepare, sign, and broadcast this intent on your behalf using the active account and latest nonce.",
    approveLabel: "Approve call",
    details: compactDetails([
      siteDetail(approval),
      compactDetail("Account", options?.account, { monospace: true }),
      compactDetail("Contract", intent.contract),
      compactDetail("Function", intent.function),
      compactDetail("Network", intent.chainId ?? options?.chainId),
      chiDetail,
      compactDetail(
        "Arguments",
        kwargs ? `${Object.keys(kwargs).length} field(s)` : undefined
      ),
      ...argumentDetails(kwargs)
    ]),
    highlights: [targetLabel(intent)],
    warnings: [
      SEND_CALL_INTENT_WARNING,
      ...(chiKnown ? [] : [UNKNOWN_CHI_WARNING]),
      ...(unusedWarning ? [unusedWarning] : [])
    ],
    // An auto-approval rule needs a chi cap, so none is offered without one.
    trustSuggestion: chiKnown
      ? targetTrustSuggestion(intent, "contract calls")
      : undefined,
    payload: prettyJson(payload),
    payloadLabel: "Raw call intent"
  };
}

function watchAssetView(
  approval: PendingApprovalRecord,
  payload: unknown,
  _options: ApprovalViewOptions | undefined
): ApprovalViewBody {
  const asset = requestPart(payload, "options");
  return {
    title: "Add asset to wallet",
    description:
      "Allow this site to add an asset to your wallet list. This does not verify the asset’s legitimacy.",
    approveLabel: "Add asset",
    details: compactDetails([
      siteDetail(approval),
      compactDetail("Name", asset.name),
      compactDetail("Symbol", asset.symbol),
      compactDetail("Contract", asset.contract, { monospace: true }),
      compactDetail("Decimals", asset.decimals)
    ]),
    highlights: [
      "Always verify the asset contract from an independent trusted source."
    ],
    warnings: [
      "Token metadata can be spoofed. Matching names and symbols do not prove authenticity."
    ],
    payload: prettyJson(payload),
    payloadLabel: "Asset metadata"
  };
}

const APPROVAL_VIEW_BUILDERS: Record<ApprovalKind, ApprovalViewBuilder> = {
  connect: connectView,
  switchChain: switchChainView,
  signMessage: signMessageView,
  signTransaction: signTransactionView,
  sendTransaction: sendTransactionView,
  sendCall: sendCallView,
  watchAsset: watchAssetView
};

function revealHiddenText(body: ApprovalViewBody): ApprovalViewBody {
  const details = body.details.map((detail) => ({
    ...detail,
    label: revealHiddenCharacters(detail.label),
    value: revealHiddenCharacters(detail.value)
  }));
  const highlights = body.highlights.map(revealHiddenCharacters);
  const payload = revealHiddenCharacters(body.payload);
  const revealed =
    payload !== body.payload ||
    JSON.stringify([details, highlights]) !==
      JSON.stringify([body.details, body.highlights]);
  return {
    ...body,
    details,
    highlights,
    payload,
    warnings: revealed
      ? [HIDDEN_CHARACTERS_WARNING, ...(body.warnings ?? [])]
      : body.warnings
  };
}

function withPayout(body: ApprovalViewBody, payout: TreasuryPayoutView | null | undefined): ApprovalViewBody {
  if (!payout) {
    return body;
  }
  const [site, ...rest] = body.details;
  return {
    ...body,
    title: payout.title,
    description: payout.description,
    details: [site!, ...payout.facts, ...rest],
    warnings: [...(payout.warning ? [payout.warning] : []), ...(body.warnings ?? [])]
  };
}

export function buildApprovalView(
  approval: PendingApprovalRecord,
  options?: ApprovalViewOptions
): ApprovalView {
  const body = withPayout(
    APPROVAL_VIEW_BUILDERS[approval.kind](approval, payloadForRequest(approval.request), options),
    options?.payout
  );
  return {
    id: approval.id,
    origin: approval.origin,
    kind: approval.kind,
    ...revealHiddenText(body),
    account: options?.account,
    chainId: options?.chainId,
    createdAt: approval.createdAt
  };
}
