import {
  PrivateWalletProduct,
  PrivatePaymentRefused,
  estimatePrivatePaymentChi,
  isPrivatePaymentCall,
  parsePrivateProfiles,
  readPublicXian,
  privatePaymentReceipt,
  recoverPrivatePayment,
  requirePrivatePaymentChi,
  type PrivateWalletCommand,
  type PrivateWalletPlatform
} from "@xian-tech/client/matrict-product";
import { ACCOUNT_TEXT, AccountUpgradeVault, FiatProblem, UpgradeError, XianAccount, accountWith, activeChain, askNetwork, canonicalAccountJson, exportAccountMaster, freePlace, loadDollarRate, loadXianDollars, missingAddressText, missingNewAccounts, privateKeyAccount, newAccountOf, nextAccount, parseKnownChains, shownAccounts, uncheckedAddressText, upgradeNotice, withNetworkFacts, withNewAccounts, withShownAddress, withUsableAddress, decodeRuntime, lookupAccount, nameOffer, nameStanding, ownedNames, ownedPicture, ownedPictures, parseAccountVault, rewardsReceived, stakeToFetch, stakingOverview, type FiatCurrency, type NameLookupClient, type OldAccountClient, type NameOffer, type NameOwnerClient, type NameStanding, type NamedAccount, type NftPicture, type StakingOverview } from "@xian-tech/client";
import { beginApprovalResolution, isApprovalResolutionActive } from "./approval-execution.js";
import {
  activityFromSubmission,
  publicTransactionActivity,
  publicSubmission,
  type TransactionActivity
} from "./transaction-activity.js";
import { parseWatchedAsset } from "./watched-asset.js";
import {
  chiToSupply,
  MAX_TX_CHI,
  type XianFeePolicy,
  createXianMessageSigningPayload,
  fixedValueText,
  prepareTransaction,
  type PreparedTransaction,
  type TransactionReceipt,
  type TransactionSubmission,
  type WaitForTxOptions,
  type XianSigner,
  Ed25519Signer,
  TokenNotFoundError,
  TransportError,
  XianClient
} from "@xian-tech/client";
import {
  assertExpectedSender,
  createXianDappPolicyForRequest,
  describeTreasuryPayout,
  findMatchingXianDappPolicy,
  parseXianDappAction,
  ProviderChainMismatchError,
  ProviderUnauthorizedError,
  ProviderUnsupportedMethodError,
  xianDappPoliciesHaveSameScope,
  XianProviderError,
  type BroadcastMode,
  type XianDappPolicy,
  type XianDappPolicyArgumentScope,
  type XianProviderRequest,
  type XianSignedTransaction,
  type XianTransactionIntent,
  type XianUnsignedTransaction,
  type XianWalletCapabilities,
  type XianWalletDescriptor,
  type XianWalletInfo,
  type XianWatchAssetRequest
} from "@xian-tech/provider";

import { approvalKindFromMethod, buildApprovalView, isAwaitingApproval } from "./approvals.js";
import { UNCOLLECTED_ANSWER_TTL_MS, assertRequestId, plainProviderRequest } from "./provider-request.js";
import { readFeePolicy, walletFeeEstimate, type WalletFeeEstimate, type WalletFeePolicy } from "./fees.js";
import { assertSimulationSucceeds } from "./simulation.js";
import {
  DEFAULT_NETWORK_PRESETS,
  DEFAULT_DASHBOARD_URL,
  DEFAULT_RPC_URL,
  LOCAL_NETWORK_PRESET_NAME,
  DEFAULT_WALLET_CAPABILITIES,
  LOCAL_NETWORK_PRESET_ID,
  MIN_WALLET_PASSWORD_LENGTH,
  UNLOCKED_SESSION_TIMEOUT_MS,
  PENDING_SEND_MS
} from "./constants.js";
import { assertRpcTransportAllowed } from "./network.js";
import {
  createWalletSessionKey,
  decryptSecretTextWithSessionKey,
  createWalletSecret,
  decryptMnemonicWithSessionKey,
  decryptPrivateKeyWithSessionKey,
  decryptWalletBackup,
  deriveWalletSessionKey,
  derivePrivateKeyFromMnemonic,
  encryptSecretTextWithSessionKey,
  encryptMnemonicWithSessionKey,
  encryptPrivateKeyWithSessionKey,
  encryptWalletBackupPayload,
  generateMnemonicPhrase,
  isUnsafeMessageToSign,
  mnemonicSeed
} from "./crypto.js";
import type {
  ApprovalContext,
  ApprovalNetworkContext,
  ApprovalView,
  PendingApprovalRecord,
  PersistedApproval,
  PopupState,
  ProviderRequestStartResult,
  ProviderRequestStatusResult,
  StoredProviderRequest,
  StoredUnlockedSession,
  StoredWalletState,
  WalletAccount,
  WalletActivityCall,
  WalletBackup,
  WalletBackupPayload,
  WalletKeyChange,
  WalletUpgrade,
  WalletControllerStore,
  WalletCreateResult,
  WalletDetectedAsset,
  WalletDexPairInfo,
  WalletDexSnapshot,
  WalletDexTokenInfo,
  WalletNames,
  WalletAssetBalanceSnapshot,
  WalletAssetNetworkState,
  WalletAssetNetworkStates,
  WalletConnectedDappMetadata,
  WalletNetworkPreset,
  WalletNetworkPresetInput,
  WalletNetworkStatus,
  WalletSerializedError,
  WalletSettingsInput,
  WalletSetupInput,
  WalletStateStore,
  WalletTransactionActivity
} from "./types.js";

class WalletIdentitySigner extends Ed25519Signer {
  constructor(key: string, private readonly identity: string) { super(key); }
  override get address(): string { return this.identity; }
  override signMessage(message: string): string {
    if (super.address !== this.identity) throw new Error("hybrid account requires transaction authorization");
    return super.signMessage(message);
  }
}

/** Signs for the account in use. `address` is its address on the active network. */
type WalletSigner = XianSigner & { readonly address: string; signMessage(message: string): string };

/** Stands in while the account has no address on the active network. Nothing can be signed then. */
const NO_ACCOUNT: WalletSigner = {
  address: "",
  getAddress: () => "",
  signMessage: () => { throw new ProviderUnauthorizedError(ACCOUNT_TEXT.waiting); }
};

interface RequestWaiter {
  resolve(value: unknown): void;
  reject(error: unknown): void;
}

const SAFE_CHAIN_ID_LOOKUP_TIMEOUT_MS = 2_000;
/** How long the wallet waits for what a network says about its accounts, before the first answer and after it. */
const FIRST_CONTACT_TIMEOUT_MS = 20_000;
const NEXT_CONTACT_TIMEOUT_MS = 2_000;
/** Pages ask for the state after every step; the answers about accounts are good for a moment. */
const CONTACT_FRESH_MS = 10_000;
const TRUSTED_DAPP_POLICY_TTL_MS = 30 * 24 * 60 * 60 * 1000;
// A site may have one connect prompt and a few other prompts open at a time.
const MAX_PENDING_APPROVALS_PER_ORIGIN = 3;

class ProviderRequestPendingError extends XianProviderError {
  constructor(message: string) {
    super(-32002, message);
  }
}
const MAX_DAPP_METADATA_TEXT_LENGTH = 120;
const MAX_DAPP_ICON_URL_LENGTH = 2048;
const DEX_ROUTER_CONTRACT = "con_dex";
const DEX_PAIRS_CONTRACT = "con_pairs";
const DEFAULT_DEX_FEE_BPS = 30;
const ZERO_DEX_FEE_BPS = 0;
const DEX_MAX_HOPS = 3;
const DEX_REQUIRED_SWAP_EXPORTS = new Set([
  "swapExactTokensForTokens",
  "swapExactTokensForTokensSupportingFeeOnTransferTokens"
]);

interface WalletSendOptions extends WaitForTxOptions {
  mode?: BroadcastMode;
  waitForTx?: boolean;
  onPreparedTransaction?: (prepared: PreparedTransaction) => Promise<void>;
}

function matchingReceipt(txHash: string | undefined, receipt?: TransactionReceipt): boolean {
  return !!txHash && typeof receipt?.success === "boolean" &&
    receipt.txHash?.toUpperCase() === txHash.toUpperCase();
}

function rejectedSubmission(result: TransactionSubmission, prepared?: WalletActivityCall): boolean {
  // A signed private payment without a definitive response still owns its nonce.
  if (result.admission === "unknown" && prepared && isPrivatePaymentCall(prepared)) return false;
  return result.admission === "rejected" || !result.submitted;
}

function sendNonceKey(chainId: string, sender: string, nonce: number | bigint): string {
  return JSON.stringify([chainId, sender, String(nonce)]);
}

function providerTransactionOutcome(result: TransactionSubmission) {
  if (matchingReceipt(result.txHash, result.receipt)) return { ...result, status: "committed" };
  if (rejectedSubmission(result)) return { ...result, status: "rejected" };
  if (!result.txHash) throw new Error("Submission returned no transaction hash");
  return { ...result, status: "pending", finalized: false, receipt: undefined };
}

export interface WalletNetworkClient {
  getTx?(hash:string):Promise<import("@xian-tech/client").TransactionReceipt>;
  getChainId(): Promise<string>;
  getNonce?(sender: string): Promise<number | bigint>;
  resetNonceReservation?(sender: string, chainId?: string): Promise<void>;
  getFeePolicy?(): Promise<XianFeePolicy>;
  getState?(contract: string, variable: string, keys?: string[]): Promise<unknown>;
  call?(request: {
    sender: string;
    contract: string;
    function: string;
    kwargs: Record<string, unknown>;
  }): Promise<unknown>;
  getBalance(address: string, options?: { contract?: string }): Promise<unknown>;
  getTokenBalances(
    address: string,
    options?: { limit?: number; offset?: number; includeZero?: boolean }
  ): Promise<{
    available: boolean;
    address: string;
    items: Array<{
      contract: string;
      balance: string | null;
      name: string | null;
      symbol: string | null;
      logoUrl: string | null;
    }>;
    total: number;
    limit: number;
    offset: number;
  }>;
  getTokenMetadata(contract: string): Promise<{
    contract: string;
    name: string | null;
    symbol: string | null;
    logoUrl: string | null;
    logoSvg: string | null;
  }>;
  estimateChi(request: {
    sender: string;
    contract: string;
    function: string;
    kwargs: Record<string, unknown>;
  }): Promise<{ estimated: number; simulation?: Record<string, unknown> }>;
  getContractMethods(contract: string): Promise<{ name: string; arguments: { name: string; type: string }[] }[]>;
  getContractSource?(contract: string): Promise<string | null>;
  getContractIr?(contract: string): Promise<string | null>;
  buildTx(intent: {
    sender: string;
    contract: string;
    function: string;
    kwargs: Record<string, unknown>;
    chainId?: string;
    chi?: number | bigint;
    chiSupplied?: number | bigint;
  }): Promise<XianUnsignedTransaction>;
  signTx(
    tx: XianUnsignedTransaction,
    signer: Ed25519Signer
  ): Promise<XianSignedTransaction>;
  broadcastTx(
    tx: XianSignedTransaction,
    options?: {
      mode?: BroadcastMode;
      waitForTx?: boolean;
      timeoutMs?: number;
      pollIntervalMs?: number;
    }
  ): Promise<TransactionSubmission>;
  waitForTx?(txHash: string, options?: WaitForTxOptions): Promise<TransactionReceipt>;
  sendTx?(request: {
    onPreparedTransaction?: (prepared: PreparedTransaction) => Promise<void>;
    sender: string;
    contract: string;
    function: string;
    kwargs: Record<string, unknown>;
    signer: XianSigner;
    chainId?: string;
    chi?: number | bigint;
    chiSupplied?: number | bigint;
    mode?: BroadcastMode;
    waitForTx?: boolean;
    timeoutMs?: number;
    pollIntervalMs?: number;
  }): Promise<TransactionSubmission>;
}

export interface WalletControllerOptions {
  privateEngine?: Pick<PrivateWalletPlatform, "execute" | "checkpoint" | "history" | "feeCap" | "discover">;
  recordTransactionActivity?(activity: WalletTransactionActivity): Promise<void>;
  wallet: XianWalletDescriptor;
  version: string;
  store: WalletControllerStore;
  createClient?(state: StoredWalletState): WalletNetworkClient;
  onProviderEvent?(
    event: string,
    args: unknown[],
    targetOrigin?: string
  ): Promise<void> | void;
  onApprovalRequested?(
    approvalId: string,
    view: ApprovalView
  ): Promise<void> | void;
  /** A site asked for something that waits for the new keys of an old account. */
  onUpgradeNeeded?(): Promise<void> | void;
  createId?(): string;
  getUnlockedSessionExpiry?(now: number): Promise<number> | number;
  now?(): number;
}

function firstParamObject(
  params: unknown[] | Record<string, unknown> | undefined
): Record<string, unknown> {
  if (Array.isArray(params)) {
    return (params[0] ?? {}) as Record<string, unknown>;
  }
  return (params ?? {}) as Record<string, unknown>;
}

function parseIntentNumber(
  value: unknown,
  fieldName: string
): number | bigint | undefined {
  if (value == null) {
    return undefined;
  }
  if (typeof value === "bigint") {
    if (value < 0n) {
      throw new TypeError(`${fieldName} must be a non-negative integer`);
    }
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isInteger(value) || value < 0) {
      throw new TypeError(`${fieldName} must be a non-negative integer`);
    }
    return value;
  }
  if (typeof value === "string" && /^\d+$/.test(value)) {
    const parsed = BigInt(value);
    return parsed <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : parsed;
  }
  throw new TypeError(`${fieldName} must be a non-negative integer`);
}

/** Local checks may be displayed verbatim. RPC errors must not carry a private record into a site or popup. */
class PrivateCallIssue extends Error {}

function callFailure(call: WalletActivityCall, error: unknown): never {
  if (!isPrivatePaymentCall(call) || error instanceof PrivateCallIssue || error instanceof ProviderUnauthorizedError) throw error;
  if (error instanceof ProviderChainMismatchError) {
    throw new ProviderChainMismatchError("Verify the expected chain ID for this private transaction.");
  }
  throw Error("Could not verify this private transaction. Check its status before trying again.");
}

function verifyPrivateBudget(chi: number | bigint, cap: number): void {
  try {
    requirePrivatePaymentChi(Number(chi), cap);
  } catch (error) {
    // The SDK validates two numbers locally and never reads the node here.
    throw new PrivateCallIssue(error instanceof Error ? error.message : "Invalid private transaction budget.");
  }
}

function requirePrivateCallBudget(intent: Pick<XianTransactionIntent, "contract" | "function" | "kwargs"> & {
  chi?: unknown;
  chiSupplied?: unknown;
}): void {
  if (intent.chi == null && intent.chiSupplied == null && isPrivatePaymentCall(intent)) {
    throw new PrivateCallIssue("Supply an explicit fee budget for this private XIAN transaction.");
  }
}

interface SendCallTarget {
  firstParam: Record<string, unknown>;
  intent: Record<string, unknown> & { contract: string; function: string };
}

// A send-call whose intent names a contract and function.
function sendCallTarget(request: XianProviderRequest): SendCallTarget | null {
  if (request.method !== "xian_sendCall") {
    return null;
  }
  const firstParam = firstParamObject(request.params);
  const intent = firstParam.intent;
  if (!isRecord(intent) || typeof intent.contract !== "string" || typeof intent.function !== "string") {
    return null;
  }
  return { firstParam, intent: intent as SendCallTarget["intent"] };
}

/** Legacy estimates use the default cap. The SDK enforces a known chain's own cap. */
function canQuoteChi(estimated: number, policy: WalletFeePolicy | null): boolean {
  return Number.isSafeInteger(estimated) && estimated > 0 && (policy !== null || estimated <= MAX_TX_CHI);
}

/** Apply the margin only to automatically chosen budgets. */
function quotedCall(
  request: XianProviderRequest, target: SendCallTarget,
  estimate: Awaited<ReturnType<WalletNetworkClient["estimateChi"]>> | null,
  feePolicy: WalletFeePolicy | null
) {
  const { intent, firstParam } = target;
  if (!estimate || (intent.chiSupplied ?? intent.chi) != null) {
    return { request, feePolicy, estimatedChi: estimate?.estimated };
  }
  assertSimulationSucceeds(estimate.simulation);
  const estimated = estimate.estimated;
  if (!canQuoteChi(estimated, feePolicy)) return { request, feePolicy };
  const chi = chiToSupply(estimated, feePolicy?.maxTxChi, intent);
  return { request: withSendCallIntent(request, firstParam, { ...intent, chi }), feePolicy, estimatedChi: estimated };
}

function withSendCallIntent(
  request: XianProviderRequest,
  firstParam: Record<string, unknown>,
  intent: Record<string, unknown>
): XianProviderRequest {
  const nextFirstParam = { ...firstParam, intent };
  return {
    ...request,
    params: Array.isArray(request.params)
      ? [nextFirstParam, ...request.params.slice(1)]
      : nextFirstParam
  };
}

function trimOptionalString(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function trimOptionalIndexedString(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (typeof parsed === "string") {
      return trimOptionalString(parsed);
    }
    if (parsed == null) {
      return undefined;
    }
    if (typeof parsed === "number" || typeof parsed === "boolean") {
      return String(parsed);
    }
  } catch {
    // BDS versions that already return plain text should pass through unchanged.
  }
  return trimmed;
}

function trimNullableString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function messageFromUnknown(value: unknown): string {
  if (value instanceof Error) {
    return value.message;
  }
  if (typeof value === "string") {
    return value;
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function numberFromUnknown(value: unknown, fallback = 0): number {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : fallback;
  }
  if (typeof value === "bigint") {
    return Number(value);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) {
      return fallback;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
}

type NewKeysStep = (vault: AccountUpgradeVault, address: string) => Promise<void>;

function assertNewPassword(password: string): void {
  if (password.length < MIN_WALLET_PASSWORD_LENGTH) {
    throw new Error(`The password needs at least ${MIN_WALLET_PASSWORD_LENGTH} characters.`);
  }
}

/** The node answers a question about a contract it does not have with nothing, not with an error. */
async function assertContractExists(client: Pick<WalletNetworkClient, "getContractMethods">, contract: string): Promise<void> {
  if ((await client.getContractMethods(contract)).length === 0) {
    throw new Error(`Module ${contract} not found`);
  }
}

function isMissingContractError(error: unknown): boolean {
  return error instanceof TokenNotFoundError || /Module\s.+\snot found/is.test(messageFromUnknown(error));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value != null;
}

function isApprovalNetworkContext(
  value: unknown
): value is ApprovalNetworkContext {
  return (
    isRecord(value) &&
    typeof value.presetId === "string" &&
    value.presetId.length > 0 &&
    typeof value.rpcUrl === "string" &&
    value.rpcUrl.length > 0 &&
    (value.configuredChainId == null ||
      typeof value.configuredChainId === "string") &&
    (value.chainId == null || typeof value.chainId === "string")
  );
}

function isApprovalContext(value: unknown): value is ApprovalContext {
  return (
    isRecord(value) &&
    typeof value.account === "string" &&
    value.account.length > 0 &&
    isApprovalNetworkContext(value.network) &&
    (value.targetNetwork == null ||
      isApprovalNetworkContext(value.targetNetwork))
  );
}

function readExportDecoratorFlag(value: unknown): boolean | null {
  if (typeof value === "string") {
    return value === "export";
  }
  if (Array.isArray(value)) {
    let sawDecorator = false;
    for (const entry of value) {
      const flag = readExportDecoratorFlag(entry);
      if (flag == null) {
        continue;
      }
      sawDecorator = true;
      if (flag) {
        return true;
      }
    }
    return sawDecorator ? false : null;
  }
  if (isRecord(value)) {
    const name = value.name ?? value.id;
    return typeof name === "string" ? name === "export" : null;
  }
  return null;
}

function normalizeAssetNetworkStates(value: unknown): WalletAssetNetworkStates {
  if (!isRecord(value)) {
    return {};
  }

  const states: WalletAssetNetworkStates = {};
  for (const [networkId, rawNetworkState] of Object.entries(value)) {
    if (!networkId || !isRecord(rawNetworkState)) {
      continue;
    }

    const networkState: Record<string, WalletAssetNetworkState> = {};
    for (const [contract, rawAssetState] of Object.entries(rawNetworkState)) {
      if (!contract || !isRecord(rawAssetState)) {
        continue;
      }

      const status = rawAssetState.status;
      const normalized: WalletAssetNetworkState = {};
      if (
        status === "available" ||
        status === "not_found" ||
        status === "unknown"
      ) {
        normalized.status = status;
      }
      if (typeof rawAssetState.hidden === "boolean") {
        normalized.hidden = rawAssetState.hidden;
      }
      if (typeof rawAssetState.lastCheckedAt === "string") {
        normalized.lastCheckedAt = rawAssetState.lastCheckedAt;
      }
      if (typeof rawAssetState.error === "string") {
        normalized.error = rawAssetState.error;
      }

      if (Object.keys(normalized).length > 0) {
        networkState[contract] = normalized;
      }
    }

    if (Object.keys(networkState).length > 0) {
      states[networkId] = networkState;
    }
  }
  return states;
}

function normalizeTrustedDappPolicies(value: unknown): XianDappPolicy[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.flatMap((entry): XianDappPolicy[] => {
    if (
      !isRecord(entry) ||
      typeof entry.id !== "string" ||
      typeof entry.origin !== "string" ||
      typeof entry.account !== "string" ||
      typeof entry.chainId !== "string" ||
      !Array.isArray(entry.methods) ||
      typeof entry.createdAt !== "number"
    ) {
      return [];
    }

    const methods = entry.methods.filter(
      (method): method is XianDappPolicy["methods"][number] =>
        method === "xian_signTransaction" ||
        method === "xian_sendTransaction" ||
        method === "xian_sendCall"
    );
    if (methods.length === 0) {
      return [];
    }

    return [
      {
        id: entry.id,
        origin: entry.origin,
        account: entry.account,
        chainId: entry.chainId,
        methods,
        contract: trimNullableString(entry.contract) ?? undefined,
        function: trimNullableString(entry.function) ?? undefined,
        maxChi:
          typeof entry.maxChi === "number" ||
          typeof entry.maxChi === "bigint" ||
          typeof entry.maxChi === "string"
            ? entry.maxChi
            : undefined,
        argumentScope: entry.argumentScope === "any" ? "any" : "exact",
        kwargs: isRecord(entry.kwargs) ? entry.kwargs : undefined,
        label: trimNullableString(entry.label) ?? undefined,
        createdAt: entry.createdAt,
        updatedAt:
          typeof entry.updatedAt === "number" ? entry.updatedAt : undefined,
        expiresAt:
          typeof entry.expiresAt === "number" ? entry.expiresAt : undefined,
        lastUsedAt:
          typeof entry.lastUsedAt === "number" ? entry.lastUsedAt : undefined,
        useCount: typeof entry.useCount === "number" ? entry.useCount : undefined
      }
    ];
  });
}

function trimMetadataText(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0
    ? trimmed.slice(0, MAX_DAPP_METADATA_TEXT_LENGTH)
    : undefined;
}

function normalizeDappIconUrl(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_DAPP_ICON_URL_LENGTH
  ) {
    return undefined;
  }

  try {
    const url = new URL(trimmed);
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

function normalizeConnectedDappMetadataEntry(
  value: unknown,
  options?: { now?: number }
): WalletConnectedDappMetadata | null {
  if (!isRecord(value)) {
    return null;
  }

  const metadata: WalletConnectedDappMetadata = {};
  const name = trimMetadataText(value.name);
  const iconUrl = normalizeDappIconUrl(value.iconUrl);
  if (name) {
    metadata.name = name;
  }
  if (iconUrl) {
    metadata.iconUrl = iconUrl;
  }
  if (typeof value.lastSeenAt === "number" && Number.isFinite(value.lastSeenAt)) {
    metadata.lastSeenAt = value.lastSeenAt;
  } else if (typeof options?.now === "number") {
    metadata.lastSeenAt = options.now;
  }

  return Object.keys(metadata).length > 0 ? metadata : null;
}

function normalizeConnectedDappMetadata(
  value: unknown,
  connectedOrigins?: Iterable<string>
): Record<string, WalletConnectedDappMetadata> {
  if (!isRecord(value)) {
    return {};
  }

  const allowedOrigins = connectedOrigins
    ? new Set(connectedOrigins)
    : undefined;
  const metadata: Record<string, WalletConnectedDappMetadata> = {};
  for (const [origin, entry] of Object.entries(value)) {
    if (allowedOrigins && !allowedOrigins.has(origin)) {
      continue;
    }
    const normalized = normalizeConnectedDappMetadataEntry(entry);
    if (normalized) {
      metadata[origin] = normalized;
    }
  }
  return metadata;
}

function connectOriginInWallet(
  state: StoredWalletState,
  origin: string,
  metadata: WalletConnectedDappMetadata | null
): StoredWalletState {
  const known = state.connectedDappMetadata ?? {};
  return {
    ...state,
    connectedOrigins: [...new Set([...state.connectedOrigins, origin])],
    connectedDappMetadata: metadata
      ? { ...known, [origin]: { ...known[origin], ...metadata } }
      : known
  };
}

function disconnectOriginInWallet(state: StoredWalletState, origin: string): StoredWalletState {
  const { [origin]: _removed, ...connectedDappMetadata } = state.connectedDappMetadata ?? {};
  return {
    ...state,
    connectedOrigins: state.connectedOrigins.filter((entry) => entry !== origin),
    connectedDappMetadata,
    trustedDappPolicies: (state.trustedDappPolicies ?? []).filter(
      (policy) => policy.origin !== origin
    )
  };
}

function readExportedFunctionNamesFromIr(
  contractIr: string | null
): Set<string> | null {
  if (!contractIr) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(contractIr);
  } catch {
    return null;
  }

  if (!isRecord(parsed) || !Array.isArray(parsed.functions)) {
    return null;
  }

  const exported = new Set<string>();
  let sawExportMetadata = false;
  for (const entry of parsed.functions) {
    if (!isRecord(entry) || typeof entry.name !== "string") {
      continue;
    }
    if (entry.name.startsWith("__")) {
      continue;
    }

    let isExported = false;
    if (typeof entry.visibility === "string") {
      sawExportMetadata = true;
      isExported = entry.visibility === "export";
    }

    for (const decoratorValue of [entry.decorator, entry.decorators]) {
      const decoratorFlag = readExportDecoratorFlag(decoratorValue);
      if (decoratorFlag == null) {
        continue;
      }
      sawExportMetadata = true;
      isExported = isExported || decoratorFlag;
    }

    if (isExported) {
      exported.add(entry.name);
    }
  }
  return sawExportMetadata ? exported : null;
}

function readExportedFunctionNamesFromSource(
  source: string | null
): Set<string> | null {
  if (!source) {
    return null;
  }

  const exported = new Set<string>();
  let pendingExport = false;

  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    if (/^@export(?:\s*(?:\(|$))/.test(trimmed)) {
      pendingExport = true;
      continue;
    }
    if (trimmed.startsWith("@")) {
      pendingExport = false;
      continue;
    }

    const match = /^(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(
      trimmed
    );
    if (match) {
      const name = match[1]!;
      if (pendingExport && !name.startsWith("__")) {
        exported.add(name);
      }
      pendingExport = false;
      continue;
    }

    pendingExport = false;
  }

  return exported;
}

function normalizeTrackedAsset(
  asset: XianWatchAssetRequest["options"]
): XianWatchAssetRequest["options"] {
  return {
    contract: asset.contract.trim(),
    name: trimOptionalString(asset.name),
    symbol: trimOptionalString(asset.symbol),
    icon: trimOptionalString(asset.icon),
    decimals: asset.decimals
  };
}

function createLocalNetworkPreset(): WalletNetworkPreset {
  const preset = DEFAULT_NETWORK_PRESETS[0];
  if (preset) {
    return {
      ...preset
    };
  }
  return {
    id: LOCAL_NETWORK_PRESET_ID,
    name: LOCAL_NETWORK_PRESET_NAME,
    rpcUrl: DEFAULT_RPC_URL,
    dashboardUrl: DEFAULT_DASHBOARD_URL,
    builtin: true
  };
}

function normalizePresetInputValue(
  preset: Partial<WalletNetworkPreset>,
  fallback: {
    id: string;
    name: string;
    rpcUrl: string;
    dashboardUrl?: string;
    allowInsecureHttp?: boolean;
    builtin?: boolean;
  }
): WalletNetworkPreset {
  const rpcUrl = trimOptionalString(preset.rpcUrl) ?? fallback.rpcUrl;
  const allowInsecureHttp =
    preset.allowInsecureHttp === true || fallback.allowInsecureHttp === true;
  return {
    id: trimOptionalString(preset.id) ?? fallback.id,
    name: trimOptionalString(preset.name) ?? fallback.name,
    chainId: trimOptionalString(preset.chainId),
    rpcUrl,
    dashboardUrl:
      trimOptionalString(preset.dashboardUrl) ??
      trimOptionalString(fallback.dashboardUrl),
    allowInsecureHttp,
    builtin: preset.builtin ?? fallback.builtin,
    dollarToken: trimOptionalString(preset.dollarToken),
    ...(preset.strictAccounts === true ? { strictAccounts: true } : {})
  };
}

function normalizeStoredWalletNetworks(state: StoredWalletState): StoredWalletState {
  // A saved wallet predating presets has no confirmed ID, even at the local URL.
  const localPreset = { ...createLocalNetworkPreset(), chainId: undefined };
  const rawPresets = Array.isArray(state.networkPresets) ? state.networkPresets : [];
  const assetNetworkStates = normalizeAssetNetworkStates(
    (state as { assetNetworkStates?: unknown }).assetNetworkStates
  );
  const trustedDappPolicies = normalizeTrustedDappPolicies(
    (state as { trustedDappPolicies?: unknown }).trustedDappPolicies
  );
  const connectedDappMetadata = normalizeConnectedDappMetadata(
    (state as { connectedDappMetadata?: unknown }).connectedDappMetadata,
    state.connectedOrigins
  );

  if (rawPresets.length === 0) {
    const rpcUrl = trimOptionalString(state.rpcUrl) ?? DEFAULT_RPC_URL;
    const dashboardUrl =
      trimOptionalString(state.dashboardUrl) ?? DEFAULT_DASHBOARD_URL;
    const isLocalDefault =
      rpcUrl === localPreset.rpcUrl &&
      (dashboardUrl ?? "") === (localPreset.dashboardUrl ?? "");

    if (isLocalDefault) {
      return {
        ...state,
        rpcUrl: localPreset.rpcUrl,
        dashboardUrl: localPreset.dashboardUrl,
        activeNetworkId: localPreset.id,
        networkPresets: [localPreset],
        assetNetworkStates,
        trustedDappPolicies,
        connectedDappMetadata
      };
    }

    const customPreset = normalizePresetInputValue(
      {
        id: "custom-network",
        name: "Custom network",
        rpcUrl,
        dashboardUrl
      },
      {
        id: "custom-network",
        name: "Custom network",
        rpcUrl,
        dashboardUrl
      }
    );

    return {
      ...state,
      rpcUrl: customPreset.rpcUrl,
      dashboardUrl: customPreset.dashboardUrl,
      activeNetworkId: customPreset.id,
      networkPresets: [localPreset, customPreset],
      assetNetworkStates,
      trustedDappPolicies,
      connectedDappMetadata
    };
  }

  const presets = new Map<string, WalletNetworkPreset>();
  for (const rawPreset of rawPresets) {
    const preset = normalizePresetInputValue(rawPreset, {
      id: trimOptionalString(rawPreset.id) ?? "network",
      name: trimOptionalString(rawPreset.name) ?? "Network",
      rpcUrl: trimOptionalString(rawPreset.rpcUrl) ?? DEFAULT_RPC_URL,
      dashboardUrl: trimOptionalString(rawPreset.dashboardUrl),
      builtin: rawPreset.builtin
    });
    presets.set(preset.id, preset);
  }

  if (!presets.has(LOCAL_NETWORK_PRESET_ID)) {
    presets.set(LOCAL_NETWORK_PRESET_ID, localPreset);
  }

  const activeNetworkId =
    trimOptionalString(state.activeNetworkId) &&
    presets.has(trimOptionalString(state.activeNetworkId) as string)
      ? (trimOptionalString(state.activeNetworkId) as string)
      : (presets.values().next().value as WalletNetworkPreset).id;

  const activePreset = presets.get(activeNetworkId) ?? localPreset;
  return {
    ...state,
    rpcUrl: activePreset.rpcUrl,
    dashboardUrl: activePreset.dashboardUrl,
    activeNetworkId,
    networkPresets: [...presets.values()],
    assetNetworkStates,
    trustedDappPolicies,
    connectedDappMetadata
  };
}

function updateAssetNetworkStateInWallet(
  state: StoredWalletState,
  networkId: string,
  contract: string,
  update: WalletAssetNetworkState
): { state: StoredWalletState; changed: boolean } {
  const currentStates = normalizeAssetNetworkStates(state.assetNetworkStates);
  const currentNetwork = currentStates[networkId] ?? {};
  const currentAsset = currentNetwork[contract] ?? {};
  const nextAsset = { ...currentAsset, ...update };

  if (nextAsset.status === "available" || nextAsset.status === "unknown") {
    delete nextAsset.error;
  }

  if (JSON.stringify(currentAsset) === JSON.stringify(nextAsset)) {
    return { state, changed: false };
  }

  return {
    state: {
      ...state,
      assetNetworkStates: {
        ...currentStates,
        [networkId]: {
          ...currentNetwork,
          [contract]: nextAsset
        }
      }
    },
    changed: true
  };
}

function normalizeApprovalTrustScope(
  trust: boolean | XianDappPolicyArgumentScope | undefined
): XianDappPolicyArgumentScope | null {
  if (trust === true) {
    return "exact";
  }
  if (trust === "exact" || trust === "any") {
    return trust;
  }
  return null;
}

function removeAssetNetworkStateFromWallet(
  state: StoredWalletState,
  contract: string
): StoredWalletState {
  const currentStates = normalizeAssetNetworkStates(state.assetNetworkStates);
  let changed = false;
  const assetNetworkStates = Object.fromEntries(
    Object.entries(currentStates).flatMap(([networkId, networkState]) => {
      if (!(contract in networkState)) {
        return [[networkId, networkState]];
      }
      changed = true;
      const nextNetworkState = { ...networkState };
      delete nextNetworkState[contract];
      return Object.keys(nextNetworkState).length > 0
        ? [[networkId, nextNetworkState]]
        : [];
    })
  );

  return changed ? { ...state, assetNetworkStates } : state;
}

export function serializeError(error: unknown): WalletSerializedError {
  if (typeof error === "object" && error != null) {
    const candidate = error as {
      name?: unknown;
      message?: unknown;
      code?: unknown;
      data?: unknown;
    };
    return {
      name: typeof candidate.name === "string" ? candidate.name : "Error",
      message:
        typeof candidate.message === "string"
          ? candidate.message
          : String(error),
      code: typeof candidate.code === "number" ? candidate.code : undefined,
      data: candidate.data
    };
  }
  return {
    name: "Error",
    message: String(error)
  };
}

function hydrateError(error: WalletSerializedError): Error {
  const hydrated = new Error(error.message) as Error & {
    code?: number;
    data?: unknown;
    name: string;
  };
  hydrated.name = error.name ?? "Error";
  hydrated.code = error.code;
  hydrated.data = error.data;
  return hydrated;
}

export class WalletController {
  private readonly requestWaiters = new Map<string, RequestWaiter>();
  private readonly clients = new Map<string, WalletNetworkClient>();
  private readonly automaticSendTails = new Map<string, Promise<void>>();
  private unlockedPrivateKey: string | null = null;
  private unlockedSigner: WalletSigner | null = null;
  private unlockedSessionKey: string | null = null;
  private unlockedMnemonic: string | null = null;
  private unlockedSessionExpiresAt: number | null = null;

  constructor(private readonly options: WalletControllerOptions) {}

  private get store(): WalletControllerStore {
    return this.options.store;
  }

  private providerCapabilities(): XianWalletCapabilities {
    return { ...DEFAULT_WALLET_CAPABILITIES };
  }

  private createId(): string {
    return this.options.createId?.() ?? globalThis.crypto.randomUUID();
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  private privateProduct?: PrivateWalletProduct;

  private async currentPrivateNetwork() {
    await this.requireUnlockedSessionKey();
    const state = this.requireStoredWallet(await this.loadWalletState());
    const pin = state.privateProfiles?.find(p => p.network === state.activeNetworkId)?.pin;
    const preset = this.activeNetworkPreset(state);
    if (!pin || new URL(state.rpcUrl).href !== pin.rpc_url || preset.chainId !== pin.chain_id) {
      throw new PrivateCallIssue("Verify the current private network profile.");
    }
    const lease = JSON.stringify([
      this.sessionGeneration, state.privateContextRevision, this.accountContext(state), pin
    ]);
    return { state, pin, lease };
  }

  private async privateFeeCap(pin: Parameters<PrivateWalletPlatform["feeCap"]>[0]): Promise<number> {
    if (!this.options.privateEngine) throw Error("Private engine unavailable");
    return this.options.privateEngine.feeCap(pin).catch(() => {
      throw new PrivateCallIssue("Could not verify the private fee limit with the validating node.");
    });
  }

  async privatePayments(command: PrivateWalletCommand) {
    if (command.action === "prepare") {
      const state = this.requireStoredWallet(await this.loadWalletState());
      await this.requireUnlockedSessionKey();
      await this.requireNewKeys(state);
    }
    if (!this.privateProduct) {
      const current = async () => {
        const state = this.requireStoredWallet(await this.loadWalletState());
        await this.requireUnlockedSessionKey();
        return state;
      };
      const unavailable = (error: unknown): never => {
        if (error instanceof Error && error.message === "native pool capability or scope mismatch")
          throw Error("Private network profile mismatch. Check the pool and chain ID.");
        throw Error("Could not verify private payment history with the validating node.");
      };
      const engine = this.options.privateEngine;
      this.privateProduct = new PrivateWalletProduct({
        identity: async () => {
          const state = await current(),
            preset = this.activeNetworkPreset(state);
          this.requireAddress(state);
          return {
            network: preset.id,
            rpcUrl: state.rpcUrl,
            expectedChain: preset.chainId,
            sender: state.publicKey,
            lease: JSON.stringify([
              this.sessionGeneration,
              state.privateContextRevision ?? 0,
              this.accountContext(state),
            ]),
          };
        },
        read: async (network) =>
          (await current()).privateProfiles?.find(
            (p) => p.network === network,
          ) ?? null,
        save: async (network, previous, next) => {
          const state = await current();
          const profiles = state.privateProfiles ?? [];
          if (
            state.activeNetworkId !== network ||
            JSON.stringify(
              profiles.find((p) => p.network === network) ?? null,
            ) !== JSON.stringify(previous)
          )
            throw Error("Private wallet changed before saving");
          const saved = {
            ...state,
            privateProfiles: [
              ...profiles.filter((p) => p.network !== network),
              next,
            ],
            privateRevision: (state.privateRevision ?? 0) + 1,
          };
          if (
            !this.store.replaceState ||
            !(await this.store.replaceState(state, saved))
          )
            throw Error("Private wallet changed before saving");
        },
        checkpoint: engine?.checkpoint ? (pin) => engine.checkpoint!(pin).catch(unavailable) : undefined,
        history: async (pin) => {
          if (!engine) throw Error("Private engine unavailable");
          return engine.history(pin).catch(unavailable);
        },
        execute: async (req) => {
          if (!this.options.privateEngine)
            throw Error("Private engine unavailable");
          return this.options.privateEngine.execute(req);
        },
        feeCap: (pin) => this.privateFeeCap(pin),
        discover: async (rpcUrl) => {
          if (!this.options.privateEngine?.discover) throw Error("Private engine unavailable");
          return this.options.privateEngine.discover(rpcUrl).catch((error) => {
            if (error instanceof Error && error.message === "This network has no private XIAN.")
              throw Error("This network has no private XIAN.");
            throw Error("Could not verify the private pool on this network.");
          });
        },
        chiRate: async () => {
          const policy = await this.getFeePolicy();
          return policy?.txFeeMode === "paid_metered" ? BigInt(policy.chiRate) : null;
        },
        funds: async (sender) => {
          const client = this.currentClient(await current());
          if (!client.getState) throw Error("Current RPC cannot read public balances");
          return readPublicXian((...key) => client.getState!(...key), sender).catch(() => {
            throw Error("Could not verify the public balance and private pool permission.");
          });
        },
        estimateChi: async (sender, call, pin, guard, maxTxChi) => {
          const state = await current();
          if (state.publicKey !== sender || new URL(state.rpcUrl).href !== pin.rpc_url) {
            throw Error("Wallet changed before fee estimation.");
          }
          const client = this.currentClient(state);
          await guard();
          return estimatePrivatePaymentChi(client, sender, call, maxTxChi).catch(() => {
            throw Error("Could not estimate the private pool permission fee.");
          });
        },
        recover: async (pending, pin, sender, guard) => {
          const state = await current();
          const client = this.currentClient(state);
          if (!client.getTx)
            throw Error("Current RPC cannot look up pending receipts");
          const receipt = await recoverPrivatePayment(
            pending,
            pin,
            sender,
            guard,
            (hash) => client.getTx!(hash),
            (tx) =>
              client.broadcastTx(tx, { mode: "checktx", waitForTx: true }),
          ).catch(async error => {
            if (error instanceof PrivatePaymentRefused && error.hash.toUpperCase() === pending.hash) {
              await this.reportTransactionActivity(state, { txHash: pending.hash, status: "rejected", success: false });
            }
            throw error;
          });
          await this.reportTransactionActivity(state, {
            txHash: receipt.hash,
            status: receipt.finalized ? "finalized" : "pending",
            success: receipt.finalized && !receipt.failed
          });
          return receipt;
        },
        send: async (call, chi, guardReview, persist) => {
          await guardReview();
          const state = await current();
          const pin = state.privateProfiles?.find(
            (p) => p.network === state.activeNetworkId,
          )?.pin;
          if (!pin) throw Error("Private pool is disabled");
          const guard = this.sessionGeneration;
          const result = await this.sendCallTransaction(
            state,
            { ...call, chainId: pin.chain_id, chiSupplied: chi },
            {
              mode: "checktx",
              waitForTx: true,
              onPreparedTransaction: async (prepared) => {
                await guardReview();
                const latest = await current();
                if (
                  guard !== this.sessionGeneration ||
                  this.accountContext(latest) !== this.accountContext(state) ||
                  JSON.stringify(pin) !==
                    JSON.stringify(
                      latest.privateProfiles?.find(
                        (p) => p.network === latest.activeNetworkId,
                      )?.pin,
                    )
                )
                  throw Error("Wallet changed before broadcast");
                await persist(prepared);
                await this.reportTransactionActivity(state, {
                  txHash: prepared.txHash, status: "pending", success: false, call
                });
                await guardReview();
              },
            },
          ).catch(() => {
            // Once the signed transaction is saved the SDK reports an unknown
            // outcome. Earlier transport failures must not expose RPC text either.
            throw Error("Could not verify or send this private payment. Check its status before trying again.");
          });
          await this.recordSubmissionActivity(state, call, result);
          return privatePaymentReceipt(result);
        },
      });
    }
    return this.privateProduct.run(command);
  }

  private sessionGeneration = 0;

  private async identitySigner(state: Pick<StoredWalletState, "publicKey" | "accounts" | "encryptedAccountVault">, key: string, sessionKey: string): Promise<WalletSigner> {
    if (!state.publicKey) return NO_ACCOUNT;
    if (accountWith(state.accounts ?? [], state.publicKey)?.newAccount?.address === state.publicKey) {
      const account = new XianAccount(key);
      if (account.address === state.publicKey) return account;
    }
    const signer = new Ed25519Signer(key);
    if (signer.address === state.publicKey) return signer;
    const vault = await this.storedVault(state, sessionKey);
    if (vault) {
      if ([...vault.active, ...(vault.retained ?? []), ...vault.pending.map(p => p.candidate)].some(b => b.sender === state.publicKey && b.secret.ed25519_seed === key)) return new WalletIdentitySigner(key, state.publicKey);
    }
    throw new Error("decrypted private key does not match stored account");
  }

  private accountContext(state: StoredWalletState): string {
    const preset = this.activeNetworkPreset(state);
    return JSON.stringify([state.walletEncryptionSalt, state.publicKey, preset.id, state.rpcUrl, preset.chainId]);
  }

  private async accountVault(state: StoredWalletState, client = this.currentClient(state)): Promise<AccountUpgradeVault> {
    const generation = this.sessionGeneration;
    const sessionKey = await this.requireUnlockedSessionKey();
    const checkContext = (latest: StoredWalletState) => {
      if (generation !== this.sessionGeneration || this.unlockedSessionKey !== sessionKey ||
          !this.unlockedSessionExpiresAt || this.unlockedSessionExpiresAt <= this.now() ||
          this.accountContext(latest) !== this.accountContext(state))
        throw new Error("wallet locked or changed during account operation");
      return latest;
    };
    const assertContext = async () =>
      checkContext(this.requireStoredWallet(await this.loadWalletState()));
    const readState = async (contract: string, variable: string, keys?: string[]) => {
      if (!client.getState) throw new Error("registry reads unavailable");
      return client.getState(contract, variable, keys);
    };
    return new AccountUpgradeVault({
      load: async () => {
        const latest = await assertContext();
        return this.storedVault(latest, sessionKey);
      },
      save: async vault => {
        const encryptedAccountVault = await encryptSecretTextWithSessionKey(canonicalAccountJson(vault), sessionKey);
        await this.updateWalletState(latest => ({ ...checkContext(latest), encryptedAccountVault, accountVaultRevision: (latest.accountVaultRevision ?? 0) + 1 }));
      }
    }, {
      getChainId: () => client.getChainId(),
      getState: readState,
      getTx: async hash => { if (!client.getTx) throw new Error("receipts unavailable"); return client.getTx(hash); },
      getNonce: async sender => (await client.buildTx({ sender, contract: "_accounts", function: "enroll", kwargs: {}, chiSupplied: 1 })).payload.nonce,
      broadcastTx: async tx => { await assertContext(); return client.broadcastTx(tx, { mode: "checktx" }); }
    }, this.unlockedSigner instanceof XianAccount ? this.unlockedSigner : undefined);
  }

  /** The secret of the address in use, and its signer. */
  private async openAccount(state: StoredWalletState, sessionKey: string): Promise<{ privateKey: string; signer: WalletSigner }> {
    const privateKey = state.encryptedPrivateKey ? await decryptPrivateKeyWithSessionKey(state.encryptedPrivateKey, sessionKey) : "";
    return { privateKey, signer: await this.identitySigner(state, privateKey, sessionKey) };
  }

  /** Changes what decides about the address in use, and signs with the keys of the new one from then on. */
  private async updateAccounts(update: (state: StoredWalletState) => StoredWalletState): Promise<StoredWalletState> {
    const unlocked = await this.restoreUnlockedSession();
    const generation = this.sessionGeneration;
    const next = await this.updateWalletState((current) => withShownAddress(update(current)));
    if (unlocked && this.unlockedSigner?.address !== next.publicKey) {
      const { privateKey, signer } = await this.openAccount(next, this.unlockedSessionKey!);
      if (generation !== this.sessionGeneration) throw new ProviderUnauthorizedError("wallet locked or changed during account operation");
      this.unlockedPrivateKey = privateKey;
      this.unlockedSigner = signer;
      // Learning about a network is no activity of the holder: the wallet still locks at the same time.
      await this.persistUnlockedSession(this.unlockedSessionExpiresAt ?? undefined);
    }
    return next;
  }

  /** The last look at the network, and whether its answers contradicted what the wallet knows. */
  private contact: { key: string; at: number; chainId: string; contradiction: boolean } | null = null;
  private contactKey(state: StoredWalletState): string {
    const preset = this.activeNetworkPreset(state);
    return JSON.stringify([this.sessionGeneration, preset.id, state.rpcUrl, preset.chainId, state.accounts?.length]);
  }
  private nodeContradicts(state: StoredWalletState): boolean {
    return this.contact?.contradiction === true && this.contact.key === this.contactKey(state);
  }

  /**
   * Asks the network which addresses are of use there, and puts the one of the account in use
   * in place. Without an answer, everything stays as it was learned before. Gives back the
   * chain ID of a node that answered.
   */
  private async meetNetwork(): Promise<{ state: StoredWalletState; chainId?: string }> {
    const sessionKey = await this.requireUnlockedSessionKey();
    return this.runAutomaticSendExclusive("network", async () => {
      const phraseSeed = async (wallet: StoredWalletState) => wallet.encryptedMnemonic
        ? mnemonicSeed(await decryptMnemonicWithSessionKey(wallet.encryptedMnemonic, sessionKey)) : null;
      const encrypt = (secret: string) => encryptPrivateKeyWithSessionKey(secret, sessionKey);
      const state = await this.withAllNewAccounts(phraseSeed, encrypt), key = this.contactKey(state);
      const client = this.currentClient(state, { fresh: true });
      const chainId = await this.withTimeout(client.getChainId(), SAFE_CHAIN_ID_LOOKUP_TIMEOUT_MS).catch(() => undefined);
      const configured = this.activeNetworkPreset(state).chainId;
      const asked = this.contact?.key === key && this.contact.chainId === chainId && this.now() - this.contact.at < CONTACT_FRESH_MS;
      if (asked || !chainId || configured !== chainId || !client.getState) return { state, chainId };
      const facts = await this.withTimeout(askNetwork({
        client: client as OldAccountClient, chainId, wallet: state,
        phraseSeed: () => phraseSeed(state), encrypt,
        vault: await this.storedVault(state, sessionKey)
      }), uncheckedAddressText(state) === null ? NEXT_CONTACT_TIMEOUT_MS : FIRST_CONTACT_TIMEOUT_MS).catch(() => null);
      if (!facts) return { state, chainId };
      const next = await this.updateAccounts((current) => {
        if (this.contactKey(current) !== key) throw new Error("wallet changed while looking for its accounts");
        return withNetworkFacts(current, facts);
      }).catch(() => null);
      if (!next) return { state: this.requireStoredWallet(await this.loadWalletState()), chainId };
      // A node that serves another chain now: clients remember the chain ID of their first answer.
      if (this.contact && this.contact.chainId !== chainId) this.clients.clear();
      this.contact = { key: this.contactKey(next), at: this.now(), chainId, contradiction: facts.contradiction };
      return { state: next, chainId };
    });
  }

  /** The wallet with the new accounts that an earlier version did not store. It needs no network. */
  private async withAllNewAccounts(
    phraseSeed: (wallet: StoredWalletState) => Promise<Uint8Array | null>, encrypt: (secret: string) => Promise<string>
  ): Promise<StoredWalletState> {
    const wallet = this.requireStoredWallet(await this.loadWalletState());
    const missing = await missingNewAccounts({ wallet, phraseSeed: () => phraseSeed(wallet), encrypt });
    return Object.keys(missing).length === 0 ? wallet : this.updateAccounts((current) => withNewAccounts(current, missing));
  }

  /** The wallet for a request that needs the address in use. The first contact may still be ahead. */
  private async walletWithAddress(state: StoredWalletState | null): Promise<StoredWalletState> {
    const wallet = this.requireStoredWallet(state);
    if (uncheckedAddressText(wallet) === null || !(await this.restoreUnlockedSession())) return wallet;
    const { state: next, chainId } = await this.meetNetwork();
    // Says so if the node belongs to another network.
    if (chainId && uncheckedAddressText(next)) await this.signingChainId(next, this.currentClient(next, { fresh: true }));
    await this.emitAccountChange(wallet, next);
    return next;
  }

  private requireAddress(state: StoredWalletState): string {
    const missing = uncheckedAddressText(state);
    if (missing) throw new ProviderUnauthorizedError(missing);
    return state.publicKey;
  }

  private async storedVault(state: Pick<StoredWalletState, "encryptedAccountVault">, sessionKey: string) {
    return state.encryptedAccountVault
      ? parseAccountVault(decodeRuntime(await decryptSecretTextWithSessionKey(state.encryptedAccountVault, sessionKey), "xian_vm_v1"))
      : null;
  }

  /** Extension-private workflow; never exposed to connected dapps. */
  /** Adds the account of a backup file to the wallet and shows it. `sender` chooses one if the file has several. */
  openAccountFile(file: string, password: string, sender = ""): Promise<{ publicKey: string }> {
    return this.runAutomaticSendExclusive("hybrid-vault", async () => {
      const generation = this.sessionGeneration;
      const state = this.requireStoredWallet(await this.loadWalletState());
      const client = this.currentClient(state, { fresh: true });
      const vault = await this.accountVault(state, client);
      const chainId = await this.signingChainId(state, client);
      const backup = await vault.readCredential(file, password, "active", sender, decryptWalletBackup);
      await vault.importActive(backup);
      const sessionKey = await this.requireUnlockedSessionKey();
      const encryptedPrivateKey = await encryptPrivateKeyWithSessionKey(backup.secret.ed25519_seed, sessionKey);
      const latest = await this.updateAccounts(current => {
        if (generation !== this.sessionGeneration || this.accountContext(current) !== this.accountContext(state)) throw new Error("wallet locked or changed during account activation");
        const accounts = this.requireAccounts(current);
        const known = accountWith(accounts, backup.sender);
        const account = known ?? { index: freePlace(accounts).index, name: "Recovered account", publicKey: backup.sender, encryptedPrivateKey, newAccount: null };
        const next = withUsableAddress({ ...current, accounts: known ? accounts : [...accounts, account] }, chainId, account.publicKey);
        return withShownAddress(next, { index: account.index, address: backup.sender });
      });
      if (generation !== this.sessionGeneration || this.unlockedSessionKey !== sessionKey) throw new Error("wallet locked or changed during account activation");
      await this.emitAccountChange(state, latest);
      return { publicKey: backup.sender };
    });
  }

  /** The address to show to a payer: only one whose XIAN this wallet can move again, as far as the network can be asked. */
  receiveAddress(): Promise<string> {
    return this.runAutomaticSendExclusive("hybrid-vault", () => this.checkedAddress());
  }

  private async checkedAddress(): Promise<string> {
    const { state, chainId } = await this.meetNetwork();
    if (chainId) await this.signingChainId(state, this.currentClient(state, { fresh: true }));
    if (uncheckedAddressText(state) === ACCOUNT_TEXT.unmet && state.publicKey) return state.publicKey;
    const address = this.requireAddress(state);
    // What was learned holds, also without the node and against one that says something else.
    if (this.nodeContradicts(state)) return address;
    const vault = await this.accountVault(state, this.currentClient(state, { fresh: true }));
    const found = await Promise.all([vault.upgradeStatus(address), vault.reconcile(address)]).catch((error: unknown) => {
      if (error instanceof TransportError) return null;
      throw error;
    });
    if (!found) return address;
    const [upgrade, status] = found;
    const lost = upgrade.state !== "open" && upgrade.state !== "sent" ? upgradeNotice(upgrade) : null;
    if (lost) throw new Error(lost.text);
    if (upgrade.state === "none" && status !== "active") {
      await vault.assertLegacyMessageSigning(address);
      if (new Ed25519Signer(this.unlockedPrivateKey!).address !== address) throw new Error("This network doesn't know this account. Don't use its address here.");
    }
    if (this.requireStoredWallet(await this.loadWalletState()).publicKey !== address || !(await this.restoreUnlockedSession()))
      throw new Error("wallet changed while checking the receive address");
    return address;
  }

  /** Where the active account stands on its way to new keys, and goes on where it stopped. */
  getUpgrade(): Promise<WalletUpgrade> {
    return this.runUpgrade((vault, address) => vault.resendUpgrade(address), true);
  }

  /** A backup file of the whole wallet with the new keys of the active account. */
  async saveUpgradeBackup(password: string): Promise<WalletBackup> {
    assertNewPassword(password);
    await this.runUpgrade(async (vault, address) => { await vault.prepareUpgrade(address); });
    return this.exportWallet(password);
  }

  /** The file that the holder opened again. */
  async confirmUpgradeBackup(file: WalletBackup, password: string): Promise<WalletUpgrade> {
    const { accountVault } = await decryptWalletBackup(file, password);
    return this.runUpgrade((vault, address) =>
      vault.confirmUpgradeBackup(address, accountVault ? parseAccountVault(accountVault) : null));
  }

  /** Signs with the old key and sends, for the cost that the holder saw. */
  sendUpgrade(cost: string): Promise<WalletUpgrade> {
    return this.runUpgrade((vault, address) => vault.sendUpgrade(address, this.unlockedPrivateKey!, cost));
  }

  /** Whether the active account can get other keys than those of the recovery phrase, and goes on where that stopped. */
  getKeyChange(): Promise<WalletKeyChange> {
    return this.runKeyChange((vault, address) => vault.resendUpgrade(address), true);
  }

  /** The master backup file with the other keys. */
  async saveKeyChangeBackup(password: string): Promise<string> {
    assertNewPassword(password);
    let file = "";
    await this.runKeyChange(async (vault, address) => { file = await exportAccountMaster(await vault.prepareKeyChange(address), password); });
    return file;
  }

  /** The file that the holder opened again. */
  confirmKeyChange(file: string, password: string): Promise<WalletKeyChange> {
    return this.runKeyChange((vault, address) => vault.confirmKeyChange(address, file, password));
  }

  /** Signs and sends, for the cost that the holder saw. `old` is the backup file from before, if the recovery phrase can't change the keys. */
  sendKeyChange(cost: string, old?: { file: string; password: string }): Promise<WalletKeyChange> {
    return this.runKeyChange(async (vault, address) => vault.sendKeyChange(address, cost,
      old && await vault.readCredential(old.file, old.password, "recovery", address, decryptWalletBackup)));
  }

  /** Takes the current keys of the active account from the file that was saved when they were changed. */
  openChangedKeys(file: string, password: string): Promise<WalletUpgrade> {
    return this.runUpgrade((vault, address) => vault.openFile(address, file, password, decryptWalletBackup));
  }

  private runUpgrade(step: NewKeysStep, tell = false): Promise<WalletUpgrade> {
    return this.runNewKeys(step, tell, async (vault, address, accounts) => {
      const status = await vault.upgradeStatus(address);
      const others = status.state === "none" ? [] : await vault.waitingAccounts(accounts.map(({ publicKey }) => publicKey).filter((key) => key !== address));
      return { others: accounts.filter(({ publicKey }) => others.includes(publicKey)).map(({ name }) => name), ...status };
    });
  }

  private runKeyChange(step: NewKeysStep, tell = false): Promise<WalletKeyChange> {
    return this.runNewKeys(step, tell, (vault, address) => vault.keyChangeStatus(address));
  }

  /** `tell`: a refusal by the network is part of the answer, not an error, as long as the holder can try again. */
  private runNewKeys<S extends { state: string }>(
    step: NewKeysStep, tell: boolean, look: (vault: AccountUpgradeVault, address: string, accounts: WalletAccount[]) => Promise<S>
  ): Promise<S & { publicKey: string; error?: string }> {
    return this.runAutomaticSendExclusive("hybrid-vault", async () => {
      const { state } = await this.meetNetwork();
      const generation = this.sessionGeneration;
      const client = this.currentClient(state, { fresh: true }), address = this.requireAddress(state);
      const vault = await this.accountVault(state, client);
      await this.signingChainId(state, client);
      const error = await step(vault, address).then(() => undefined, (cause: unknown) => {
        if (tell && cause instanceof UpgradeError) return cause.message;
        throw cause;
      });
      const status = await look(vault, address, this.requireAccounts(state));
      // A file with keys must not leave a wallet that was locked meanwhile.
      if (generation !== this.sessionGeneration) throw new Error("wallet locked or changed during account operation");
      return { publicKey: address, ...status, ...(error && (status.state === "open" || "again" in status) ? { error } : {}) };
    });
  }

  private readonly ableToSend = new Set<string>();
  /** Refuses what an old account can't do before it has its new keys, and says why. */
  private async requireNewKeys(state: StoredWalletState): Promise<void> {
    this.requireAddress(state);
    if (this.nodeContradicts(state)) throw new ProviderUnauthorizedError(ACCOUNT_TEXT.contradiction);
    const context = this.accountContext(state);
    if (this.ableToSend.has(context)) return;
    const vault = await this.accountVault(state);
    // A read that fails decides nothing: signing checks the same and stops by itself.
    const status = await this.runAutomaticSendExclusive("hybrid-vault", () => vault.upgradeStatus(state.publicKey)).catch(() => null);
    const notice = status && upgradeNotice(status);
    if (notice) throw new ProviderUnauthorizedError(notice.text);
    if (status) this.ableToSend.add(context);
  }
  /** The same for a site; the holder also sees the step in the wallet. */
  private async requireNewKeysForSite(state: StoredWalletState): Promise<void> {
    await this.requireUnlockedSigner();
    try {
      await this.requireNewKeys(state);
    } catch (error) {
      await this.options.onUpgradeNeeded?.();
      throw error;
    }
  }

  private resetSessionSecrets(): void {
    this.unlockedPrivateKey = null;
    this.unlockedSigner = null;
    this.unlockedMnemonic = null;
    this.unlockedSessionKey = null;
    this.unlockedSessionExpiresAt = null;
  }

  private async discardRestoredSession(generation: number): Promise<false> {
    if (generation === this.sessionGeneration) {
      await this.clearUnlockedSession();
    }
    return false;
  }

  private async restoreSessionSecrets(
    session: StoredUnlockedSession,
    generation: number
  ): Promise<boolean> {
    const { sessionKey } = session;
    if (!sessionKey) return this.discardRestoredSession(generation);
    try {
      const state = await this.loadWalletState();
      if (!state || state.publicKey !== session.publicKey) {
        return this.discardRestoredSession(generation);
      }
      const { privateKey, signer } = await this.openAccount(state, sessionKey);
      if (signer.address !== session.publicKey) {
        return this.discardRestoredSession(generation);
      }
      const mnemonic = state.encryptedMnemonic
        ? await decryptMnemonicWithSessionKey(state.encryptedMnemonic, sessionKey).catch(() => null)
        : null;
      if (generation !== this.sessionGeneration) return false;
      this.unlockedPrivateKey = privateKey;
      this.unlockedSigner = signer;
      this.unlockedSessionKey = sessionKey;
      this.unlockedMnemonic = mnemonic;
      return true;
    } catch {
      return this.discardRestoredSession(generation);
    }
  }

  private async restoreUnlockedSession(): Promise<boolean> {
    // Let a lock clear an in-flight save before restoring persisted credentials.
    const generation = this.sessionGeneration;
    const signer = this.unlockedSigner;
    await this.automaticSendTails.get("wallet-session");
    if (generation !== this.sessionGeneration) return false;
    const session = await this.store.loadUnlockedSession();
    if (generation !== this.sessionGeneration) return false;
    // An account switch, unlock or import replaced the signer while the
    // session was read, so the read predates that writer's queued save:
    // re-read instead of judging the new signer by the old session.
    if (this.unlockedSigner !== signer) return this.restoreUnlockedSession();
    if (!session) {
      this.resetSessionSecrets();
      return false;
    }
    if (session.expiresAt <= this.now()) {
      await this.expireUnlockedSession();
      return false;
    }
    // A restarted worker holds no secrets yet. Skipping the await when it
    // does keeps the signer check above and the comparison below in one turn.
    if (!(this.unlockedSigner && this.unlockedSessionKey) &&
        !await this.restoreSessionSecrets(session, generation)) {
      return false;
    }
    return this.acceptRestoredSession(session, generation);
  }

  private async acceptRestoredSession(session: StoredUnlockedSession, generation: number): Promise<boolean> {
    if (generation !== this.sessionGeneration) return false;
    if (this.unlockedSigner?.address !== session.publicKey) {
      return this.discardRestoredSession(generation);
    }
    this.unlockedSessionExpiresAt = session.expiresAt;
    return true;
  }

  private async resolveUnlockedSessionExpiry(): Promise<number> {
    const now = this.now();
    const expiresAt = await this.options.getUnlockedSessionExpiry?.(now);
    return typeof expiresAt === "number" && Number.isFinite(expiresAt)
      ? expiresAt
      : now + UNLOCKED_SESSION_TIMEOUT_MS;
  }

  private isSessionCurrent(generation: number, publicKey: string, sessionKey: string): boolean {
    return generation === this.sessionGeneration && this.unlockedSigner?.address === publicKey &&
      this.unlockedSessionKey === sessionKey;
  }

  private async sessionExpiry(publicKey: string, expiresAt?: number): Promise<number> {
    const resolved = expiresAt ?? await this.resolveUnlockedSessionExpiry();
    const current = await this.store.loadUnlockedSession();
    return current?.publicKey === publicKey && current.expiresAt > resolved ? current.expiresAt : resolved;
  }

  /** Saves the session it was queued for; false when a lock or new signer overtook it. */
  private async saveCurrentSession(generation: number, publicKey: string, sessionKey: string, expiresAt?: number): Promise<boolean> {
    const nextExpiresAt = await this.sessionExpiry(publicKey, expiresAt);
    if (!this.isSessionCurrent(generation, publicKey, sessionKey)) return false;
    await this.store.saveUnlockedSession({ publicKey, expiresAt: nextExpiresAt, sessionKey });
    if (!this.isSessionCurrent(generation, publicKey, sessionKey)) {
      // Still inside the session queue: cleanup cannot erase a newer save.
      await this.store.clearUnlockedSession();
      return false;
    }
    this.unlockedSessionExpiresAt = nextExpiresAt;
    return true;
  }

  private async writeUnlockedSession(expiresAt?: number): Promise<boolean> {
    const signer = this.unlockedSigner, sessionKey = this.unlockedSessionKey;
    if (!signer || !sessionKey) return false;
    const generation = this.sessionGeneration;
    return this.runAutomaticSendExclusive("wallet-session", () =>
      this.saveCurrentSession(generation, signer.address, sessionKey, expiresAt)
    );
  }

  private async persistUnlockedSession(expiresAt?: number): Promise<void> {
    if (!await this.writeUnlockedSession(expiresAt)) {
      throw new ProviderUnauthorizedError("wallet locked or changed during session save");
    }
  }

  private async clearUnlockedSession(): Promise<void> {
    this.sessionGeneration++;
    this.resetSessionSecrets();
    await this.runAutomaticSendExclusive("wallet-session", () => this.store.clearUnlockedSession());
  }

  private async expireUnlockedSession(): Promise<void> {
    await this.clearUnlockedSession();
    const state = await this.loadWalletState();
    if (!state) {
      return;
    }

    await Promise.allSettled(
      state.connectedOrigins.map((origin) =>
        this.emitDisconnectLifecycle(origin)
      )
    );
  }

  // Requires an unlocked wallet without counting as user activity: dapp
  // requests must not keep the auto-lock timer from expiring.
  private async requireUnlockedSigner(): Promise<WalletSigner> {
    await this.restoreUnlockedSession();
    // The key and its signer are always set and cleared together.
    if (!this.unlockedSigner) {
      throw new ProviderUnauthorizedError("wallet is locked");
    }
    return this.unlockedSigner;
  }

  private async requireSignerForState(state: StoredWalletState): Promise<WalletSigner> {
    const signer = await this.requireUnlockedSigner();
    this.requireAddress(state);
    if (signer.address !== state.publicKey) {
      throw new ProviderUnauthorizedError("wallet account changed; review the transaction again");
    }
    return signer;
  }

  /** Record explicit wallet activity: extends an unlocked session's auto-lock timer. */
  async touchUnlockedSession(): Promise<boolean> {
    if (!(await this.restoreUnlockedSession())) {
      return false;
    }
    // A lock or account switch that overtakes the extension queued its own
    // session write behind it: re-read the session that writer leaves.
    return await this.writeUnlockedSession() || this.restoreUnlockedSession();
  }

  private currentClient(state: StoredWalletState, { fresh = false } = {}): WalletNetworkClient {
    const activePreset = this.activeNetworkPreset(state);
    assertRpcTransportAllowed(state.rpcUrl, activePreset.allowInsecureHttp);
    const cacheKey = JSON.stringify([
      activePreset.id,
      activePreset.chainId,
      state.rpcUrl,
      state.dashboardUrl ?? null,
      activePreset.allowInsecureHttp === true
    ]);
    const cached = this.clients.get(cacheKey);
    if (!fresh && cached) {
      return cached;
    }
    const client = this.options.createClient
      ? this.options.createClient(state)
      : new XianClient({
          vmProfile: "xian_vm_v2",
          rpcUrl: state.rpcUrl,
          dashboardUrl: state.dashboardUrl
        });
    if (!fresh) this.clients.set(cacheKey, client);
    return client;
  }

  private requireStoredWallet(
    state: StoredWalletState | null
  ): StoredWalletState {
    if (!state) {
      throw new ProviderUnauthorizedError("wallet is not configured");
    }
    return normalizeStoredWalletNetworks(state);
  }

  private async resolveTokenMetadataForState(
    state: StoredWalletState,
    contract: string
  ): Promise<{
    contract: string;
    name: string | null;
    symbol: string | null;
    logoUrl: string | null;
    logoSvg: string | null;
  }> {
    const normalizedContract = contract.trim();
    const client = this.currentClient(state);
    const metadata = await client.getTokenMetadata(normalizedContract);
    if (!metadata.name && !metadata.symbol) await assertContractExists(client, normalizedContract);

    return {
      contract: normalizedContract,
      name: trimNullableString(metadata.name),
      symbol: trimNullableString(metadata.symbol),
      logoUrl: trimNullableString(metadata.logoUrl),
      logoSvg: trimNullableString(metadata.logoSvg)
    };
  }

  private async hydrateWatchedAssetIcons(
    state: StoredWalletState
  ): Promise<StoredWalletState> {
    const assetsMissingIcons = state.watchedAssets.some(
      (asset) => !trimOptionalString(asset.icon)
    );
    if (!assetsMissingIcons) {
      return state;
    }

    const icons = new Map<string, string>();
    await Promise.all(
      state.watchedAssets.map(async (asset) => {
        if (trimOptionalString(asset.icon)) {
          return;
        }
        try {
          const metadata = await this.resolveTokenMetadataForState(
            state,
            asset.contract
          );
          const icon = metadata.logoSvg ?? metadata.logoUrl ?? undefined;
          if (icon) {
            icons.set(asset.contract, icon);
          }
        } catch {
          // The asset keeps its placeholder until its metadata can be read.
        }
      })
    );

    if (icons.size === 0) {
      return state;
    }
    return this.updateWalletState((current) => ({
      ...current,
      watchedAssets: current.watchedAssets.map((asset) => {
        const icon = icons.get(asset.contract);
        return icon && !trimOptionalString(asset.icon) ? { ...asset, icon } : asset;
      })
    }));
  }

  private requireAccounts(state: StoredWalletState): WalletAccount[] {
    if (!state.accounts || state.accounts.length === 0) {
      throw new Error("wallet state has no accounts");
    }
    return state.accounts;
  }

  private async sessionKeyForState(
    state: StoredWalletState,
    password: string
  ): Promise<string> {
    return deriveWalletSessionKey(
      password,
      state.walletEncryptionSalt,
      state.walletEncryptionIterations
    );
  }

  private async decryptMnemonicForState(
    state: StoredWalletState,
    password: string
  ): Promise<string> {
    if (!state.encryptedMnemonic) {
      throw new Error("wallet does not have a recovery phrase");
    }
    return decryptMnemonicWithSessionKey(
      state.encryptedMnemonic,
      await this.sessionKeyForState(state, password)
    );
  }

  private async requireUnlockedSessionKey(): Promise<string> {
    if (!(await this.restoreUnlockedSession()) || !this.unlockedSessionKey) {
      throw new ProviderUnauthorizedError("wallet is locked");
    }
    return this.unlockedSessionKey;
  }

  private activeNetworkPreset(state: StoredWalletState): WalletNetworkPreset {
    const normalized = normalizeStoredWalletNetworks(state);
    return (
      normalized.networkPresets.find(
        (preset) => preset.id === normalized.activeNetworkId
      ) ??
      normalized.networkPresets[0] ??
      createLocalNetworkPreset()
    );
  }

  private async loadWalletState(): Promise<StoredWalletState | null> {
    const state = await this.store.loadState();
    if (!state) {
      return null;
    }

    // The address in use always follows from what is known about the network, also in wallets of earlier versions.
    const normalized = withShownAddress(normalizeStoredWalletNetworks(state));
    if (JSON.stringify(normalized) !== JSON.stringify(state)) {
      await this.store.saveState(normalized);
    }

    return normalized;
  }

  private displayChainId(
    preset: WalletNetworkPreset,
    resolvedChainId: string | undefined
  ): string | undefined {
    return resolvedChainId ?? preset.chainId;
  }

  /** Use a fresh SDK client. A previous status answer can outlive a change of chain at the same URL. */
  private async signingChainId(state: StoredWalletState, client = this.currentClient(state, { fresh: true })): Promise<string> {
    const configured = this.activeNetworkPreset(state).chainId;
    if (!configured) {
      throw new ProviderChainMismatchError("Enter the expected chain ID in Settings → Networks before signing.");
    }
    const chainId = await client.getChainId();
    if (configured !== chainId) {
      throw new ProviderChainMismatchError(
        `This node runs chain ${chainId}, but the network is set to ${configured}. Nothing was signed.`
      );
    }
    return chainId;
  }

  private async captureApprovalNetworkContext(
    state: StoredWalletState,
    preset: WalletNetworkPreset
  ): Promise<ApprovalNetworkContext> {
    const networkState =
      this.activeNetworkPreset(state).id === preset.id
        ? state
        : this.applyActivePreset(state, preset.id);
    return {
      presetId: preset.id,
      rpcUrl: preset.rpcUrl,
      configuredChainId: preset.chainId,
      chainId: this.displayChainId(
        preset,
        await this.safeGetChainId(networkState)
      )
    };
  }

  private async captureApprovalContext(
    state: StoredWalletState,
    targetPreset?: WalletNetworkPreset
  ): Promise<ApprovalContext> {
    const activePreset = this.activeNetworkPreset(state);
    return {
      account: state.publicKey,
      network: await this.captureApprovalNetworkContext(state, activePreset),
      targetNetwork: targetPreset
        ? await this.captureApprovalNetworkContext(state, targetPreset)
        : undefined
    };
  }

  private approvalNetworkContextsMatch(
    expected: ApprovalNetworkContext,
    actual: ApprovalNetworkContext
  ): boolean {
    return (
      expected.presetId === actual.presetId &&
      expected.rpcUrl === actual.rpcUrl &&
      expected.configuredChainId === actual.configuredChainId &&
      expected.chainId === actual.chainId
    );
  }

  private async assertApprovalContext(
    approval: PersistedApproval,
    state: StoredWalletState
  ): Promise<ApprovalContext> {
    if (!isApprovalContext(approval.context)) {
      throw new ProviderUnauthorizedError(
        "approval predates wallet context binding; request it again"
      );
    }
    if (
      approval.record.kind === "switchChain" &&
      !approval.context.targetNetwork
    ) {
      throw new ProviderUnauthorizedError(
        "chain-switch approval has no bound target network; request it again"
      );
    }

    await this.assertSigningContext(approval.context, state);

    if (approval.context.targetNetwork) {
      const targetPreset = state.networkPresets.find(
        (preset) => preset.id === approval.context?.targetNetwork?.presetId
      );
      if (!targetPreset) {
        throw new ProviderUnauthorizedError(
          "requested network changed after this request was reviewed"
        );
      }
      const target = await this.captureApprovalNetworkContext(
        state,
        targetPreset
      );
      if (
        !this.approvalNetworkContextsMatch(
          approval.context.targetNetwork,
          target
        )
      ) {
        throw new ProviderUnauthorizedError(
          "requested network changed after this request was reviewed"
        );
      }
    }

    return approval.context;
  }

  private async assertSigningContext(context: ApprovalContext, state: StoredWalletState): Promise<void> {
    if (!isApprovalContext(context)) {
      throw new ProviderUnauthorizedError("wallet signing context is unavailable; review the transaction again");
    }
    const current = await this.captureApprovalContext(state);
    if (context.account !== current.account || !this.approvalNetworkContextsMatch(context.network, current.network)) {
      throw new ProviderUnauthorizedError("wallet account or network changed after this request was reviewed");
    }
  }

  private networkStatus(
    preset: WalletNetworkPreset,
    resolvedChainId: string | undefined
  ): WalletNetworkStatus {
    if (!preset.chainId) return "unconfigured";
    if (!resolvedChainId) {
      return "unreachable";
    }
    if (preset.chainId !== resolvedChainId) {
      return "mismatch";
    }
    return "ready";
  }

  private async emitChainChangedForConnectedOrigins(
    state: StoredWalletState,
    previousChainId?: string
  ): Promise<void> {
    if (state.connectedOrigins.length === 0) {
      return;
    }

    const preset = this.activeNetworkPreset(state);
    const nextChainId = this.displayChainId(
      preset,
      await this.safeGetChainId(state)
    );

    if (!nextChainId || nextChainId === previousChainId) {
      return;
    }

    await Promise.allSettled(
      state.connectedOrigins.map((origin) =>
        this.broadcastProviderEvent("chainChanged", [nextChainId], origin)
      )
    );
  }

  /** Changes the networks. The account in use may have another address after that. */
  private async changeNetwork(before: StoredWalletState, previousChainId: string | undefined, update: (state: StoredWalletState) => StoredWalletState): Promise<void> {
    // Until the new network has answered there may be no address, which is nothing to tell yet.
    this.toldAddress ??= this.accountsOf(before)[0];
    let next = await this.updateAccounts(update);
    if (await this.restoreUnlockedSession()) ({ state: next } = await this.meetNetwork());
    await this.emitChainChangedForConnectedOrigins(next, previousChainId);
    await this.emitAccountChange(before, next);
  }

  private applyActivePreset(
    state: StoredWalletState,
    presetId: string
  ): StoredWalletState {
    const normalized = normalizeStoredWalletNetworks(state);
    const preset = normalized.networkPresets.find((entry) => entry.id === presetId);
    if (!preset) {
      throw new Error("network preset not found");
    }

    return {
      ...normalized,
      activeNetworkId: preset.id,
      rpcUrl: preset.rpcUrl,
      dashboardUrl: preset.dashboardUrl
    };
  }

  private requireConnectedOrigin(state: StoredWalletState, origin: string): void {
    if (!state.connectedOrigins.includes(origin)) {
      throw new ProviderUnauthorizedError("site is not connected to this wallet");
    }
  }

  private async safeGetChainId(
    state: StoredWalletState | null
  ): Promise<string | undefined> {
    if (!state) {
      return undefined;
    }
    try {
      return await this.withTimeout(
        this.currentClient(state, { fresh: true }).getChainId(),
        SAFE_CHAIN_ID_LOOKUP_TIMEOUT_MS
      );
    } catch {
      return undefined;
    }
  }

  private async withTimeout<T>(
    promise: Promise<T>,
    timeoutMs: number
  ): Promise<T> {
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          timeoutId = globalThis.setTimeout(() => {
            reject(new Error("operation timed out"));
          }, timeoutMs);
        })
      ]);
    } finally {
      if (timeoutId !== undefined) {
        globalThis.clearTimeout(timeoutId);
      }
    }
  }

  private async buildWalletInfo(
    state: StoredWalletState | null,
    origin: string
  ): Promise<XianWalletInfo> {
    if (!state) {
      return {
        accounts: [],
        connected: false,
        locked: true,
        capabilities: this.providerCapabilities(),
        wallet: this.options.wallet
      };
    }

    const connected = state.connectedOrigins.includes(origin);
    const unlocked = await this.restoreUnlockedSession();
    const preset = this.activeNetworkPreset(state);
    const resolvedChainId = await this.safeGetChainId(state);

    return {
      accounts: connected && unlocked ? this.accountsOf(state) : [],
      selectedAccount: connected && unlocked ? state.publicKey || undefined : undefined,
      chainId: this.displayChainId(preset, resolvedChainId),
      connected,
      locked: !unlocked,
      capabilities: this.providerCapabilities(),
      wallet: this.options.wallet
    };
  }

  /**
   * Puts a complete wallet in the place of the present one. The session is
   * closed first and opened last: stopped in between, the wallet is locked,
   * and never open with the keys of another one.
   */
  private async replaceWallet(
    state: StoredWalletState,
    unlocked: { mnemonic?: string; sessionKey: string }
  ): Promise<PopupState> {
    const next = withShownAddress(normalizeStoredWalletNetworks(state));
    const { privateKey, signer } = await this.openAccount(next, unlocked.sessionKey);
    await this.clearUnlockedSession();
    await this.invalidatePendingRequests(
      new ProviderUnauthorizedError("wallet was replaced")
    );
    await this.store.saveState(next, { replace: true });
    this.unlockedPrivateKey = privateKey;
    this.unlockedSigner = signer;
    this.unlockedMnemonic = unlocked.mnemonic ?? null;
    this.unlockedSessionKey = unlocked.sessionKey;
    await this.persistUnlockedSession();
    return this.getPopupState();
  }

  /**
   * Changes part of the stored wallet. The change is applied to the latest
   * state, one writer at a time: a writer that saved a state it read earlier
   * would undo what the user did since, such as revoking a rule.
   */
  private async updateWalletState(
    update: (state: StoredWalletState) => StoredWalletState
  ): Promise<StoredWalletState> {
    return this.runAutomaticSendExclusive("wallet-state", async () => {
      const state = this.requireStoredWallet(await this.loadWalletState());
      const next = update(state);
      if (next !== state) {
        await this.store.saveState(next);
      }
      return next;
    });
  }

  private async upsertTrustedDappPolicy(
    policy: XianDappPolicy
  ): Promise<void> {
    await this.updateWalletState((state) => ({
      ...state,
      trustedDappPolicies: [
        ...(state.trustedDappPolicies ?? []).filter(
          (existing) => !xianDappPoliciesHaveSameScope(existing, policy)
        ),
        policy
      ]
    }));
  }

  private async touchTrustedDappPolicy(policyId: string): Promise<void> {
    await this.updateWalletState((state) => ({
      ...state,
      trustedDappPolicies: (state.trustedDappPolicies ?? []).map((policy) =>
        policy.id === policyId
          ? {
              ...policy,
              lastUsedAt: this.now(),
              useCount: (policy.useCount ?? 0) + 1
            }
          : policy
      )
    }));
  }

  private async maybeExecuteTrustedDappRequest(
    state: StoredWalletState,
    origin: string,
    request: XianProviderRequest,
    context: ApprovalContext
  ): Promise<{ kind: "result"; value: unknown } | null> {
    const { account, network: { chainId } } = context;
    if (!chainId) {
      return null;
    }

    const match = findMatchingXianDappPolicy(
      // Rules without a chi cap predate the cap requirement and are not honoured.
      (state.trustedDappPolicies ?? []).filter((policy) => policy.maxChi != null),
      {
        origin,
        account,
        chainId,
        now: this.now()
      },
      request
    );

    if (!match.matched || !match.policy) {
      return null;
    }

    const value = await this.executeApprovedRequest(origin, request, undefined, undefined, context);
    // The usage count is informational. A failed write cannot undo a send.
    await this.touchTrustedDappPolicy(match.policy.id).catch(() => undefined);
    return {
      kind: "result",
      value
    };
  }

  private async rememberApprovalPolicy(
    approval: PersistedApproval,
    argumentScope: XianDappPolicyArgumentScope
  ): Promise<void> {
    const context = approval.context;
    if (!context?.network.chainId) {
      return;
    }
    const chi = parseXianDappAction(approval.record.request)?.chi;
    if (chi == null || chi === "") {
      return;
    }
    const activeChainId = context.network.chainId;
    const policy = createXianDappPolicyForRequest({
      id: this.createId(),
      origin: approval.record.origin,
      account: context.account,
      chainId: activeChainId,
      request: approval.record.request,
      now: this.now(),
      expiresAt: this.now() + TRUSTED_DAPP_POLICY_TTL_MS,
      argumentScope
    });
    if (policy) await this.upsertTrustedDappPolicy(policy);
  }

  private async updateWatchedAssets(
    updater: (assets: StoredWalletState["watchedAssets"]) => StoredWalletState["watchedAssets"]
  ): Promise<void> {
    await this.updateWalletState((state) => ({
      ...state,
      watchedAssets: updater(state.watchedAssets)
    }));
  }

  private async fetchDetectedAssets(
    state: StoredWalletState | null
  ): Promise<WalletDetectedAsset[]> {
    if (!state?.publicKey) {
      return [];
    }

    const client = this.currentClient(state);
    const trackedContracts = new Set(
      state.watchedAssets.map((asset) => asset.contract)
    );
    const detectedAssets: WalletDetectedAsset[] = [];
    const seenContracts = new Set<string>();
    const pageSize = 200;
    let offset = 0;

    while (true) {
      const page = await client.getTokenBalances(state.publicKey, {
        limit: pageSize,
        offset
      });

      for (const item of page.items) {
        const contract = item.contract.trim();
        if (!contract || seenContracts.has(contract)) {
          continue;
        }
        seenContracts.add(contract);
        detectedAssets.push({
          contract,
          name: trimOptionalIndexedString(item.name),
          symbol: trimOptionalIndexedString(item.symbol),
          icon: trimOptionalIndexedString(item.logoUrl),
          balance: item.balance,
          tracked: trackedContracts.has(contract)
        });
      }

      const fetched = page.items.length;
      if (fetched === 0 || offset + fetched >= page.total) {
        break;
      }
      offset += fetched;
    }

    detectedAssets.sort((left, right) => {
      if (left.tracked !== right.tracked) {
        return left.tracked ? 1 : -1;
      }
      return left.contract.localeCompare(right.contract);
    });
    return detectedAssets;
  }

  private sanitizeNetworkPresetInput(
    input: WalletNetworkPresetInput
  ): WalletNetworkPresetInput {
    const name = input.name.trim();
    const rpcUrl = input.rpcUrl.trim();
    if (!name) {
      throw new TypeError("network preset name is required");
    }
    if (!rpcUrl) {
      throw new TypeError("network preset rpcUrl is required");
    }
    const allowInsecureHttp = input.allowInsecureHttp === true;
    assertRpcTransportAllowed(rpcUrl, allowInsecureHttp);
    const chainId = trimOptionalString(input.chainId);
    if (!chainId) throw new TypeError("Enter the expected chain ID.");
    return {
      ...input,
      id: trimOptionalString(input.id),
      name,
      chainId,
      rpcUrl,
      dashboardUrl: trimOptionalString(input.dashboardUrl),
      allowInsecureHttp,
      makeActive: input.makeActive ?? false
    };
  }

  private confirmOrCreatePreset(
    sanitized: WalletNetworkPresetInput,
    presetId: string,
    existingPreset?: WalletNetworkPreset
  ): WalletNetworkPreset {
    if (existingPreset?.builtin && existingPreset.chainId) {
      throw new Error("built-in network presets cannot be edited");
    }

    // Only the ID can be confirmed on an older built-in preset. Keep its
    // identity so that its journal and private recovery profile stay visible.
    return existingPreset?.builtin
      ? { ...existingPreset, chainId: sanitized.chainId }
      : normalizePresetInputValue(
          { ...sanitized, id: presetId, builtin: false, strictAccounts: existingPreset?.strictAccounts },
          { id: presetId, name: sanitized.name, rpcUrl: sanitized.rpcUrl }
        );
  }

  private upsertNetworkPresetInState(
    state: StoredWalletState,
    input: WalletNetworkPresetInput
  ): StoredWalletState {
    const normalized = normalizeStoredWalletNetworks(state);
    const sanitized = this.sanitizeNetworkPresetInput(input);
    const presetId = sanitized.id ?? this.createId();
    const existingPreset = normalized.networkPresets.find(
      (preset) => preset.id === presetId
    );
    const nextPreset = this.confirmOrCreatePreset(sanitized, presetId, existingPreset);

    const nextPresets = normalized.networkPresets.filter(
      (preset) => preset.id !== presetId
    );
    nextPresets.push(nextPreset);

    const nextActiveNetworkId =
      sanitized.makeActive || normalized.activeNetworkId === presetId
        ? presetId
        : normalized.activeNetworkId;

    return this.applyActivePreset(
      {
        ...normalized,
        networkPresets: nextPresets
      },
      nextActiveNetworkId
    );
  }

  private async broadcastProviderEvent(
    event: string,
    args: unknown[],
    targetOrigin?: string
  ): Promise<void> {
    await this.options.onProviderEvent?.(event, args, targetOrigin);
  }

  private async emitConnectionLifecycle(
    origin: string,
    chainId: string,
    state: StoredWalletState
  ): Promise<void> {
    await this.broadcastProviderEvent("connect", [{ chainId }], origin);
    await this.broadcastProviderEvent("accountsChanged", [this.accountsOf(state)], origin);
    await this.broadcastProviderEvent("chainChanged", [chainId], origin);
  }

  private async emitDisconnectLifecycle(origin?: string): Promise<void> {
    await this.broadcastProviderEvent("accountsChanged", [[]], origin);
    await this.broadcastProviderEvent(
      "disconnect",
      [{ code: 4100, message: "wallet disconnected" }],
      origin
    );
  }

  private async notifyUnlockedOrigins(state: StoredWalletState): Promise<void> {
    if (state.connectedOrigins.length === 0) {
      return;
    }

    const chainId =
      this.displayChainId(
        this.activeNetworkPreset(state),
        await this.safeGetChainId(state)
      ) ?? "unknown";

    await Promise.allSettled(
      state.connectedOrigins.map((origin) =>
        this.emitConnectionLifecycle(origin, chainId, state)
      )
    );
  }

  private accountsOf(state: StoredWalletState): string[] {
    return uncheckedAddressText(state) === null ? [state.publicKey] : [];
  }

  /** The address that connected sites heard of last. Several looks at the network can notice one change. */
  private toldAddress: string | undefined;
  /** Tells connected sites when another address is in use, also when only the network changed. */
  private async emitAccountChange(before: StoredWalletState | null, next: StoredWalletState): Promise<void> {
    const told = this.toldAddress ?? (before ? this.accountsOf(before)[0] : undefined);
    this.toldAddress = this.accountsOf(next)[0] ?? "";
    if ((told ?? "") !== this.toldAddress) await this.emitSelectedAccountChangedForConnectedOrigins(next);
  }

  private async emitSelectedAccountChangedForConnectedOrigins(
    state: StoredWalletState
  ): Promise<void> {
    if (state.connectedOrigins.length === 0) {
      return;
    }

    if (await this.restoreUnlockedSession()) {
      await Promise.allSettled(
        state.connectedOrigins.map((origin) =>
          this.broadcastProviderEvent(
            "accountsChanged",
            [this.accountsOf(state)],
            origin
          )
        )
      );
      return;
    }

    await Promise.allSettled(
      state.connectedOrigins.map((origin) =>
        this.emitDisconnectLifecycle(origin)
      )
    );
  }

  private async invalidatePendingRequests(reason: unknown): Promise<void> {
    const requestStates = await this.store.listRequestStates();
    const settledPendingRequestIds = new Set<string>();

    for (const requestState of requestStates) {
      if (requestState.status !== "pending") {
        continue;
      }
      settledPendingRequestIds.add(requestState.requestId);
      await this.rejectRequest(requestState, reason);
    }

    for (const [requestId, waiter] of this.requestWaiters.entries()) {
      if (!settledPendingRequestIds.has(requestId)) {
        waiter.reject(reason);
      }
    }
    this.requestWaiters.clear();

    for (const approval of await this.store.listApprovalStates()) {
      await this.store.deleteApprovalState(approval.id);
    }
  }

  private async prepareTransaction(
    state: StoredWalletState,
    intent: XianTransactionIntent
  ): Promise<XianUnsignedTransaction> {
    const signer = await this.requireSignerForState(state);
    assertExpectedSender(intent.expectedSender, signer.address);
    const client = this.currentClient(state);
    const activeChainId = await this.signingChainId(state);

    if (intent.chainId && intent.chainId !== activeChainId) {
      throw new ProviderChainMismatchError(
        "wallet is connected to a different chain"
      );
    }

    requirePrivateCallBudget(intent);
    return client.buildTx({
      sender: signer.address,
      contract: intent.contract,
      function: intent.function,
      kwargs: intent.kwargs,
      chainId: activeChainId,
      chi: parseIntentNumber(intent.chi, "chi"),
      chiSupplied: parseIntentNumber(intent.chiSupplied, "chiSupplied")
    });
  }

  private async runAutomaticSendExclusive<T>(
    scope: string,
    action: () => Promise<T>
  ): Promise<T> {
    const previous = this.automaticSendTails.get(scope) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => gate);
    this.automaticSendTails.set(scope, tail);
    await previous;
    try {
      return await action();
    } finally {
      release();
      if (this.automaticSendTails.get(scope) === tail) {
        this.automaticSendTails.delete(scope);
      }
    }
  }

  private async sendCallTransaction(
    state: StoredWalletState,
    intent: XianTransactionIntent,
    options?: WalletSendOptions
  ): Promise<TransactionSubmission> {
    const signer = await this.requireSignerForState(state);
    const sender = signer.address;
    assertExpectedSender(intent.expectedSender, sender);
    const client = this.currentClient(state);
    const activeChainId = await this.signingChainId(state);
    if (intent.chainId && intent.chainId !== activeChainId) {
      throw new ProviderChainMismatchError(
        "wallet is connected to a different chain"
      );
    }
    requirePrivateCallBudget(intent);
    if (client.sendTx) {
      const sendTx = client.sendTx.bind(client);
      let unsigned: XianUnsignedTransaction | undefined;
      return this.submitWithIdentity(client, options, (observe, broadcastOptions) => sendTx({
        sender,
        contract: intent.contract,
        function: intent.function,
        kwargs: intent.kwargs,
        // Each in-flight request must capture its own transaction before broadcast.
        signer: {
          getAddress: () => sender,
          signMessage: signer.signMessage.bind(signer),
          signTransaction: (tx) => {
            unsigned = tx;
            return this.signPreparedTransaction(state, tx);
          }
        },
        chainId: activeChainId,
        chi: parseIntentNumber(intent.chi, "chi"),
        chiSupplied: parseIntentNumber(intent.chiSupplied, "chiSupplied"),
        ...broadcastOptions,
        onPreparedTransaction: (prepared) => observe(prepared, unsigned)
      }));
    }

    // Custom clients used by embedders may not yet expose sendTx. Serialize the
    // full build/sign/broadcast lifecycle so two automatic sends cannot take the
    // same network nonce concurrently.
    const scope = `${activeChainId}\u0000${sender}`;
    return this.runAutomaticSendExclusive(scope, async () => {
      const tx = await this.prepareTransaction(state, intent);
      return this.sendPreparedTransaction(state, tx, options);
    });
  }

  private async signPreparedTransaction(
    state: StoredWalletState,
    tx: XianUnsignedTransaction
  ): Promise<XianSignedTransaction> {
    const signer = await this.requireSignerForState(state);
    return this.runAutomaticSendExclusive("hybrid-vault", async () => {
      const client = this.currentClient(state, { fresh: true });
      const activeChainId = await this.signingChainId(state, client);
      if (tx.payload.sender !== signer.address) {
        throw new ProviderUnauthorizedError("transaction sender does not match the active wallet");
      }
      if (tx.payload.chain_id !== activeChainId) {
        throw new ProviderChainMismatchError(
          "transaction chain does not match the active wallet chain"
        );
      }
      if (isPrivatePaymentCall(tx.payload)) {
        const { state: current, pin, lease } = await this.currentPrivateNetwork();
        if (!this.options.privateEngine || pin.chain_id !== activeChainId ||
            this.accountContext(current) !== this.accountContext(state)) {
          throw new PrivateCallIssue("Verify the current private network profile.");
        }
        const cap = await this.privateFeeCap(pin);
        const chi = tx.payload.chi_supplied;
        verifyPrivateBudget(chi, cap);
        if ((await this.currentPrivateNetwork()).lease !== lease) {
          throw Error("Wallet changed while checking the private fee budget.");
        }
      }
      return (await this.accountVault(state, client)).sign(tx, signer);
    });
  }

  private async sendPreparedTransaction(
    state: StoredWalletState,
    tx: XianUnsignedTransaction,
    options?: WalletSendOptions
  ): Promise<TransactionSubmission> {
    const client = this.currentClient(state);
    return this.submitWithIdentity(client, options, async (observe, broadcastOptions) => {
      const signed = await this.signPreparedTransaction(state, tx);
      await observe(prepareTransaction(signed, "xian_vm_v2"), tx);
      return client.broadcastTx(signed, broadcastOptions);
    });
  }

  private async reserveTransactionNonce(
    client: WalletNetworkClient, payload: XianUnsignedTransaction["payload"], txHash: string
  ): Promise<string> {
    const key = sendNonceKey(payload.chain_id, payload.sender, payload.nonce);
    const networkNonce = await client.getNonce?.(payload.sender).catch(() => undefined);
    const next = networkNonce === undefined ? undefined : BigInt(networkNonce);
    if (next !== undefined && BigInt(payload.nonce) < next) {
      throw new ProviderUnauthorizedError("transaction nonce was already used on this chain");
    }
    if (!await this.store.reserveSendNonce(key, txHash, next)) {
      throw new ProviderUnauthorizedError(
        "An earlier transaction of this account is not confirmed yet. Wait for it. " +
          `If it never arrives, you can send again after ${PENDING_SEND_MS / 60_000} minutes`
      );
    }
    return key;
  }

  private async submitWithIdentity(
    client: WalletNetworkClient,
    options: WalletSendOptions | undefined,
    submit: (
      observe: (prepared: PreparedTransaction, transaction?: XianUnsignedTransaction) => Promise<void>,
      options: Omit<WalletSendOptions, "onPreparedTransaction">
    ) => Promise<TransactionSubmission>
  ): Promise<TransactionSubmission> {
    const { onPreparedTransaction, ...broadcastOptions } = options ?? {};
    if (broadcastOptions.mode != null && !["async", "checktx", "commit"].includes(broadcastOptions.mode)) {
      throw new Error("mode must be one of: async, checktx, commit");
    }
    const identity: { txHash?: string; key?: string; payload?: XianUnsignedTransaction["payload"] } = {};
    let result: TransactionSubmission;
    try {
      result = await submit(async (prepared, transaction) => {
        const { txHash } = prepared;
        const payload = transaction?.payload;
        const key = payload && await this.reserveTransactionNonce(client, payload, txHash);
        try {
          await onPreparedTransaction?.(prepared);
        } catch (error) {
          if (key) await this.store.releaseSendNonce(key, txHash);
          throw error;
        }
        Object.assign(identity, { txHash, key, payload });
      }, broadcastOptions);
    } catch (error) {
      if (!identity.txHash) throw error;
      // The signed identity was persisted and handed off for broadcast.
      result = {
        submitted: true, admission: "unknown", finalized: false, txHash: identity.txHash,
        mode: broadcastOptions.mode ?? "checktx", nonce: identity.payload?.nonce ?? 0,
        chiSupplied: identity.payload?.chi_supplied ?? 0, response: {}
      };
    }
    if (result.admission === "unknown" && identity.payload) {
      // The stored nonce decides when to send again; the client would wait forever.
      const { sender, chain_id: chainId } = identity.payload;
      await client.resetNonceReservation?.(sender, chainId).catch(() => undefined);
    }
    const txHash = identity.txHash ?? result.txHash;
    const finalized = matchingReceipt(txHash, result.receipt);
    if (identity.key && identity.txHash && (finalized || rejectedSubmission(result, identity.payload))) {
      await this.store.releaseSendNonce(identity.key, identity.txHash).catch(() => undefined);
    }
    return { ...result, txHash, finalized, receipt: finalized ? result.receipt : undefined };
  }

  private async reportTransactionActivity(state: StoredWalletState, activity: TransactionActivity): Promise<void> {
    const { activeNetworkId, rpcUrl, publicKey } = state;
    try {
      await this.options.recordTransactionActivity?.({
        ...publicTransactionActivity(activity),
        scope: { activeNetworkId, rpcUrl, publicKey, configuredChainId: this.activeNetworkPreset(state).chainId }
      });
    } catch {
      // The local journal is a fallback. Its failure cannot change the transaction result.
    }
  }

  private async recordSubmissionActivity(
    state: StoredWalletState,
    call: WalletActivityCall,
    result: TransactionSubmission
  ): Promise<TransactionSubmission> {
    const activity = activityFromSubmission(call, result);
    if (activity) await this.reportTransactionActivity(state, activity);
    return publicSubmission(call, result);
  }

  private async sendCallWithActivity(
    state: StoredWalletState,
    intent: XianTransactionIntent,
    options: WalletSendOptions
  ): Promise<TransactionSubmission> {
    return this.sendWithActivity(state, intent, options, (settings) =>
      this.sendCallTransaction(state, intent, settings));
  }

  private async sendWithActivity(
    state: StoredWalletState,
    call: WalletActivityCall,
    options: WalletSendOptions,
    submit: (options: WalletSendOptions) => Promise<TransactionSubmission>
  ): Promise<TransactionSubmission> {
    const client = this.currentClient(state);
    const waitForReceipt = options.waitForTx && client.waitForTx?.bind(client);
    const result = await submit({
      ...options,
      ...(waitForReceipt ? { waitForTx: false } : {}),
      onPreparedTransaction: async (prepared) => {
        await options.onPreparedTransaction?.(prepared);
        // Before it goes out: the browser can end the wallet before the answer comes.
        await this.reportTransactionActivity(state, { txHash: prepared.txHash, status: "pending", success: false, call });
      }
    }).catch(error => callFailure(call, error));
    const submission = await this.recordSubmissionActivity(state, call, result);
    const { txHash } = submission;
    if (!waitForReceipt || rejectedSubmission(submission) || submission.finalized || !txHash) {
      return submission;
    }
    const { timeoutMs, pollIntervalMs } = options;
    const receipt = await waitForReceipt(txHash, { timeoutMs, pollIntervalMs }).catch(() => undefined);
    if (!matchingReceipt(txHash, receipt)) return submission;
    const chainId = await this.signingChainId(state).catch(() => undefined);
    if (chainId && state.publicKey) {
      const key = sendNonceKey(chainId, state.publicKey, submission.nonce);
      await this.store.releaseSendNonce(key, txHash).catch(() => undefined);
    }
    return this.recordSubmissionActivity(state, call, { ...submission, receipt, finalized: true });
  }

  private async executeApprovedRequest(
    origin: string,
    request: XianProviderRequest,
    dappMetadata?: WalletConnectedDappMetadata,
    approval?: PersistedApproval,
    trustedContext?: ApprovalContext
  ): Promise<unknown> {
    const state = this.requireStoredWallet(await this.loadWalletState());
    if (approval) {
      await this.assertApprovalContext(approval, state);
    }
    if (trustedContext) {
      await this.assertSigningContext(trustedContext, state);
    }

    const onPreparedTransaction = approval ? async (prepared: PreparedTransaction) => {
      const pending = await this.store.loadRequestState(approval.requestId);
      if (!pending || pending.status !== "pending" || !pending.execution) {
        throw new Error("approval execution is no longer active");
      }
      await this.store.saveRequestState({ ...pending, execution: {
        ...pending.execution, txHash: prepared.txHash
      } });
    } : undefined;

    switch (request.method) {
      case "xian_requestAccounts": {
        await this.requireUnlockedSigner();
        this.requireAddress(state);
        const chainId = this.displayChainId(
          this.activeNetworkPreset(state),
          await this.safeGetChainId(state)
        );
        const metadata = normalizeConnectedDappMetadataEntry(dappMetadata, { now: this.now() });
        const nextState = await this.updateWalletState((current) =>
          connectOriginInWallet(current, origin, metadata));
        await this.emitConnectionLifecycle(
          origin,
          chainId ?? "unknown",
          nextState
        );
        return [nextState.publicKey];
      }

      case "xian_switchChain": {
        this.requireConnectedOrigin(state, origin);
        await this.requireUnlockedSigner();
        const { chainId } = firstParamObject(request.params);
        const requestedChainId =
          typeof chainId === "string" ? chainId.trim() : "";
        if (!requestedChainId) {
          throw new TypeError("xian_switchChain requires a chainId string");
        }
        const previousChainId = this.displayChainId(
          this.activeNetworkPreset(state),
          await this.safeGetChainId(state)
        );
        if (previousChainId === requestedChainId) {
          return null;
        }
        const targetPreset = state.networkPresets.find(
          (preset) => preset.chainId === requestedChainId
        );
        if (!targetPreset) {
          throw new ProviderChainMismatchError(
            "wallet has no configured network preset for the requested chain"
          );
        }
        const nextState = this.applyActivePreset(state, targetPreset.id);
        const resolvedTargetChainId = this.displayChainId(
          targetPreset,
          await this.safeGetChainId(nextState)
        );
        if (resolvedTargetChainId !== requestedChainId) {
          throw new ProviderChainMismatchError(
            "configured network RPC reports a different chain"
          );
        }
        await this.changeNetwork(state, previousChainId, (current) => this.applyActivePreset(current, targetPreset.id));
        return null;
      }

      case "xian_watchAsset": {
        this.requireConnectedOrigin(state, origin);
        await this.requireUnlockedSigner();
        const asset = parseWatchedAsset(firstParamObject(request.params));
        await this.updateWatchedAssets((assets) => {
          const next = assets.filter((entry) => entry.contract !== asset.contract);
          next.push(asset);
          return next;
        });
        return true;
      }

      case "xian_signMessage": {
        this.requireConnectedOrigin(state, origin);
        const signer = await this.requireSignerForState(state);
        const { message } = firstParamObject(request.params);
        if (typeof message !== "string") {
          throw new TypeError("xian_signMessage requires a message string");
        }
        if (isUnsafeMessageToSign(message)) {
          throw new Error(
            "refusing to sign a transaction-like payload as a plain message"
          );
        }
        await (await this.accountVault(state)).assertLegacyMessageSigning(state.publicKey);
        const chainId = await this.signingChainId(state);
        return signer.signMessage(
          createXianMessageSigningPayload({
            account: state.publicKey,
            chainId,
            message
          })
        );
      }

      case "xian_signTransaction": {
        this.requireConnectedOrigin(state, origin);
        await this.requireUnlockedSigner();
        const { tx } = firstParamObject(request.params);
        const transaction = tx as XianUnsignedTransaction;
        return this.signPreparedTransaction(state, transaction).catch(error => callFailure(transaction.payload, error));
      }

      case "xian_sendTransaction": {
        this.requireConnectedOrigin(state, origin);
        await this.requireUnlockedSigner();
        const { tx, mode, waitForTx, timeoutMs, pollIntervalMs } =
          firstParamObject(request.params);

        const transaction = tx as XianUnsignedTransaction;
        const result = await this.sendWithActivity(state, transaction.payload, {
          onPreparedTransaction,
          mode: mode as BroadcastMode | undefined,
          waitForTx: waitForTx as boolean | undefined,
          timeoutMs: timeoutMs as number | undefined,
          pollIntervalMs: pollIntervalMs as number | undefined
        }, (options) => this.sendPreparedTransaction(state, transaction, options));
        return providerTransactionOutcome(result);
      }

      case "xian_sendCall": {
        this.requireConnectedOrigin(state, origin);
        await this.requireUnlockedSigner();
        const { intent, mode, waitForTx, timeoutMs, pollIntervalMs } =
          firstParamObject(request.params);
        const result = await this.sendCallWithActivity(state, intent as XianTransactionIntent, {
          onPreparedTransaction,
          mode: mode as BroadcastMode | undefined,
          waitForTx: waitForTx as boolean | undefined,
          timeoutMs: timeoutMs as number | undefined,
          pollIntervalMs: pollIntervalMs as number | undefined
        });
        return providerTransactionOutcome(result);
      }

      default:
        throw new ProviderUnsupportedMethodError(request.method);
    }
  }

  private async fulfillRequest(
    requestState: StoredProviderRequest,
    result: unknown
  ): Promise<ProviderRequestStatusResult> {
    try {
      await this.store.saveRequestState({
        ...requestState,
        execution: (await this.store.loadRequestState(requestState.requestId))?.execution,
        updatedAt: this.now(),
        status: "fulfilled",
        result,
        error: undefined
      });
    } catch (error) {
      // The prepared hash is already durable. A poll can recover it as pending.
      // Writing a rejection here would turn a storage outage into a second payment.
      if (!isRecord(result) || !result.submitted || !result.txHash) throw error;
    }
    const waiter = this.requestWaiters.get(requestState.requestId);
    if (waiter) {
      this.requestWaiters.delete(requestState.requestId);
      waiter.resolve(result);
    }
    return {
      status: "fulfilled",
      result
    };
  }

  private async rejectRequest(
    requestState: StoredProviderRequest,
    error: unknown
  ): Promise<ProviderRequestStatusResult> {
    const execution = (await this.store.loadRequestState(requestState.requestId))?.execution;
    const serialized = serializeError(error);
    if (execution?.txHash) {
      serialized.data = {
        ...(isRecord(serialized.data) ? serialized.data : {}),
        txHash: execution.txHash,
        submissionMayHaveOccurred: true
      };
    }
    const nextState: StoredProviderRequest = {
      ...requestState,
      execution,
      updatedAt: this.now(),
      status: "rejected",
      result: undefined,
      error: serialized
    };
    await this.store.saveRequestState(nextState);
    const waiter = this.requestWaiters.get(requestState.requestId);
    if (waiter) {
      this.requestWaiters.delete(requestState.requestId);
      waiter.reject(hydrateError(serialized));
    }
    return {
      status: "rejected",
      error: serialized
    };
  }

  /** Run at most one simulation. Its fee policy, cap and usage belong to one review. */
  private async approvalFees(request: XianProviderRequest, account?: string) {
    const target = sendCallTarget(request);
    if (!account || !target) {
      const prepared = request.method === "xian_signTransaction" || request.method === "xian_sendTransaction";
      return { request, feePolicy: prepared ? await this.getFeePolicy() : null };
    }
    const { intent, firstParam } = target;
    const kwargs = isRecord(intent.kwargs) ? intent.kwargs : {};
    const call = { ...intent, kwargs };
    requirePrivateCallBudget(call);
    if (isPrivatePaymentCall(call)) return { request, feePolicy: await this.getFeePolicy() };
    const client = this.currentClient(this.requireStoredWallet(await this.loadWalletState()));
    const estimate = await client.estimateChi({
      sender: account, contract: intent.contract, function: intent.function, kwargs
    }).catch(() => null);
    const feePolicy = await readFeePolicy(client, estimate?.simulation);
    return quotedCall(request, { firstParam, intent: call }, estimate, feePolicy);
  }

  private async assertApprovalCapacity(origin: string, method: string): Promise<void> {
    const kind = approvalKindFromMethod(method);
    const pending = (await this.store.listApprovalStates()).filter(
      (approval) => approval.record.origin === origin
    );
    const pendingOfKind = pending.filter((approval) =>
      kind === "connect" ? approval.record.kind === "connect" : approval.record.kind !== "connect"
    ).length;
    const limit = kind === "connect" ? 1 : MAX_PENDING_APPROVALS_PER_ORIGIN;
    if (pendingOfKind >= limit) {
      throw new ProviderRequestPendingError(
        kind === "connect"
          ? "a connect request from this site is already pending"
          : "too many requests from this site are already pending"
      );
    }
  }

  private async createApprovalRequest(
    requestState: StoredProviderRequest,
    context: ApprovalContext
  ): Promise<ProviderRequestStartResult> {
    const { request, feePolicy, estimatedChi } = await this.approvalFees(requestState.request, context.account);
    const record: PendingApprovalRecord = {
      id: this.createId(),
      origin: requestState.origin,
      kind: approvalKindFromMethod(requestState.request.method),
      request,
      createdAt: this.now()
    };
    const view = buildApprovalView(record, {
      account: context.account,
      chainId: context.network.chainId,
      targetChainId: context.targetNetwork?.chainId,
      feePolicy,
      estimatedChi,
      payout: await describeTreasuryPayout(parseXianDappAction(request), async (contract, variable, keys) =>
        this.currentClient(this.requireStoredWallet(await this.loadWalletState())).getState!(contract, variable, keys))
    });
    const approval: PersistedApproval = {
      id: record.id,
      requestId: requestState.requestId,
      record,
      view,
      context
    };

    const pending: StoredProviderRequest = {
      ...requestState,
      request,
      updatedAt: this.now(),
      status: "pending",
      approvalId: record.id
    };
    try {
      if (this.store.savePendingApproval) {
        await this.store.savePendingApproval(approval, pending);
      } else {
        await this.store.saveApprovalState(approval);
        await this.store.saveRequestState(pending);
      }
    } catch (error) {
      await this.store.deleteApprovalState(record.id);
      await this.store.deleteRequestState(requestState.requestId);
      throw error;
    }
    try {
      await this.options.onApprovalRequested?.(record.id, view);
      return { status: "pending", approvalId: record.id };
    } catch (error) {
      // A side panel can answer before the separate review window finishes opening.
      // Only remove a request if we won the claim against that answer.
      if (!await this.dismissApproval(record.id, error)) {
        return this.repeatedRequestResult(pending, pending.origin);
      }
      await this.store.deleteRequestState(pending.requestId);
      throw error;
    }
  }

  private async executeImmediateRequest(
    state: StoredWalletState | null,
    origin: string,
    request: XianProviderRequest,
    dappMetadata?: WalletConnectedDappMetadata
  ): Promise<
    | { kind: "result"; value: unknown }
    | { kind: "approval"; context: ApprovalContext }
  > {
    switch (request.method) {
      case "xian_getWalletInfo":
        return {
          kind: "result",
          value: await this.buildWalletInfo(state, origin)
        };

      case "xian_requestAccounts": {
        await this.requireUnlockedSigner();
        const walletState = await this.walletWithAddress(state);
        this.requireAddress(walletState);
        if (walletState.connectedOrigins.includes(origin)) {
          const metadata = normalizeConnectedDappMetadataEntry(dappMetadata, { now: this.now() });
          const nextState = await this.updateWalletState((current) =>
            current.connectedOrigins.includes(origin)
              ? connectOriginInWallet(current, origin, metadata)
              : current);
          this.requireConnectedOrigin(nextState, origin);
          return {
            kind: "result",
            value: this.accountsOf(nextState)
          };
        }

        return {
          kind: "approval",
          context: await this.captureApprovalContext(walletState)
        };
      }

      case "xian_disconnect": {
        if (!state) {
          return {
            kind: "result",
            value: null
          };
        }
        await this.updateWalletState((current) => disconnectOriginInWallet(current, origin));
        await this.emitDisconnectLifecycle(origin);
        return {
          kind: "result",
          value: null
        };
      }

      case "xian_accounts":
        if (!state || !(await this.restoreUnlockedSession()) || !state.connectedOrigins.includes(origin)) {
          return {
            kind: "result",
            value: []
          };
        }
        return {
          kind: "result",
          value: this.accountsOf(await this.walletWithAddress(state))
        };

      case "xian_chainId":
        {
          const walletState = this.requireStoredWallet(state);
          return {
            kind: "result",
            value: this.displayChainId(
              this.activeNetworkPreset(walletState),
              await this.safeGetChainId(walletState)
            ) ?? null
          };
        }

      case "xian_switchChain": {
        const walletState = this.requireStoredWallet(state);
        this.requireConnectedOrigin(walletState, origin);
        await this.requireUnlockedSigner();
        const { chainId } = firstParamObject(request.params);
        const requestedChainId =
          typeof chainId === "string" ? chainId.trim() : "";
        if (!requestedChainId) {
          throw new TypeError("xian_switchChain requires a chainId string");
        }
        const previousChainId = this.displayChainId(
          this.activeNetworkPreset(walletState),
          await this.safeGetChainId(walletState)
        );
        if (previousChainId === requestedChainId) {
          return {
            kind: "result",
            value: null
          };
        }

        const targetPreset = walletState.networkPresets.find(
          (preset) => preset.chainId === requestedChainId
        );
        if (!targetPreset) {
          throw new ProviderChainMismatchError(
            "wallet has no configured network preset for the requested chain"
          );
        }
        const context = await this.captureApprovalContext(
          walletState,
          targetPreset
        );
        if (context.targetNetwork?.chainId !== requestedChainId) {
          throw new ProviderChainMismatchError(
            "configured network RPC reports a different chain"
          );
        }
        return {
          kind: "approval",
          context
        };
      }

      case "xian_watchAsset": {
        const walletState = this.requireStoredWallet(state);
        this.requireConnectedOrigin(walletState, origin);
        await this.requireUnlockedSigner();
        if (parseWatchedAsset(firstParamObject(request.params)).contract === "currency") {
          // The native coin is in every wallet, and no site may rename it.
          return { kind: "result", value: true };
        }
        return {
          kind: "approval",
          context: await this.captureApprovalContext(walletState)
        };
      }

      case "xian_signMessage": {
        const walletState = await this.walletWithAddress(state);
        this.requireConnectedOrigin(walletState, origin);
        await this.requireNewKeysForSite(walletState);
        await (await this.accountVault(walletState)).assertLegacyMessageSigning(walletState.publicKey);
        return {
          kind: "approval",
          context: await this.captureApprovalContext(walletState)
        };
      }

      case "xian_prepareTransaction": {
        const walletState = await this.walletWithAddress(state);
        this.requireConnectedOrigin(walletState, origin);
        await this.requireNewKeysForSite(walletState);
        const { intent } = firstParamObject(request.params);
        const call = intent as XianTransactionIntent;
        return {
          kind: "result",
          value: await this.prepareTransaction(walletState, call).catch(error => callFailure(call, error))
        };
      }

      case "xian_signTransaction":
      case "xian_sendTransaction":
      case "xian_sendCall": {
        const walletState = await this.walletWithAddress(state);
        this.requireConnectedOrigin(walletState, origin);
        await this.requireNewKeysForSite(walletState);
        assertExpectedSender(sendCallTarget(request)?.intent.expectedSender, walletState.publicKey);
        const context = await this.captureApprovalContext(walletState);
        return (
          await this.maybeExecuteTrustedDappRequest(walletState, origin, request, context)
        ) ?? { kind: "approval", context };
      }

      default:
        throw new ProviderUnsupportedMethodError(request.method);
    }
  }

  async getPopupState(): Promise<PopupState> {
    const unlocked = await this.restoreUnlockedSession();
    const loadedState = await this.loadWalletState();
    const contact = loadedState && unlocked ? await this.meetNetwork().catch(() => null) : null;
    if (contact) await this.emitAccountChange(loadedState, contact.state);
    const known = contact?.state ?? loadedState;
    const state = known ? await this.hydrateWatchedAssetIcons(known) : null;
    const approvals = await this.store.listApprovalStates();
    const pendingApprovals = approvals
      .map((approval) => approval.view)
      .sort((left, right) => right.createdAt - left.createdAt);
    const activePreset = state ? this.activeNetworkPreset(state) : undefined;
    const resolvedChainId = contact ? contact.chainId : await this.safeGetChainId(state);
    const watchedAssets = state?.watchedAssets ?? [];

    return {
      hasWallet: state != null,
      unlocked,
      sessionExpiresAt: unlocked
        ? this.unlockedSessionExpiresAt ?? undefined
        : undefined,
      publicKey: state?.publicKey || undefined,
      missingAddress: (state && missingAddressText(state)) ?? undefined,
      addressUnchecked: state !== null && Boolean(state.publicKey) && uncheckedAddressText(state) !== null,
      nodeWarning: state && this.nodeContradicts(state) ? ACCOUNT_TEXT.contradiction : undefined,
      hasPrivateKey: state !== null && privateKeyAccount(state) !== null,
      rpcUrl: state?.rpcUrl ?? DEFAULT_RPC_URL,
      dashboardUrl: state ? state.dashboardUrl : DEFAULT_DASHBOARD_URL,
      chainId: activePreset
        ? this.displayChainId(activePreset, resolvedChainId)
        : undefined,
      resolvedChainId,
      configuredChainId: activePreset?.chainId,
      knownChainId: state ? activeChain(state) : undefined,
      networkStatus: activePreset
        ? this.networkStatus(activePreset, resolvedChainId)
        : "unreachable",
      activeNetworkId: activePreset?.id,
      activeNetworkName: activePreset?.name,
      networkPresets: state?.networkPresets ?? DEFAULT_NETWORK_PRESETS,
      watchedAssets,
      assetNetworkStates: state?.assetNetworkStates ?? {},
      detectedAssets: [],
      assetBalances: {},
      connectedOrigins: state?.connectedOrigins ?? [],
      trustedDappPolicies: state?.trustedDappPolicies ?? [],
      connectedDappMetadata: state?.connectedDappMetadata ?? {},
      pendingApprovalCount: pendingApprovals.length,
      pendingApprovals,
      hasRecoveryPhrase: Boolean(state?.encryptedMnemonic),
      seedSource: state?.seedSource,
      mnemonicWordCount: state?.mnemonicWordCount,
      accounts: state ? shownAccounts(state) : [],
      activeAccountIndex: state?.activeAccountIndex ?? 0,
      version: this.options.version
    };
  }

  async getAssetBalances(): Promise<Record<string, string | null>> {
    return (await this.getAssetBalanceSnapshot()).balances;
  }

  async getAssetBalanceSnapshot(): Promise<WalletAssetBalanceSnapshot> {
    const state = await this.loadWalletState();
    if (!state) {
      return {
        balances: {},
        assetNetworkStates: {}
      };
    }
    return this.fetchAssetBalanceSnapshot(state, state.watchedAssets);
  }

  async getTokenMetadata(contract: string): Promise<{
    contract: string;
    name: string | null;
    symbol: string | null;
    logoUrl: string | null;
    logoSvg: string | null;
  }> {
    const state = this.requireStoredWallet(await this.loadWalletState());
    return this.resolveTokenMetadataForState(state, contract);
  }

  async getDetectedAssets(): Promise<WalletDetectedAsset[]> {
    const state = await this.loadWalletState();
    if (!state) {
      return [];
    }
    try {
      return await this.fetchDetectedAssets(state);
    } catch {
      return [];
    }
  }

  async trackAsset(
    asset: XianWatchAssetRequest["options"]
  ): Promise<PopupState> {
    const normalized = normalizeTrackedAsset(asset);
    if (!normalized.contract) {
      throw new TypeError("asset contract is required");
    }

    const state = this.requireStoredWallet(await this.loadWalletState());
    let networkState: WalletAssetNetworkState = {
      status: "available",
      lastCheckedAt: new Date().toISOString()
    };

    // Auto-fetch metadata if any display metadata is missing.
    if (!normalized.name || !normalized.symbol || !normalized.icon) {
      try {
        const meta = await this.resolveTokenMetadataForState(
          state,
          normalized.contract
        );
        if (meta.name && !normalized.name) normalized.name = meta.name;
        if (meta.symbol && !normalized.symbol) normalized.symbol = meta.symbol;
        normalized.icon ||= meta.logoSvg ?? meta.logoUrl ?? undefined;
      } catch (error) {
        networkState = {
          status: isMissingContractError(error) ? "not_found" : "unknown",
          lastCheckedAt: new Date().toISOString(),
          error: messageFromUnknown(error)
        };
      }
    }

    await this.updateWalletState((current) => updateAssetNetworkStateInWallet(
      {
        ...current,
        watchedAssets: [
          ...current.watchedAssets.filter((entry) => entry.contract !== normalized.contract),
          normalized
        ]
      },
      state.activeNetworkId,
      normalized.contract,
      networkState
    ).state);
    return this.getPopupState();
  }

  async updateAssetSettings(
    assets: Array<{ contract: string; hidden?: boolean; order?: number }>
  ): Promise<PopupState> {
    await this.updateWalletState((current) => {
      let state = current;
      for (const update of assets) {
        const asset = state.watchedAssets.find(
          (a) => a.contract === update.contract
        );
        if (asset) {
          if (update.order !== undefined) {
            asset.order = update.order;
          }
          state = updateAssetNetworkStateInWallet(
            state,
            state.activeNetworkId,
            update.contract,
            update.hidden === undefined ? {} : { hidden: update.hidden }
          ).state;
        }
      }
      return { ...state };
    });
    return this.getPopupState();
  }

  async updateWatchedAssetDecimals(
    contract: string,
    decimals: number
  ): Promise<PopupState> {
    await this.updateWalletState((state) => {
      if (!state.watchedAssets.some((asset) => asset.contract === contract)) {
        throw new Error(`asset ${contract} is not watched`);
      }
      return {
        ...state,
        watchedAssets: state.watchedAssets.map((asset) =>
          asset.contract === contract ? { ...asset, decimals } : asset)
      };
    });
    return this.getPopupState();
  }

  async estimateTransactionChi(request: {
    contract: string;
    function: string;
    kwargs: Record<string, unknown>;
  }): Promise<WalletFeeEstimate> {
    if (isPrivatePaymentCall(request)) {
      throw Error("Use the private XIAN wallet to review fees for this transaction.");
    }
    const state = this.requireStoredWallet(await this.loadWalletState());
    if (await this.restoreUnlockedSession()) await this.requireNewKeys(state);
    const client = this.currentClient(state);
    const { estimated, simulation } = await client.estimateChi({
      sender: state.publicKey,
      contract: request.contract,
      function: request.function,
      kwargs: request.kwargs
    });
    assertSimulationSucceeds(simulation);
    return walletFeeEstimate(estimated, await readFeePolicy(client, simulation), request);
  }

  async getFeePolicy(): Promise<WalletFeePolicy | null> {
    const state = await this.loadWalletState();
    return state ? readFeePolicy(this.currentClient(state)) : null;
  }

  /** Who a name or an account is on the network in use; null for a name nobody has. */
  async lookupAccount(text: string): Promise<NamedAccount | null> {
    const state = this.requireStoredWallet(await this.loadWalletState());
    return lookupAccount(this.currentClient(state) as NameLookupClient, text);
  }

  /** The network's terms for names, or null where none are sold. */
  async getNameOffer(): Promise<NameOffer | null> {
    const { client, account } = await this.accountReader();
    return nameOffer(client, account);
  }

  /** The names of the active account; `remembered` ones help where the node keeps no index. */
  async getNames(remembered: string[]): Promise<WalletNames> {
    const { client, account } = await this.accountReader();
    const { names, complete } = await ownedNames(client, account, remembered);
    return { names: names.map((name) => ({ ...name, expires: name.expires instanceof Date ? name.expires.getTime() : name.expires })), complete };
  }

  async getNameStanding(name: string): Promise<NameStanding> {
    const { client, account } = await this.accountReader();
    return nameStanding(client, name, account);
  }

  /** NFTs of the active account that can be the picture of a name. */
  async getNamePictures(): Promise<NftPicture[]> {
    const { client, account } = await this.accountReader();
    return ownedPictures(client, account);
  }

  async getNamePicture(text: string): Promise<NftPicture | null> {
    const { client, account } = await this.accountReader();
    return ownedPicture(client, account, text);
  }

  /** The staking of the active account, or null on a network without it. */
  async getStaking(): Promise<StakingOverview | null> {
    const { client, account } = await this.accountReader();
    return stakingOverview(client, account);
  }

  /** The staking rewards received so far, or null if the node can't tell. */
  async getStakingRewards(): Promise<string | null> {
    const { client, account } = await this.accountReader();
    return rewardsReceived(client, account);
  }

  /** What was taken out and can be moved to the wallet now, or null for nothing. */
  async getStakeToFetch(): Promise<string | null> {
    const { client, account } = await this.accountReader();
    return stakeToFetch(client, account);
  }

  /** What one XIAN costs in the currency, by the DEX of the network. */
  async getXianPrice(currency: FiatCurrency): Promise<number> {
    const state = this.requireStoredWallet(await this.loadWalletState());
    const { dollarToken, builtin } = this.activeNetworkPreset(state);
    if (!dollarToken) {
      throw new FiatProblem(builtin
        ? `This network has no dollar token. To see ${currency}, add a network with one in Settings → Networks.`
        : `To see ${currency}, set a dollar token for this network in Settings → Networks.`);
    }
    const client = this.currentClient(state);
    const node = { getState: (contract: string, variable: string, keys?: string[]) => client.getState!(contract, variable, keys) };
    try {
      const [dollars, rate] = await Promise.all([loadXianDollars(node, dollarToken), loadDollarRate(currency)]);
      return dollars * rate;
    } catch (error) {
      throw error instanceof FiatProblem ? error : new FiatProblem("The price of XIAN could not be loaded.");
    }
  }

  /** The active account and a client that reads names, stakes and past events. */
  private async accountReader(): Promise<{ client: NameOwnerClient; account: string }> {
    const state = this.requireStoredWallet(await this.loadWalletState());
    return { client: this.currentClient(state) as unknown as NameOwnerClient, account: this.requireAddress(state) };
  }

  async sendDirectTransaction(intent: {
    contract: string;
    function: string;
    kwargs: Record<string, unknown>;
    chi?: number;
    reviewedContext: ApprovalContext;
  }): Promise<unknown> {
    const state = this.requireStoredWallet(await this.loadWalletState());
    await this.requireUnlockedSigner();
    await this.assertSigningContext(intent.reviewedContext, state);
    await this.requireNewKeys(state);
    const { contract, function: fn, kwargs, chi } = intent;
    return this.sendCallWithActivity(state, { contract, function: fn, kwargs, chi }, {
      mode: "checktx", waitForTx: true
    });
  }

  async getDexSnapshot(): Promise<WalletDexSnapshot> {
    const state = this.requireStoredWallet(await this.loadWalletState());
    const client = this.currentClient(state);

    if (typeof client.getState !== "function") {
      return {
        available: false,
        contract: DEX_ROUTER_CONTRACT,
        pairsContract: DEX_PAIRS_CONTRACT,
        reason: "Current network client does not support DEX state reads.",
        tradeFeeBps: DEFAULT_DEX_FEE_BPS,
        maxHops: DEX_MAX_HOPS,
        pairs: [],
        tokens: []
      };
    }

    const methods = await this.getContractMethods(DEX_ROUTER_CONTRACT);
    const methodNames = new Set(methods.map((method) => method.name));
    const hasSwapExport = [...DEX_REQUIRED_SWAP_EXPORTS].some((name) =>
      methodNames.has(name)
    );
    if (!hasSwapExport) {
      return {
        available: false,
        contract: DEX_ROUTER_CONTRACT,
        pairsContract: DEX_PAIRS_CONTRACT,
        reason: `${DEX_ROUTER_CONTRACT} is not deployed on this network.`,
        tradeFeeBps: DEFAULT_DEX_FEE_BPS,
        maxHops: DEX_MAX_HOPS,
        pairs: [],
        tokens: []
      };
    }

    const pairs = await this.readDexPairs(client);
    const tokenContracts = new Set<string>();
    for (const asset of state.watchedAssets) {
      tokenContracts.add(asset.contract);
    }
    for (const pair of pairs) {
      tokenContracts.add(pair.token0);
      tokenContracts.add(pair.token1);
    }

    const [tradeFeeBps, tokens] = await Promise.all([
      this.readDexTradeFeeBps(client, state.publicKey),
      Promise.all(
        [...tokenContracts].map((contract) =>
          this.readDexTokenInfo(state, client, contract)
        )
      )
    ]);

    return {
      available: true,
      contract: DEX_ROUTER_CONTRACT,
      pairsContract: DEX_PAIRS_CONTRACT,
      tradeFeeBps,
      maxHops: DEX_MAX_HOPS,
      pairs,
      tokens
    };
  }

  private async readDexPairs(
    client: WalletNetworkClient
  ): Promise<WalletDexPairInfo[]> {
    if (typeof client.getState !== "function") {
      return [];
    }
    const countRaw = await client
      .getState(DEX_PAIRS_CONTRACT, "pairs_num")
      .catch(() => 0);
    const count = Math.max(0, Math.floor(numberFromUnknown(countRaw)));
    if (count <= 0) {
      return [];
    }

    const pairs = await Promise.all(
      Array.from({ length: count }, (_, index) =>
        this.readDexPair(client, index + 1).catch(() => null)
      )
    );
    return pairs.filter((pair): pair is WalletDexPairInfo => pair != null);
  }

  private async readDexPair(
    client: WalletNetworkClient,
    id: number
  ): Promise<WalletDexPairInfo | null> {
    if (typeof client.getState !== "function") {
      return null;
    }
    const key = String(id);
    const [
      token0,
      token1,
      reserve0,
      reserve1,
      totalSupply,
      blockTimestampLast,
      creationTime
    ] = await Promise.all([
      client.getState(DEX_PAIRS_CONTRACT, "pairs", [key, "token0"]),
      client.getState(DEX_PAIRS_CONTRACT, "pairs", [key, "token1"]),
      client.getState(DEX_PAIRS_CONTRACT, "pairs", [key, "reserve0"]),
      client.getState(DEX_PAIRS_CONTRACT, "pairs", [key, "reserve1"]),
      client.getState(DEX_PAIRS_CONTRACT, "pairs", [key, "totalSupply"]),
      client.getState(DEX_PAIRS_CONTRACT, "pairs", [key, "blockTimestampLast"]),
      client.getState(DEX_PAIRS_CONTRACT, "pairs", [key, "creationTime"])
    ]);

    if (typeof token0 !== "string" || typeof token1 !== "string") {
      return null;
    }

    return {
      id,
      token0,
      token1,
      reserve0: fixedValueText(reserve0) ?? String(reserve0 ?? 0),
      reserve1: fixedValueText(reserve1) ?? String(reserve1 ?? 0),
      totalSupply: fixedValueText(totalSupply) ?? String(totalSupply ?? 0),
      blockTimestampLast:
        blockTimestampLast == null ? null : String(blockTimestampLast),
      creationTime: creationTime == null ? null : String(creationTime)
    };
  }

  private async readDexTradeFeeBps(
    client: WalletNetworkClient,
    account: string
  ): Promise<number> {
    if (typeof client.call !== "function") {
      return DEFAULT_DEX_FEE_BPS;
    }
    try {
      const result = await client.call({
        sender: account,
        contract: DEX_ROUTER_CONTRACT,
        function: "getTradeFeeBps",
        kwargs: { account }
      });
      const bps = numberFromUnknown(result, DEFAULT_DEX_FEE_BPS);
      return bps === ZERO_DEX_FEE_BPS ? ZERO_DEX_FEE_BPS : DEFAULT_DEX_FEE_BPS;
    } catch {
      return DEFAULT_DEX_FEE_BPS;
    }
  }

  private async readDexTokenInfo(
    state: StoredWalletState,
    client: WalletNetworkClient,
    contract: string
  ): Promise<WalletDexTokenInfo> {
    const [metadata, precisionRaw, balanceRaw, allowanceRaw, feeOnTransferRaw] =
      await Promise.all([
        this.resolveTokenMetadataForState(state, contract).catch(() => ({
          contract,
          name: null,
          symbol: null,
          logoUrl: null,
          logoSvg: null
        })),
        client.getState
          ? client.getState(contract, "metadata", ["precision"]).catch(() => null)
          : Promise.resolve(null),
        client.getBalance(state.publicKey, { contract }).catch(() => null),
        client.getState
          ? client
              .getState(contract, "approvals", [
                state.publicKey,
                DEX_ROUTER_CONTRACT
              ])
              .catch(() => 0)
          : Promise.resolve(0),
        client.getState
          ? client
              .getState(DEX_ROUTER_CONTRACT, "fee_on_transfer_tokens", [
                contract
              ])
              .catch(() => false)
          : Promise.resolve(false)
      ]);

    const watched = state.watchedAssets.find(
      (asset) => asset.contract === contract
    );
    const precision = Number.isInteger(numberFromUnknown(precisionRaw, NaN))
      ? numberFromUnknown(precisionRaw)
      : typeof watched?.decimals === "number"
        ? watched.decimals
        : null;

    return {
      contract,
      name: metadata.name,
      symbol: metadata.symbol,
      logoUrl: metadata.logoUrl,
      logoSvg: metadata.logoSvg,
      precision,
      balance: fixedValueText(balanceRaw) ?? (balanceRaw == null ? null : String(balanceRaw)),
      allowance: fixedValueText(allowanceRaw) ?? String(allowanceRaw ?? 0),
      feeOnTransfer: feeOnTransferRaw === true
    };
  }

  async getContractMethods(
    contract: string
  ): Promise<{ name: string; arguments: { name: string; type: string }[] }[]> {
    const state = this.requireStoredWallet(await this.loadWalletState());
    const client = this.currentClient(state);
    const methods = await client.getContractMethods(contract);
    let exportedNames: Set<string> | null = null;

    if (client.getContractIr) {
      const contractIr = await client.getContractIr(contract).catch(() => null);
      exportedNames = readExportedFunctionNamesFromIr(contractIr);
    }
    if (!exportedNames && client.getContractSource) {
      const contractSource = await client
        .getContractSource(contract)
        .catch(() => null);
      exportedNames = readExportedFunctionNamesFromSource(contractSource);
    }

    return exportedNames
      ? methods.filter((method) => exportedNames.has(method.name))
      : methods;
  }

  private async fetchAssetBalanceSnapshot(
    state: StoredWalletState | null,
    assets: { contract: string }[]
  ): Promise<WalletAssetBalanceSnapshot> {
    const balances: Record<string, string | null> = {};
    if (!state?.publicKey || assets.length === 0) {
      return {
        balances,
        assetNetworkStates: state?.assetNetworkStates ?? {}
      };
    }

    const client = this.currentClient(state);
    let nextState = state;
    let changed = false;
    const checkedAt = new Date().toISOString();
    const results = await Promise.allSettled(
      assets.map(async (asset) => {
        const raw = await client.getBalance(state.publicKey, {
          contract: asset.contract
        });
        return { contract: asset.contract, raw };
      })
    );
    for (const [index, result] of results.entries()) {
      if (result.status === "fulfilled") {
        const { contract, raw } = result.value;
        balances[contract] = fixedValueText(raw) ?? String(raw);
        const updated = updateAssetNetworkStateInWallet(
          nextState,
          state.activeNetworkId,
          contract,
          { status: "available", lastCheckedAt: checkedAt }
        );
        nextState = updated.state;
        changed = changed || updated.changed;
      } else {
        const reason = result.reason;
        const contract = assets[index]?.contract;
        if (!contract) {
          continue;
        }
        balances[contract] = null;
        const updated = updateAssetNetworkStateInWallet(
          nextState,
          state.activeNetworkId,
          contract,
          {
            status: isMissingContractError(reason) ? "not_found" : "unknown",
            lastCheckedAt: checkedAt,
            error: messageFromUnknown(reason)
          }
        );
        nextState = updated.state;
        changed = changed || updated.changed;
      }
    }

    let assetNetworkStates = nextState.assetNetworkStates ?? {};
    if (changed) {
      const networkId = state.activeNetworkId;
      const fetchedNetworkState = nextState.assetNetworkStates?.[networkId] ?? {};
      const merged = await this.updateWalletState((latest) => latest.publicKey !== state.publicKey
        ? latest
        : {
            ...latest,
            assetNetworkStates: {
              ...latest.assetNetworkStates,
              [networkId]: {
                ...latest.assetNetworkStates?.[networkId],
                ...fetchedNetworkState
              }
            }
          });
      if (merged.publicKey === state.publicKey) {
        assetNetworkStates = merged.assetNetworkStates ?? {};
      }
    }

    return {
      balances,
      assetNetworkStates
    };
  }

  async createOrImportWallet(input: WalletSetupInput): Promise<WalletCreateResult> {
    assertNewPassword(input.password);
    const secret = await createWalletSecret({
      privateKey: input.privateKey,
      mnemonic: input.mnemonic,
      createWithMnemonic: input.createWithMnemonic
    });
    const { walletEncryptionSalt, walletEncryptionIterations, sessionKey } = await createWalletSessionKey(
      input.password
    );
    const encryptedMnemonic = secret.mnemonic
      ? await encryptMnemonicWithSessionKey(secret.mnemonic, sessionKey)
      : undefined;

    const setupRpcUrl = trimOptionalString(input.rpcUrl) ?? DEFAULT_RPC_URL;
    const setupDashboardUrl =
      trimOptionalString(input.dashboardUrl) ?? DEFAULT_DASHBOARD_URL;
    const setupAllowInsecureHttp = input.allowInsecureHttp === true;
    assertRpcTransportAllowed(setupRpcUrl, setupAllowInsecureHttp);
    const localPreset = createLocalNetworkPreset();
    const chainId = trimOptionalString(input.expectedChainId);
    const useLocalPreset =
      !chainId &&
      setupRpcUrl === localPreset.rpcUrl &&
      (setupDashboardUrl ?? "") === (localPreset.dashboardUrl ?? "");
    if (!useLocalPreset && !chainId) throw new TypeError("Enter the expected chain ID.");
    const customPresetId = useLocalPreset ? undefined : this.createId();
    const activePreset = useLocalPreset
      ? localPreset
      : normalizePresetInputValue(
          {
            id: customPresetId,
            name: trimOptionalString(input.networkName) ?? "Custom network",
            chainId,
            rpcUrl: setupRpcUrl,
            dashboardUrl: setupDashboardUrl,
            allowInsecureHttp: setupAllowInsecureHttp,
            builtin: false
          },
          {
            id: customPresetId ?? "custom-network",
            name: trimOptionalString(input.networkName) ?? "Custom network",
            rpcUrl: setupRpcUrl,
            dashboardUrl: setupDashboardUrl,
            allowInsecureHttp: setupAllowInsecureHttp,
            builtin: false
          }
        );
    const networkPresets = useLocalPreset
      ? [localPreset]
      : [localPreset, activePreset];

    const encrypt = (key: string) => encryptPrivateKeyWithSessionKey(key, sessionKey);
    const initialAccount: WalletAccount = secret.mnemonic
      ? await nextAccount([], await mnemonicSeed(secret.mnemonic), encrypt)
      : {
          ...freePlace([], 0), newAccount: null,
          publicKey: new Ed25519Signer(secret.privateKey).address, encryptedPrivateKey: await encrypt(secret.privateKey)
        };

    const popupState = await this.replaceWallet({
      publicKey: "",
      encryptedPrivateKey: "",
      phraseIsNew: Boolean(secret.generatedMnemonic),
      encryptedMnemonic,
      walletEncryptionSalt,
      walletEncryptionIterations,
      seedSource: secret.seedSource,
      mnemonicWordCount: secret.mnemonicWordCount,
      accounts: [initialAccount],
      activeAccountIndex: 0,
      rpcUrl: activePreset.rpcUrl,
      dashboardUrl: activePreset.dashboardUrl,
      activeNetworkId: activePreset.id,
      networkPresets,
      watchedAssets: [
        {
          contract: "currency",
          name: "Xian",
          symbol: "XIAN"
        }
      ],
      assetNetworkStates: {
        [activePreset.id]: {
          currency: {
            status: "available"
          }
        }
      },
      trustedDappPolicies: [],
      connectedDappMetadata: {},
      connectedOrigins: [],
      createdAt: new Date().toISOString()
    }, { mnemonic: secret.mnemonic, sessionKey });

    return {
      popupState,
      generatedMnemonic: secret.generatedMnemonic,
      importedSeedSource: secret.seedSource
    };
  }

  async unlockWallet(password: string): Promise<PopupState> {
    const generation = this.sessionGeneration;
    const state = this.requireStoredWallet(await this.loadWalletState());
    const sessionKey = await this.sessionKeyForState(state, password);
    // The account in use may have no address here, so the password is checked with a key that is always there.
    await decryptPrivateKeyWithSessionKey(this.requireAccounts(state)[0]!.encryptedPrivateKey, sessionKey);
    const { privateKey, signer } = await this.openAccount(state, sessionKey);

    // Decrypt mnemonic into session for account switching
    let mnemonic: string | null = null;
    if (state.encryptedMnemonic) {
      try {
        mnemonic = await decryptMnemonicWithSessionKey(
          state.encryptedMnemonic,
          sessionKey
        );
      } catch {
        mnemonic = null;
      }
    }

    if (generation !== this.sessionGeneration) throw new Error("wallet locked during unlock");
    this.unlockedPrivateKey = privateKey;
    this.unlockedSigner = signer;
    this.unlockedSessionKey = sessionKey;
    this.unlockedMnemonic = mnemonic;
    await this.persistUnlockedSession();
    const { state: next } = await this.meetNetwork().catch(() => ({ state }));
    void this.notifyUnlockedOrigins(next);

    return this.getPopupState();
  }

  async revealMnemonic(password: string): Promise<string> {
    const state = this.requireStoredWallet(await this.loadWalletState());
    return this.decryptMnemonicForState(state, password);
  }

  async revealPrivateKey(password: string): Promise<string> {
    const state = this.requireStoredWallet(await this.loadWalletState());
    const account = privateKeyAccount(state);
    if (!account) throw new Error("This account has no private key. Your recovery phrase or a backup file brings it back.");
    return decryptPrivateKeyWithSessionKey(account.encryptedPrivateKey, await this.sessionKeyForState(state, password));
  }

  async exportWallet(password: string): Promise<WalletBackup> {
    assertNewPassword(password);
    const state = this.requireStoredWallet(await this.loadWalletState());
    const accounts = this.requireAccounts(state);
    await this.restoreUnlockedSession();
    const sessionKey = this.unlockedSessionKey;
    if (!sessionKey) {
      throw new ProviderUnauthorizedError("wallet is locked");
    }

    const backup: WalletBackupPayload = {
      privateProfiles: state.privateProfiles,
      version: 1,
      type: state.seedSource,
      accounts: await Promise.all(accounts.map(async a => ({ index: a.index, name: a.name, publicKey: a.publicKey, privateKey: await decryptPrivateKeyWithSessionKey(a.encryptedPrivateKey, sessionKey), newAccountNumber: a.newAccount?.number }))),
      knownChains: state.knownChains,
      accountVault: await this.storedVault(state, sessionKey) ?? undefined,
      activeAccountIndex: state.activeAccountIndex ?? accounts[0]?.index ?? 0,
      activeNetworkId: state.activeNetworkId,
      networkPresets: state.networkPresets,
      watchedAssets: state.watchedAssets,
      assetNetworkStates: state.assetNetworkStates
    };

    if (state.encryptedMnemonic) {
      backup.mnemonic = await decryptMnemonicWithSessionKey(
        state.encryptedMnemonic,
        sessionKey
      );
    } else {
      backup.privateKey = await decryptPrivateKeyWithSessionKey(accounts[0]!.encryptedPrivateKey, sessionKey);
    }


    return encryptWalletBackupPayload(backup, password);
  }

  async importWalletBackup(backup: WalletBackup, password: string): Promise<PopupState> {
    const decryptedBackup = await decryptWalletBackup(backup, password);
    // Derive or use the provided private key
    let primaryKey: string;
    let mnemonic: string | undefined;

    if (decryptedBackup.type === "mnemonic" && decryptedBackup.mnemonic) {
      mnemonic = decryptedBackup.mnemonic;
      primaryKey = await derivePrivateKeyFromMnemonic(mnemonic, 0);
    } else if (decryptedBackup.privateKey) {
      primaryKey = decryptedBackup.privateKey;
    } else {
      throw new Error("backup must contain a mnemonic or private key");
    }

    const { walletEncryptionSalt, walletEncryptionIterations, sessionKey } = await createWalletSessionKey(password);
    const nowIso = new Date().toISOString();
    const encryptedMnemonic = mnemonic
      ? await encryptMnemonicWithSessionKey(mnemonic, sessionKey)
      : undefined;

    // Build accounts list
    const accountEntries = decryptedBackup.accounts;
    if (!accountEntries || accountEntries.length === 0) {
      throw new Error("backup must contain at least one account");
    }
    const accounts: WalletAccount[] = [];
    const encryptedAccountVault = decryptedBackup.accountVault ? await encryptSecretTextWithSessionKey(canonicalAccountJson(parseAccountVault(decryptedBackup.accountVault)), sessionKey) : undefined;
    const phraseSeed = mnemonic ? await mnemonicSeed(mnemonic) : null;
    const encrypt = (key: string) => encryptPrivateKeyWithSessionKey(key, sessionKey);
    for (const entry of accountEntries) {
      const key = entry.privateKey ?? (mnemonic
        ? await derivePrivateKeyFromMnemonic(mnemonic, entry.index)
        : primaryKey);
      const acctSigner = new Ed25519Signer(key);
      await this.identitySigner({ publicKey: entry.publicKey ?? acctSigner.address, encryptedAccountVault } as StoredWalletState, key, sessionKey);
      accounts.push({
        index: entry.index,
        publicKey: entry.publicKey ?? acctSigner.address,
        encryptedPrivateKey: await encrypt(key),
        name: entry.name,
        // Files of earlier versions don't say it: then the wallet finds out by itself.
        ...(phraseSeed && entry.newAccountNumber !== undefined ? { newAccount: await newAccountOf(phraseSeed, entry.newAccountNumber, encrypt) } : {})
      });
    }

    const activeAccount =
      accounts.find((account) => account.index === decryptedBackup.activeAccountIndex) ??
      accounts[0];
    if (!activeAccount) {
      throw new Error("backup must contain at least one account");
    }

    // Merge network presets
    // Older backups omitted built-ins. Only restore their chain ID if it was saved.
    const presets: WalletNetworkPreset[] = DEFAULT_NETWORK_PRESETS.map(preset => ({
      ...preset,
      chainId: trimOptionalString(decryptedBackup.networkPresets?.find(p => p.id === preset.id)?.chainId)
    }));
    for (const p of decryptedBackup.networkPresets ?? []) {
      if (!presets.some((existing) => existing.id === p.id)) {
        assertRpcTransportAllowed(p.rpcUrl, p.allowInsecureHttp);
        presets.push(
          normalizePresetInputValue(p, {
            id: p.id,
            name: p.name,
            rpcUrl: p.rpcUrl,
            dashboardUrl: p.dashboardUrl,
            allowInsecureHttp: p.allowInsecureHttp,
            builtin: p.builtin
          })
        );
      }
    }

    const activePreset =
      presets.find((preset) => preset.id === decryptedBackup.activeNetworkId) ??
      presets[0];
    if (!activePreset) {
      throw new Error("backup must contain at least one network preset");
    }
    const watchedAssets = decryptedBackup.watchedAssets?.length
      ? decryptedBackup.watchedAssets
      : [{ contract: "currency", name: "Xian", symbol: "XIAN" }];

    return this.replaceWallet({
      publicKey: "",
      encryptedPrivateKey: "",
      knownChains: parseKnownChains(decryptedBackup.knownChains),
      encryptedAccountVault,
      encryptedMnemonic,
      walletEncryptionSalt,
      walletEncryptionIterations,
      seedSource: decryptedBackup.type,
      mnemonicWordCount: mnemonic ? mnemonic.split(" ").length : undefined,
      accounts,
      activeAccountIndex: activeAccount.index,
      rpcUrl: activePreset.rpcUrl,
      dashboardUrl: activePreset.dashboardUrl,
      activeNetworkId: activePreset.id,
      networkPresets: presets,
      watchedAssets,
      assetNetworkStates: decryptedBackup.assetNetworkStates,
      privateProfiles: parsePrivateProfiles(decryptedBackup.privateProfiles),
      trustedDappPolicies: [],
      connectedDappMetadata: {},
      connectedOrigins: [],
      createdAt: nowIso
    }, { mnemonic, sessionKey });
  }

  /**
   * Adds the next account of the recovery phrase and uses it. A wallet that came from a private
   * key has no phrase yet: it gets one, which the holder has to save.
   */
  async addAccount(): Promise<{ popupState: PopupState; generatedMnemonic?: string }> {
    const sessionKey = await this.requireUnlockedSessionKey();
    const state = this.requireStoredWallet(await this.loadWalletState());
    const generatedMnemonic = state.encryptedMnemonic ? undefined : generateMnemonicPhrase();
    const encryptedMnemonic = state.encryptedMnemonic ?? await encryptMnemonicWithSessionKey(generatedMnemonic!, sessionKey);
    const mnemonic = generatedMnemonic ?? await decryptMnemonicWithSessionKey(encryptedMnemonic, sessionKey);
    const account = await nextAccount(this.requireAccounts(state), await mnemonicSeed(mnemonic), (key) => encryptPrivateKeyWithSessionKey(key, sessionKey));
    const next = await this.updateAccounts((current) => {
      const existing = this.requireAccounts(current);
      if (current.encryptedMnemonic !== state.encryptedMnemonic || existing.some((entry) => entry.index === account.index)) {
        throw new Error("another account was added at the same time; try again");
      }
      return withShownAddress({
        ...current,
        accounts: [...existing, account],
        ...(generatedMnemonic ? {
          encryptedMnemonic, phraseIsNew: true, seedSource: "mnemonic" as const, mnemonicWordCount: mnemonic.split(" ").length
        } : {})
      }, { index: account.index });
    });
    this.unlockedMnemonic = mnemonic;
    await this.emitAccountChange(state, next);
    return { popupState: await this.getPopupState(), generatedMnemonic };
  }

  /** Uses another account, or the other address of one that has two on this network. */
  async switchAccount(index: number, address?: string): Promise<PopupState> {
    const before = await this.loadWalletState();
    const next = await this.updateAccounts((current) => {
      if (!this.requireAccounts(current).some((account) => account.index === index)) {
        throw new Error("account not found");
      }
      return withShownAddress(current, { index, address });
    });
    await this.emitAccountChange(before, next);
    return this.getPopupState();
  }

  async renameAccount(index: number, name: string): Promise<PopupState> {
    await this.updateWalletState((state) => {
      const accounts = this.requireAccounts(state);
      if (!accounts.some((a) => a.index === index)) {
        throw new Error("account not found");
      }
      if (accounts.some((a) => a.index !== index && a.name.toLowerCase() === name.toLowerCase())) {
        throw new Error(`An account named "${name}" already exists`);
      }
      return {
        ...state,
        accounts: accounts.map((a) => a.index === index ? { ...a, name } : a)
      };
    });
    return this.getPopupState();
  }

  async removeAccount(index: number): Promise<PopupState> {
    if (index === 0) {
      throw new Error("cannot remove the primary account");
    }
    const before = await this.loadWalletState();
    const next = await this.updateAccounts((current) => {
      const accounts = this.requireAccounts(current).filter((account) => account.index !== index);
      if (accounts.length === 0) {
        throw new Error("cannot remove the last remaining account");
      }
      return { ...current, accounts };
    });
    await this.emitAccountChange(before, next);
    return this.getPopupState();
  }

  async lockWallet(): Promise<PopupState> {
    const state = await this.loadWalletState();
    await this.clearUnlockedSession();

    if (state) {
      await Promise.all(
        state.connectedOrigins.map((origin) => this.emitDisconnectLifecycle(origin))
      );
    }

    return this.getPopupState();
  }

  async removeWallet(): Promise<PopupState> {
    const state = await this.loadWalletState();
    await this.clearUnlockedSession();

    if (state) {
      await Promise.all(
        state.connectedOrigins.map((origin) =>
          this.emitDisconnectLifecycle(origin)
        )
      );
    }

    await this.invalidatePendingRequests(
      new ProviderUnauthorizedError("wallet was removed")
    );

    await this.store.clearState();
    return this.getPopupState();
  }

  async updateSettings(input: WalletSettingsInput): Promise<PopupState> {
    const state = this.requireStoredWallet(await this.loadWalletState());
    const activePreset = this.activeNetworkPreset(state);
    const previousChainId = this.displayChainId(
      activePreset,
      await this.safeGetChainId(state)
    );
    await this.changeNetwork(state, previousChainId, (current) => this.upsertNetworkPresetInState(current, {
      id: activePreset.builtin ? undefined : activePreset.id,
      name:
        trimOptionalString(input.networkName) ??
        (activePreset.builtin ? "Custom network" : activePreset.name),
      chainId: input.expectedChainId,
      rpcUrl: input.rpcUrl.trim() || DEFAULT_RPC_URL,
      dashboardUrl: input.dashboardUrl?.trim() || DEFAULT_DASHBOARD_URL,
      dollarToken: activePreset.dollarToken,
      allowInsecureHttp: input.allowInsecureHttp === true,
      makeActive: true
    }));
    return this.getPopupState();
  }

  async disconnectOrigin(origin: string): Promise<PopupState> {
    const state = await this.loadWalletState();
    if (!state || !state.connectedOrigins.includes(origin)) {
      return this.getPopupState();
    }
    await this.updateWalletState((current) => disconnectOriginInWallet(current, origin));
    await this.emitDisconnectLifecycle(origin);
    return this.getPopupState();
  }

  async disconnectAllOrigins(): Promise<PopupState> {
    const state = await this.loadWalletState();
    if (!state || state.connectedOrigins.length === 0) {
      return this.getPopupState();
    }

    await this.updateWalletState((current) => ({
      ...current,
      connectedOrigins: [],
      trustedDappPolicies: [],
      connectedDappMetadata: {}
    }));
    await Promise.all(
      state.connectedOrigins.map((origin) => this.emitDisconnectLifecycle(origin))
    );
    return this.getPopupState();
  }

  async removeTrustedDappPolicy(policyId: string): Promise<PopupState> {
    const state = await this.loadWalletState();
    if (!state) {
      return this.getPopupState();
    }
    await this.updateWalletState((current) => ({
      ...current,
      trustedDappPolicies: (current.trustedDappPolicies ?? []).filter(
        (policy) => policy.id !== policyId
      )
    }));
    return this.getPopupState();
  }

  async removeWatchedAsset(contract: string): Promise<PopupState> {
    const trimmed = contract.trim();
    if (trimmed.length === 0) {
      throw new TypeError("asset contract is required");
    }

    if (trimmed === "currency") {
      throw new Error("the native XIAN asset is pinned in the wallet");
    }

    await this.updateWalletState((state) => removeAssetNetworkStateFromWallet({
      ...state,
      watchedAssets: state.watchedAssets.filter(
        (asset) => asset.contract !== trimmed
      )
    }, trimmed));
    return this.getPopupState();
  }

  async saveNetworkPreset(input: WalletNetworkPresetInput): Promise<PopupState> {
    const state = this.requireStoredWallet(await this.loadWalletState());
    const previousChainId = this.displayChainId(
      this.activeNetworkPreset(state),
      await this.safeGetChainId(state)
    );
    await this.changeNetwork(state, previousChainId, (current) => this.upsertNetworkPresetInState(current, input));
    return this.getPopupState();
  }

  async switchNetwork(presetId: string): Promise<PopupState> {
    const state = this.requireStoredWallet(await this.loadWalletState());
    const normalizedPresetId = presetId.trim();
    if (!normalizedPresetId) {
      throw new TypeError("network preset id is required");
    }

    const previousChainId = this.displayChainId(
      this.activeNetworkPreset(state),
      await this.safeGetChainId(state)
    );
    await this.changeNetwork(state, previousChainId, (current) => this.applyActivePreset(current, normalizedPresetId));
    return this.getPopupState();
  }

  async removeNetworkPreset(presetId: string): Promise<PopupState> {
    const state = this.requireStoredWallet(await this.loadWalletState());
    const normalizedPresetId = presetId.trim();
    if (!normalizedPresetId) {
      throw new TypeError("network preset id is required");
    }

    const preset = state.networkPresets.find((entry) => entry.id === normalizedPresetId);
    if (!preset) {
      return this.getPopupState();
    }
    if (preset.builtin) {
      throw new Error("built-in network presets cannot be deleted");
    }

    const previousChainId = this.displayChainId(
      this.activeNetworkPreset(state),
      await this.safeGetChainId(state)
    );
    await this.changeNetwork(state, previousChainId, (current) => this.applyActivePreset(
      {
        ...current,
        networkPresets: current.networkPresets.filter((entry) => entry.id !== normalizedPresetId)
      },
      current.activeNetworkId === normalizedPresetId
        ? createLocalNetworkPreset().id
        : current.activeNetworkId
    ));
    return this.getPopupState();
  }

  /** The answer to a request whose id is already stored. */
  private async repeatedRequestResult(
    existing: StoredProviderRequest,
    origin: string
  ): Promise<ProviderRequestStartResult> {
    if (existing.origin !== origin) {
      throw new Error("request id is already in use by a different origin");
    }
    const current = await this.getProviderRequestStatus(existing.requestId);
    if (current.status === "not_found") {
      throw new Error("provider request is no longer active");
    }
    return current.status === "pending"
      ? { status: "pending", approvalId: current.approvalId ?? "" }
      : current;
  }

  async startProviderRequest(
    requestId: string,
    origin: string,
    request: XianProviderRequest,
    options?: { dappMetadata?: WalletConnectedDappMetadata }
  ): Promise<ProviderRequestStartResult> {
    // Only a request that waits for the user is stored. An answer given here
    // goes straight back to the page, which never asks for it again.
    try {
      assertRequestId(requestId);
      return await this.runAutomaticSendExclusive(`request\u0000${requestId}`, () =>
        this.startUniqueRequest(requestId, origin, request, options?.dappMetadata)
      );
    } catch (error) {
      return { status: "rejected", error: serializeError(error) };
    }
  }

  private async startUniqueRequest(
    requestId: string,
    origin: string,
    request: XianProviderRequest,
    metadata?: WalletConnectedDappMetadata
  ): Promise<ProviderRequestStartResult> {
    const existing = await this.store.loadRequestState(requestId);
    if (existing) {
      return await this.repeatedRequestResult(existing, origin);
    }
    const plain = plainProviderRequest(request);
    const dappMetadata =
      normalizeConnectedDappMetadataEntry(metadata) ?? undefined;
    const immediate = await this.executeImmediateRequest(
      await this.loadWalletState(),
      origin,
      plain,
      dappMetadata
    );
    if (immediate.kind === "result") {
      return { status: "fulfilled", result: immediate.value };
    }
    return this.runAutomaticSendExclusive(`approvals\u0000${origin}`, async () => {
      await this.assertApprovalCapacity(origin, plain.method);
      await this.discardUncollectedAnswers();
      return this.createApprovalRequest({
        requestId,
        origin,
        request: plain,
        dappMetadata,
        createdAt: this.now(),
        updatedAt: this.now(),
        status: "pending"
      }, immediate.context);
    });
  }

  /** Deletes answers whose page closed before collecting them. */
  private async discardUncollectedAnswers(): Promise<void> {
    const cutoff = this.now() - UNCOLLECTED_ANSWER_TTL_MS;
    for (const state of await this.store.listRequestStates()) {
      if (state.status !== "pending" && state.updatedAt <= cutoff) {
        await this.store.deleteRequestState(state.requestId);
      }
    }
  }

  async getProviderRequestStatus(
    requestId: string,
    options?: { consume?: boolean; origin?: string }
  ): Promise<ProviderRequestStatusResult> {
    const state = await this.store.loadRequestState(requestId);
    if (!state || (options?.origin && state.origin !== options.origin)) {
      return { status: "not_found" };
    }
    const result = await this.providerRequestResult(state);
    if (options?.consume && result.status !== "pending") {
      await this.store.deleteRequestState(requestId);
    }
    return result;
  }

  private async providerRequestResult(state: StoredProviderRequest): Promise<ProviderRequestStatusResult> {
    if (state.status === "pending" && state.execution && !isApprovalResolutionActive(this.store, state.approvalId)) {
      return state.execution.txHash
        ? await this.fulfillRequest(state, {
          status: "pending", txHash: state.execution.txHash,
          admission: "unknown", submitted: true, finalized: false
        })
        : await this.rejectRequest(state, {
          name: "SubmissionInterruptedError",
          message: "Wallet execution was interrupted before the transaction was prepared"
        });
    }

    if (state.status === "pending") {
      return {
        status: "pending",
        approvalId: state.approvalId
      };
    }

    if (state.status === "fulfilled") {
      return {
        status: "fulfilled",
        result: state.result
      };
    }

    return {
      status: "rejected",
      error: state.error ?? {
        name: "Error",
        message: "request failed"
      }
    };
  }

  async getApprovalView(approvalId: string): Promise<ApprovalView> {
    const approval = await this.store.loadApprovalState(approvalId);
    if (!approval) {
      throw new Error("approval request not found");
    }
    return approval.view;
  }

  async listApprovalStates(): Promise<PersistedApproval[]> {
    return this.store.listApprovalStates();
  }

  async attachApprovalWindow(
    approvalId: string,
    windowId: number
  ): Promise<void> {
    const approval = await this.store.loadApprovalState(approvalId);
    if (!approval) {
      return;
    }
    await this.store.saveApprovalState({
      ...approval,
      windowId
    });
  }

  async resolveApproval(
    approvalId: string,
    approved: boolean,
    options?: { trust?: boolean | XianDappPolicyArgumentScope }
  ): Promise<null> {
    const release = beginApprovalResolution(this.store, approvalId);
    if (!release) return null;
    try {
      await this.touchUnlockedSession();
      return await this.resolveClaimedApproval(approvalId, approved, options);
    }
    finally { release(); }
  }

  private async claimApproval(approvalId: string) {
    if (this.store.claimApprovalExecution) {
      return this.store.claimApprovalExecution(approvalId, this.now());
    }
    const approval = await this.store.loadApprovalState(approvalId);
    if (!approval) return null;
    const request = await this.store.loadRequestState(approval.requestId);
    if (!request) {
      await this.store.deleteApprovalState(approval.id);
      throw new Error("approval request is no longer active");
    }
    if (!isAwaitingApproval(request, approvalId, approval.record.origin)) return null;
    const executing = { ...request, execution: { startedAt: this.now() } };
    await this.store.saveRequestState(executing);
    await this.store.deleteApprovalState(approvalId);
    return { approval, request: executing };
  }

  private async resolveClaimedApproval(
    approvalId: string,
    approved: boolean,
    options?: { trust?: boolean | XianDappPolicyArgumentScope }
  ): Promise<null> {
    const claimed = await this.claimApproval(approvalId);
    if (!claimed) return null;
    const { approval, request: requestState } = claimed;

    if (!approved) {
      await this.rejectRequest(
        requestState,
        new ProviderUnauthorizedError("user rejected the request")
      );
      return null;
    }

    try {
      const result = await this.executeApprovedRequest(
        approval.record.origin,
        approval.record.request,
        requestState.dappMetadata,
        approval
      );
      await this.fulfillRequest(requestState, result);
    } catch (error) {
      await this.rejectRequest(requestState, error);
      return null;
    }

    // The optional rule applies to future calls. Never replace a fulfilled
    // request with a rejection if the wallet cannot remember that rule.
    const trustScope = normalizeApprovalTrustScope(options?.trust);
    if (trustScope) {
      await this.rememberApprovalPolicy(approval, trustScope).catch(() => undefined);
    }
    return null;
  }

  async dismissApproval(
    approvalId: string,
    reason: unknown = new ProviderUnauthorizedError("approval dismissed")
  ): Promise<boolean> {
    const release = beginApprovalResolution(this.store, approvalId);
    if (!release) return false;
    try {
      const claimed = await this.store.claimApprovalExecution?.(approvalId, this.now());
      if (this.store.claimApprovalExecution && !claimed) return false;
      const approval = claimed?.approval ?? await this.store.loadApprovalState(approvalId);
      if (!approval) return false;
      const requestState = claimed?.request ?? await this.store.loadRequestState(approval.requestId);
      if (!claimed && requestState?.execution) return false;
      await this.store.deleteApprovalState(approvalId);
      if (requestState) await this.rejectRequest(requestState, reason);
      return true;
    } finally {
      release();
    }
  }

  async handleProviderRequest(
    origin: string,
    request: XianProviderRequest
  ): Promise<unknown> {
    const requestId = this.createId();
    // Review callbacks may resolve or reject the request before start returns.
    return new Promise<unknown>((resolve, reject) => {
      this.requestWaiters.set(requestId, { resolve, reject });
      void this.startProviderRequest(requestId, origin, request).then(start => {
        if (start.status === "pending") return;
        this.requestWaiters.delete(requestId);
        if (start.status === "fulfilled") resolve(start.result);
        else reject(hydrateError(start.error));
      }).catch(error => {
        this.requestWaiters.delete(requestId);
        reject(error);
      });
    });
  }
}

export function errorFromSerializedWalletError(
  error: WalletSerializedError
): Error {
  return hydrateError(error);
}
