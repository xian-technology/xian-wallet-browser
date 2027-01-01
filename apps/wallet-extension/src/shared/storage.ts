import { parseKnownChains, parseLastChains } from "@xian-tech/client";
import {parsePrivateProfiles} from "@xian-tech/client/matrict-product";
import {
  DEFAULT_NETWORK_PRESETS,
  isAwaitingApproval,
  isValidWalletKdfIterations,
  DEFAULT_DASHBOARD_URL,
  DEFAULT_RPC_URL,
  LOCAL_NETWORK_PRESET_ID,
  LOCAL_NETWORK_PRESET_NAME,
  PENDING_SEND_MS,
  type PersistedApproval,
  type StoredProviderRequest,
  type StoredUnlockedSession,
  type StoredWalletState,
  type WalletAssetNetworkState,
  type WalletAssetNetworkStates,
  type WalletConnectedDappMetadata,
  type WalletNetworkPreset
} from "@xian-tech/wallet-core";
import type { XianDappPolicy } from "@xian-tech/provider";
import { accountStorageKey, isActivityRecord, normalizedActivityTxHash, publicActivity, type ActivityTx } from "./activity";

import {
  DEFAULT_AUTO_LOCK,
  DEFAULT_WALLET_SHELL_MODE,
  type WalletShellMode
} from "./preferences";

export const STORAGE_KEY = "xianWalletShellState";
export const SESSION_STORAGE_KEY = "xianWalletShellSession";
export const PREFERENCES_STORAGE_KEY = "xianWalletShellPreferences";
/**
 * The format of what is stored under STORAGE_KEY. Raise it with every change that this
 * version would misread: an earlier wallet then leaves the data alone and asks for an update.
 */
export const STORAGE_SCHEMA_VERSION = 3;

interface WalletStorageEnvelope {
  version: typeof STORAGE_SCHEMA_VERSION;
  wallet: StoredWalletState | null;
  providerRequests: Record<string, StoredProviderRequest>;
  approvals: Record<string, PersistedApproval>;
  sendNonces: Record<string, PendingSend>;
}

interface PendingSend {
  txHash: string;
  /** When it was signed, in milliseconds. */
  at: number;
}

function emptyEnvelope(): WalletStorageEnvelope {
  return {
    version: STORAGE_SCHEMA_VERSION,
    wallet: null,
    providerRequests: {},
    approvals: {},
    sendNonces: {}
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value != null;
}

function signingContextKey(envelope: unknown): string | undefined {
  if (!isRecord(envelope) || !isRecord(envelope.wallet)) return undefined;
  const wallet = envelope.wallet;
  const preset = Array.isArray(wallet.networkPresets)
    ? wallet.networkPresets.find((entry) => isRecord(entry) && entry.id === wallet.activeNetworkId)
    : undefined;
  return JSON.stringify([
    wallet.publicKey, wallet.activeNetworkId, wallet.rpcUrl,
    preset?.chainId, preset?.allowInsecureHttp
  ]);
}

function changedBetween(change: unknown, key: (envelope: unknown) => string | undefined): boolean {
  if (!isRecord(change)) return false;
  const previous = key(change.oldValue);
  return previous !== undefined && previous !== key(change.newValue);
}

/** Refresh existing pages only when their signing actor changes or is removed. */
export function walletStorageSigningContextChanged(change: unknown): boolean {
  return changedBetween(change, signingContextKey);
}

function connectionsKey(envelope: unknown): string | undefined {
  if (!isRecord(envelope) || !isRecord(envelope.wallet)) return undefined;
  const { connectedOrigins, connectedDappMetadata, trustedDappPolicies } = envelope.wallet;
  const rules = Array.isArray(trustedDappPolicies) ? trustedDappPolicies.map((rule) => isRecord(rule) && rule.id) : [];
  return JSON.stringify([connectedOrigins, connectedDappMetadata, rules]);
}

/** Whether a site was connected or disconnected, or got or lost a rule. */
export function walletStorageConnectionsChanged(change: unknown): boolean {
  return changedBetween(change, connectionsKey);
}

// A context change invalidates private reviews even if the user switches back.
function withPrivateContextRevision(previous: StoredWalletState | null, next: StoredWalletState): StoredWalletState {
  const num = previous?.privateContextRevision ?? 0;
  if (!previous) return { ...next, privateContextRevision: num };
  const oldPin = previous.privateProfiles?.find(p => p.network === previous.activeNetworkId)?.pin;
  const newPin = next.privateProfiles?.find(p => p.network === next.activeNetworkId)?.pin;
  const changed = signingContextKey({wallet: previous}) !== signingContextKey({wallet: next})
    || previous.walletEncryptionSalt !== next.walletEncryptionSalt
    || (!!oldPin && JSON.stringify(oldPin) !== JSON.stringify(newPin));
  return { ...next, privateContextRevision: changed ? num + 1 : num };
}

export function walletStoragePrivateContextChanged(change: unknown): boolean {
  if (!isRecord(change) || !isRecord(change.oldValue) || !isRecord(change.oldValue.wallet)) return false;
  if (!isRecord(change.newValue) || !isRecord(change.newValue.wallet)) return true;
  return (change.oldValue.wallet.privateContextRevision ?? 0) !== (change.newValue.wallet.privateContextRevision ?? 0);
}

function textList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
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

      const normalized: WalletAssetNetworkState = {};
      if (
        rawAssetState.status === "available" ||
        rawAssetState.status === "not_found" ||
        rawAssetState.status === "unknown"
      ) {
        normalized.status = rawAssetState.status;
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
        contract: typeof entry.contract === "string" ? entry.contract : undefined,
        function: typeof entry.function === "string" ? entry.function : undefined,
        maxChi:
          typeof entry.maxChi === "number" ||
          typeof entry.maxChi === "bigint" ||
          typeof entry.maxChi === "string"
            ? entry.maxChi
            : undefined,
        argumentScope: entry.argumentScope === "any" ? "any" : "exact",
        kwargs: isRecord(entry.kwargs) ? entry.kwargs : undefined,
        label: typeof entry.label === "string" ? entry.label : undefined,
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
  return trimmed.length > 0 ? trimmed.slice(0, 120) : undefined;
}

function normalizeDappIconUrl(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 2048) {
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
  value: unknown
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
  }

  return Object.keys(metadata).length > 0 ? metadata : null;
}

function normalizeConnectedDappMetadata(
  value: unknown,
  connectedOrigins: string[]
): Record<string, WalletConnectedDappMetadata> {
  if (!isRecord(value)) {
    return {};
  }

  const allowedOrigins = new Set(connectedOrigins);
  const metadata: Record<string, WalletConnectedDappMetadata> = {};
  for (const [origin, entry] of Object.entries(value)) {
    if (!allowedOrigins.has(origin)) {
      continue;
    }
    const normalized = normalizeConnectedDappMetadataEntry(entry);
    if (normalized) {
      metadata[origin] = normalized;
    }
  }
  return metadata;
}

function encodeStorageValue(value: unknown): unknown {
  if (typeof value === "bigint") {
    return {
      __xianType: "bigint",
      value: value.toString()
    };
  }
  if (Array.isArray(value)) {
    return value.map(encodeStorageValue);
  }
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, encodeStorageValue(entry)])
    );
  }
  return value;
}

function decodeStorageValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(decodeStorageValue);
  }
  if (isRecord(value)) {
    if (value.__xianType === "bigint" && typeof value.value === "string") {
      return BigInt(value.value);
    }
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, decodeStorageValue(entry)])
    );
  }
  return value;
}

function storageResult<T>(run: (done: (value: T) => void) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    run((value) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(value);
    });
  });
}

async function storageGet<T>(key: string, area = chrome.storage.local): Promise<T | undefined> {
  const result = await storageResult<Record<string, unknown>>((done) => area.get([key], done));
  return result[key] as T | undefined;
}

async function storageSet(value: Record<string, unknown>, area = chrome.storage.local): Promise<void> {
  return storageResult<void>((done) => area.set(value, done));
}

function normalizeUnlockedSession(value: unknown): StoredUnlockedSession | null {
  if (
    !isRecord(value) ||
    typeof value.publicKey !== "string" ||
    typeof value.expiresAt !== "number"
  ) {
    return null;
  }
  if ("privateKey" in value || "mnemonic" in value) {
    return null;
  }
  if ("sessionKey" in value && typeof value.sessionKey !== "string") {
    return null;
  }

  const sessionKey =
    typeof value.sessionKey === "string" ? value.sessionKey : undefined;
  const session: StoredUnlockedSession = {
    publicKey: value.publicKey,
    expiresAt: value.expiresAt
  };
  if (sessionKey) {
    session.sessionKey = sessionKey;
  }
  return session;
}

function normalizeShellMode(value: unknown): WalletShellMode {
  return value === "sidePanel" ? "sidePanel" : DEFAULT_WALLET_SHELL_MODE;
}

function normalizeWalletState(value: unknown): StoredWalletState | null {
  if (!isRecord(value)) {
    return null;
  }
  if (
    typeof value.publicKey !== "string" ||
    typeof value.encryptedPrivateKey !== "string" ||
    typeof value.walletEncryptionSalt !== "string" ||
    !isValidWalletKdfIterations(value.walletEncryptionIterations)
  ) {
    return null;
  }

  const localPreset: WalletNetworkPreset = DEFAULT_NETWORK_PRESETS[0]
    ? {
        ...DEFAULT_NETWORK_PRESETS[0],
        chainId: undefined
      }
    : {
        id: LOCAL_NETWORK_PRESET_ID,
        name: LOCAL_NETWORK_PRESET_NAME,
        rpcUrl: DEFAULT_RPC_URL,
        dashboardUrl: DEFAULT_DASHBOARD_URL,
        builtin: true
      };
  const rawPresets = Array.isArray(value.networkPresets)
    ? value.networkPresets.flatMap((entry): WalletNetworkPreset[] => {
        if (
          !isRecord(entry) ||
          typeof entry.id !== "string" ||
          typeof entry.name !== "string" ||
          typeof entry.rpcUrl !== "string"
        ) {
          return [];
        }

        return [
          {
            id: entry.id,
            name: entry.name,
            chainId: typeof entry.chainId === "string" ? entry.chainId : undefined,
            rpcUrl: entry.rpcUrl,
            dashboardUrl:
              typeof entry.dashboardUrl === "string" ? entry.dashboardUrl : undefined,
            allowInsecureHttp: entry.allowInsecureHttp === true,
            builtin: entry.builtin === true,
            dollarToken: typeof entry.dollarToken === "string" ? entry.dollarToken : undefined,
            ...(entry.strictAccounts === true ? { strictAccounts: true } : {})
          }
        ];
      })
    : [];
  if (!rawPresets.length && typeof value.rpcUrl === "string" && value.rpcUrl !== localPreset.rpcUrl) {
    // Older wallets had just an endpoint. Keep it editable without trusting any reported ID.
    rawPresets.push({
      id: "custom-network", name: "Custom network", rpcUrl: value.rpcUrl,
      dashboardUrl: typeof value.dashboardUrl === "string" ? value.dashboardUrl : undefined
    });
  }
  const networkPresets = rawPresets.length ? rawPresets : [localPreset];
  const activeNetworkId =
    typeof value.activeNetworkId === "string" &&
    networkPresets.some((preset) => preset.id === value.activeNetworkId)
      ? value.activeNetworkId
      : networkPresets[0]?.id ?? LOCAL_NETWORK_PRESET_ID;
  const activePreset =
    networkPresets.find((preset) => preset.id === activeNetworkId) ?? localPreset;
  const connectedOrigins = textList(value.connectedOrigins);

  return {
    publicKey: value.publicKey,
    encryptedPrivateKey: value.encryptedPrivateKey,
    encryptedMnemonic:
      typeof value.encryptedMnemonic === "string"
        ? value.encryptedMnemonic
        : undefined,
    walletEncryptionSalt: value.walletEncryptionSalt,
    walletEncryptionIterations: value.walletEncryptionIterations,
    privateProfiles: parsePrivateProfiles(value.privateProfiles),
    privateContextRevision: Number.isSafeInteger(value.privateContextRevision) ? Number(value.privateContextRevision) : 0,
    privateRevision: Number.isSafeInteger(value.privateRevision) ? Number(value.privateRevision) : 0,
    encryptedAccountVault: typeof value.encryptedAccountVault === "string" ? value.encryptedAccountVault : undefined,
    accountVaultRevision: typeof value.accountVaultRevision === "number" && Number.isSafeInteger(value.accountVaultRevision) ? value.accountVaultRevision : 0,
    knownChains: parseKnownChains(value.knownChains),
    lastChains: parseLastChains(value.lastChains),
    phraseIsNew: value.phraseIsNew === true,
    seedSource: value.seedSource === "mnemonic" ? "mnemonic" : "privateKey",
    mnemonicWordCount:
      typeof value.mnemonicWordCount === "number" ? value.mnemonicWordCount : undefined,
    accounts: Array.isArray(value.accounts) ? value.accounts : undefined,
    activeAccountIndex:
      typeof value.activeAccountIndex === "number" ? value.activeAccountIndex : undefined,
    rpcUrl: activePreset.rpcUrl,
    dashboardUrl: activePreset.dashboardUrl,
    activeNetworkId,
    networkPresets,
    watchedAssets: Array.isArray(value.watchedAssets) ? value.watchedAssets : [],
    assetNetworkStates: normalizeAssetNetworkStates(value.assetNetworkStates),
    trustedDappPolicies: normalizeTrustedDappPolicies(value.trustedDappPolicies),
    connectedDappMetadata: normalizeConnectedDappMetadata(
      value.connectedDappMetadata,
      connectedOrigins
    ),
    connectedOrigins,
    createdAt:
      typeof value.createdAt === "string" && value.createdAt.length > 0
        ? value.createdAt
        : new Date(0).toISOString()
  };
}

function normalizeRequestStates(value: unknown): Record<string, StoredProviderRequest> {
  if (!isRecord(value)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => {
      return (
        isRecord(entry) &&
        typeof entry.requestId === "string" &&
        typeof entry.origin === "string" &&
        isRecord(entry.request) &&
        typeof entry.status === "string"
      );
    }) as Array<[string, StoredProviderRequest]>
  );
}

function isApprovalEntry(id: string, entry: unknown): entry is PersistedApproval {
  return isRecord(entry) && entry.id === id && typeof entry.requestId === "string" &&
    isRecord(entry.record) && entry.record.id === id && typeof entry.record.origin === "string" &&
    isRecord(entry.view) && entry.view.id === id && entry.view.origin === entry.record.origin;
}

function normalizeApprovals(value: unknown, requests: Record<string, StoredProviderRequest>): Record<string, PersistedApproval> {
  if (!isRecord(value)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(value).filter(([id, entry]) => {
      if (!isApprovalEntry(id, entry)) return false;
      // A previous worker could stop between writes or attach a window after a claim.
      return isAwaitingApproval(requests[entry.requestId], id, entry.record.origin);
    }) as Array<[string, PersistedApproval]>
  );
}

async function saveEnvelope(envelope: WalletStorageEnvelope): Promise<void> {
  await storageSet({
    [STORAGE_KEY]: encodeStorageValue(envelope)
  });
}

/** Earlier versions kept only the hash, without a time: those sends are over. */
function normalizeSendNonces(value: unknown): Record<string, PendingSend> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, PendingSend] => {
    const [, send] = entry;
    return isRecord(send) && typeof send.txHash === "string" && typeof send.at === "number";
  }));
}

async function loadEnvelope(): Promise<WalletStorageEnvelope> {
  const raw = await storageGet<unknown>(STORAGE_KEY);
  if (isRecord(raw) && raw.version !== undefined && !(Number(raw.version) <= STORAGE_SCHEMA_VERSION)) {
    throw new Error("Your wallet was saved by a newer version of Xian Wallet. Update the extension to use it. Nothing was changed.");
  }
  const decoded = decodeStorageValue(raw);

  if (!decoded) {
    return emptyEnvelope();
  }

  if (
    isRecord(decoded) &&
    decoded.version === STORAGE_SCHEMA_VERSION
  ) {
    const providerRequests = normalizeRequestStates(decoded.providerRequests);
    return {
      version: STORAGE_SCHEMA_VERSION,
      wallet: normalizeWalletState(decoded.wallet),
      providerRequests,
      approvals: normalizeApprovals(decoded.approvals, providerRequests),
      sendNonces: normalizeSendNonces(decoded.sendNonces)
    };
  }

  return emptyEnvelope();
}

let envelopeTail: Promise<void> = Promise.resolve();

async function updateEnvelope(
  updater: (envelope: WalletStorageEnvelope) => WalletStorageEnvelope
): Promise<void> {
  const previous = envelopeTail;
  let release!: () => void;
  envelopeTail = new Promise<void>((resolve) => { release = resolve; });
  await previous;
  try {
    const current = await loadEnvelope();
    await saveEnvelope(updater(current));
  } finally { release(); }
}

export async function loadWalletState(): Promise<StoredWalletState | null> {
  return (await loadEnvelope()).wallet;
}

export async function saveWalletState(
  state: StoredWalletState,
  options?: { replace?: boolean }
): Promise<void> {
  await updateEnvelope(envelope => {
    // Ordinary saves belong to one encryption context; only explicit setup
    // and import may replace it or recreate a removed wallet.
    if (!options?.replace && (!envelope.wallet ||
        state.walletEncryptionSalt !== envelope.wallet.walletEncryptionSalt ||
        state.walletEncryptionIterations !== envelope.wallet.walletEncryptionIterations)) {
      throw new Error("stale wallet encryption state");
    }
    const current = envelope.wallet;
    const wallet = !options?.replace && current && (current.accountVaultRevision ?? 0) > (state.accountVaultRevision ?? 0)
      ? { ...state, encryptedAccountVault: current.encryptedAccountVault, accountVaultRevision: current.accountVaultRevision }
      : state;
    const preserved=!options?.replace && current && (current.privateRevision??0)>(wallet.privateRevision??0)
      ? {...wallet,privateProfiles:current.privateProfiles,privateRevision:current.privateRevision} : wallet;
    return { ...envelope, wallet:withPrivateContextRevision(current, preserved) };
  });
}

export async function replaceWalletState(
  expected: StoredWalletState,
  next: StoredWalletState
): Promise<boolean> {
  let replaced = false;
  await updateEnvelope(envelope => {
    if (JSON.stringify(envelope.wallet) !== JSON.stringify(expected)) return envelope;
    replaced = true;
    return { ...envelope, wallet: withPrivateContextRevision(envelope.wallet, next) };
  });
  return replaced;
}

export async function clearWalletState(): Promise<void> {
  await updateEnvelope((envelope) => ({
    ...envelope,
    wallet: null
  }));
}

export async function loadUnlockedSession(): Promise<StoredUnlockedSession | null> {
  const raw = await storageGet<unknown>(SESSION_STORAGE_KEY, chrome.storage.session);
  const normalized = normalizeUnlockedSession(raw);
  if (raw !== undefined && normalized === null) {
    await clearUnlockedSession();
  }
  return normalized;
}

export async function saveUnlockedSession(
  state: StoredUnlockedSession
): Promise<void> {
  await storageSet({ [SESSION_STORAGE_KEY]: state }, chrome.storage.session);
}

export async function clearUnlockedSession(): Promise<void> {
  await storageResult<void>((done) => chrome.storage.session.remove(SESSION_STORAGE_KEY, done));
}

export async function loadWalletShellMode(): Promise<WalletShellMode> {
  const value = await storageGet<unknown>(PREFERENCES_STORAGE_KEY);
  return normalizeShellMode(value);
}

export async function saveWalletShellMode(mode: WalletShellMode): Promise<void> {
  await storageSet({
    [PREFERENCES_STORAGE_KEY]: mode
  });
}

export const AUTO_LOCK_STORAGE_KEY = "xianWalletAutoLock";

export async function loadAutoLock(): Promise<boolean> {
  const value = await storageGet<unknown>(AUTO_LOCK_STORAGE_KEY);
  return typeof value === "boolean" ? value : DEFAULT_AUTO_LOCK;
}

export async function saveAutoLock(enabled: boolean): Promise<void> {
  await storageSet({ [AUTO_LOCK_STORAGE_KEY]: enabled });
}

export async function loadRequestState(
  requestId: string
): Promise<StoredProviderRequest | null> {
  return (await loadEnvelope()).providerRequests[requestId] ?? null;
}

export async function reserveSendNonce(key: string, txHash: string, committedNextNonce?: bigint): Promise<boolean> {
  let reserved = false;
  await updateEnvelope((envelope) => {
    const now = Date.now();
    const held = Object.hasOwn(envelope.sendNonces, key) ? envelope.sendNonces[key] : undefined;
    if (held && Math.abs(now - held.at) < PENDING_SEND_MS) return envelope;
    const sendNonces = { ...envelope.sendNonces };
    if (committedNextNonce !== undefined) {
      const [chain, sender] = JSON.parse(key) as [string, string, string];
      for (const previous of Object.keys(sendNonces)) {
        const [previousChain, previousSender, nonce] = JSON.parse(previous) as [string, string, string];
        if (previousChain === chain && previousSender === sender && BigInt(nonce) < committedNextNonce) {
          delete sendNonces[previous];
        }
      }
    }
    reserved = true;
    sendNonces[key] = { txHash, at: now };
    return { ...envelope, sendNonces };
  });
  return reserved;
}

export async function releaseSendNonce(key: string, txHash: string): Promise<void> {
  await updateEnvelope((envelope) => {
    if (envelope.sendNonces[key]?.txHash !== txHash) return envelope;
    const sendNonces = { ...envelope.sendNonces };
    delete sendNonces[key];
    return { ...envelope, sendNonces };
  });
}

export async function saveRequestState(state: StoredProviderRequest): Promise<void> {
  await updateEnvelope((envelope) => ({
    ...envelope,
    providerRequests: {
      ...envelope.providerRequests,
      [state.requestId]: state
    }
  }));
}

export async function deleteRequestState(requestId: string): Promise<void> {
  await updateEnvelope((envelope) => {
    const nextRequests = { ...envelope.providerRequests };
    delete nextRequests[requestId];
    return {
      ...envelope,
      providerRequests: nextRequests
    };
  });
}

export async function listRequestStates(): Promise<StoredProviderRequest[]> {
  return Object.values((await loadEnvelope()).providerRequests);
}

export async function loadApprovalState(
  approvalId: string
): Promise<PersistedApproval | null> {
  return (await loadEnvelope()).approvals[approvalId] ?? null;
}

export async function savePendingApproval(
  approval: PersistedApproval, request: StoredProviderRequest
): Promise<void> {
  await updateEnvelope(envelope => ({
    ...envelope,
    providerRequests: { ...envelope.providerRequests, [request.requestId]: request },
    approvals: { ...envelope.approvals, [approval.id]: approval }
  }));
}

export async function saveApprovalState(state: PersistedApproval): Promise<void> {
  await updateEnvelope((envelope) => ({
    ...envelope,
    approvals: {
      ...envelope.approvals,
      [state.id]: state
    }
  }));
}

export async function deleteApprovalState(approvalId: string): Promise<void> {
  await updateEnvelope((envelope) => {
    const nextApprovals = { ...envelope.approvals };
    delete nextApprovals[approvalId];
    return {
      ...envelope,
      approvals: nextApprovals
    };
  });
}

export async function listApprovalStates(): Promise<PersistedApproval[]> {
  return Object.values((await loadEnvelope()).approvals);
}

let writeTail: Promise<unknown> = Promise.resolve();

/** Runs one read and write of a store after the other; only the background worker writes them. */
function inTurn<T>(write: () => Promise<T>): Promise<T> {
  const done = writeTail.then(write);
  writeTail = done.catch(() => undefined);
  return done;
}

/* ── Contacts ─────────────────────────────────────────────── */

const CONTACTS_STORAGE_KEY = "xianWalletContacts";

export interface StoredContact {
  id: string;
  name: string;
  address: string;
}

export async function loadContacts(): Promise<StoredContact[]> {
  const raw = await storageGet<unknown>(CONTACTS_STORAGE_KEY);
  return Array.isArray(raw) ? raw : [];
}

/** Changes the stored contacts, whatever another window did to them meanwhile. */
export function updateContacts(
  update: (contacts: StoredContact[]) => StoredContact[]
): Promise<StoredContact[]> {
  return inTurn(async () => {
    const contacts = update(await loadContacts());
    await storageSet({ [CONTACTS_STORAGE_KEY]: contacts });
    return contacts;
  });
}

/* ── Names ────────────────────────────────────────────────── */

const NAMES_STORAGE_KEY = "xianWalletNames";

async function loadNamesStore(): Promise<Record<string, unknown>> {
  const store = decodeStorageValue(await storageGet<unknown>(NAMES_STORAGE_KEY));
  return isRecord(store) ? store : {};
}

/** Names the account registered or looked up here: a node without an index cannot list them. */
export async function loadRememberedNames(networkKey: string): Promise<string[]> {
  const names = (await loadNamesStore())[networkKey];
  return Array.isArray(names) ? names.filter((name) => typeof name === "string") : [];
}

export function rememberName(networkKey: string, name: string): Promise<void> {
  return inTurn(async () => {
    const others = (await loadRememberedNames(networkKey)).filter((known) => known !== name);
    await storageSet({
      [NAMES_STORAGE_KEY]: encodeStorageValue({ ...(await loadNamesStore()), [networkKey]: [...others, name] })
    });
  });
}

/* ── DEX availability ──────────────────────────────────────── */

const DEX_AVAILABILITY_STORAGE_KEY = "xianWalletDexAvailability";

export interface StoredDexAvailability {
  networkKey: string;
  contract: string;
  checkedAt: string;
}

type DexAvailabilityStore = Record<string, StoredDexAvailability>;

function normalizeDexAvailabilityStore(value: unknown): DexAvailabilityStore {
  if (!isRecord(value)) {
    return {};
  }
  const store: DexAvailabilityStore = {};
  for (const [networkKey, entry] of Object.entries(value)) {
    if (!networkKey || !isRecord(entry)) {
      continue;
    }
    if (
      typeof entry.networkKey === "string" &&
      typeof entry.contract === "string" &&
      typeof entry.checkedAt === "string"
    ) {
      store[networkKey] = {
        networkKey: entry.networkKey,
        contract: entry.contract,
        checkedAt: entry.checkedAt
      };
    }
  }
  return store;
}

async function loadDexAvailabilityStore(): Promise<DexAvailabilityStore> {
  const raw = await storageGet<unknown>(DEX_AVAILABILITY_STORAGE_KEY);
  return normalizeDexAvailabilityStore(decodeStorageValue(raw));
}

export async function loadDexAvailability(
  networkKey: string
): Promise<StoredDexAvailability | null> {
  const store = await loadDexAvailabilityStore();
  return store[networkKey] ?? null;
}

export async function saveDexAvailability(
  availability: StoredDexAvailability
): Promise<void> {
  const store = await loadDexAvailabilityStore();
  store[availability.networkKey] = availability;
  await storageSet({
    [DEX_AVAILABILITY_STORAGE_KEY]: encodeStorageValue(store)
  });
}

/* ── Local activity fallback ────────────────────────────────── */

const LOCAL_ACTIVITY_STORAGE_KEY = "xianWalletLocalActivity";
const MAX_LOCAL_ACTIVITY_PER_NETWORK = 50;

export type StoredLocalActivityTx = ActivityTx;
type LocalActivityStore = Record<string, StoredLocalActivityTx[]>;

function normalizeLocalActivityStore(value: unknown): LocalActivityStore {
  if (!isRecord(value)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(value).map(([networkKey, entries]) => [
      networkKey,
      Array.isArray(entries) ? entries.filter(isActivityRecord).map(publicActivity) : []
    ])
  );
}

async function loadLocalActivityStore(): Promise<LocalActivityStore> {
  const raw = await storageGet<unknown>(LOCAL_ACTIVITY_STORAGE_KEY);
  return normalizeLocalActivityStore(decodeStorageValue(raw));
}

async function saveLocalActivityStore(store: LocalActivityStore): Promise<void> {
  await storageSet({
    [LOCAL_ACTIVITY_STORAGE_KEY]: encodeStorageValue(store)
  });
}

export async function loadLocalActivityTxs(
  networkKey: string
): Promise<StoredLocalActivityTx[]> {
  const store = await loadLocalActivityStore();
  const current = store[networkKey] ?? [];
  const oldKey = accountStorageKey(networkKey);
  if (oldKey === networkKey) return current;
  // Both the original journal and the later blank-ID bucket lack a confirmed chain.
  const unknownKey = oldKey + "|chain:";
  const older = [...(store[unknownKey] ?? []), ...(store[oldKey] ?? [])]
    .map(tx => ({ ...tx, chainUnknown: true }));
  return networkKey === unknownKey ? older : [...current, ...older];
}

const LOCAL_ACTIVITY_ORDER = ["pending", "rejected", "accepted", "finalized"] as const;

function localActivityRank(tx: StoredLocalActivityTx): number {
  return tx.block_height != null ? LOCAL_ACTIVITY_ORDER.length : LOCAL_ACTIVITY_ORDER.indexOf(tx.local_status ?? "pending");
}

export function upsertLocalActivityTx(
  networkKey: string,
  txHash: string,
  entry: (previous: StoredLocalActivityTx | undefined) => StoredLocalActivityTx | undefined
): Promise<void> {
  const hash = normalizedActivityTxHash(txHash);
  return inTurn(async () => {
    const store = await loadLocalActivityStore();
    const current = store[networkKey] ?? [];
    const matches = (item: StoredLocalActivityTx) => normalizedActivityTxHash(item.tx_hash) === hash;
    const previous = current.find(matches);
    const next = entry(previous);
    if (!next || (previous && localActivityRank(previous) > localActivityRank(next))) return;
    store[networkKey] = [publicActivity(next), ...current.filter(item => !matches(item))].slice(0, MAX_LOCAL_ACTIVITY_PER_NETWORK);
    await saveLocalActivityStore(store);
  });
}

export async function claimApprovalExecution(approvalId: string, startedAt: number): Promise<{
  approval: PersistedApproval; request: StoredProviderRequest;
} | null> {
  let claimed: { approval: PersistedApproval; request: StoredProviderRequest } | null = null;
  await updateEnvelope((envelope) => {
    const approval = envelope.approvals[approvalId];
    const request = approval && envelope.providerRequests[approval.requestId];
    if (!approval || !request) return envelope;
    const executing = { ...request, execution: { startedAt } };
    const approvals = { ...envelope.approvals };
    delete approvals[approvalId];
    claimed = { approval, request: executing };
    return { ...envelope, approvals, providerRequests: {
      ...envelope.providerRequests, [request.requestId]: executing
    } };
  });
  return claimed;
}
