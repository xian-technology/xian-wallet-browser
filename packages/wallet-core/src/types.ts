import type { KnownChain, OwnedName, ShownWalletAccount, StoredWalletAccount, WalletAccounts } from "@xian-tech/client";
import type {StoredPrivateProfile} from "@xian-tech/client/matrict-product";
import type {
  XianDappPolicy,
  XianDappPolicyArgumentScope,
  XianProviderRequest,
  XianWatchedAsset
} from "@xian-tech/provider";

export type WalletSeedSource = "privateKey" | "mnemonic";
export type WalletNetworkStatus = "ready" | "unreachable" | "mismatch" | "unconfigured";

export interface WalletNetworkPreset {
  id: string;
  name: string;
  chainId?: string;
  rpcUrl: string;
  dashboardUrl?: string;
  /** The contract of a token worth one US dollar. Its DEX pool gives the price of XIAN. */
  dollarToken?: string;
  allowInsecureHttp?: boolean;
  builtin?: boolean;
  /** Stated by whoever adds the network: only new accounts work there, whatever a node says. */
  strictAccounts?: boolean;
}

export type WalletAccount = StoredWalletAccount;

export interface StoredWalletState {
  privateProfiles?: StoredPrivateProfile[];
  privateRevision?: number;
  privateContextRevision?: number;
  encryptedAccountVault?: string;
  accountVaultRevision?: number;
  /** What the wallet learned about chains and their addresses, see `WalletAccounts`. */
  knownChains?: Record<string, KnownChain>;
  lastChains?: WalletAccounts["lastChains"];
  phraseIsNew?: boolean;
  /** The address in use on the active network, or "" while the account has none there. */
  publicKey: string;
  /** The secret of that address. The password is checked with the keys in `accounts`. */
  encryptedPrivateKey: string;
  encryptedMnemonic?: string;
  walletEncryptionSalt: string;
  /** Absent in older wallets, which use 250,000 iterations. */
  walletEncryptionIterations: number;
  seedSource: WalletSeedSource;
  mnemonicWordCount?: number;
  accounts?: WalletAccount[];
  activeAccountIndex?: number;
  rpcUrl: string;
  dashboardUrl?: string;
  activeNetworkId: string;
  networkPresets: WalletNetworkPreset[];
  watchedAssets: WalletWatchedAsset[];
  assetNetworkStates?: WalletAssetNetworkStates;
  trustedDappPolicies?: XianDappPolicy[];
  connectedDappMetadata?: Record<string, WalletConnectedDappMetadata>;
  connectedOrigins: string[];
  createdAt: string;
}

export interface WalletStateStore {
  loadState(): Promise<StoredWalletState | null>;
  saveState(state: StoredWalletState, options?: { replace?: boolean }): Promise<void>;
  clearState(): Promise<void>;
  /** Atomically replace a matching record; enables safe password-KDF migration. */
  replaceState?(expected: StoredWalletState, next: StoredWalletState): Promise<boolean>;
}

export interface WalletSerializedError {
  name?: string;
  message: string;
  code?: number;
  data?: unknown;
}

export interface StoredUnlockedSession {
  publicKey: string;
  expiresAt: number;
  sessionKey?: string;
}

export type WalletActivityScope = Readonly<Pick<StoredWalletState, "activeNetworkId" | "rpcUrl" | "publicKey"> & {
  configuredChainId?: string;
}>;

export interface WalletActivityCall {
  contract: string;
  function: string;
  kwargs: Record<string, unknown>;
}

export interface WalletTransactionActivity {
  scope: WalletActivityScope;
  txHash: string;
  status: "pending" | "rejected" | "accepted" | "finalized";
  success: boolean;
  call?: WalletActivityCall;
  message?: unknown;
  execution?: unknown;
}

export type StoredProviderRequestStatus =
  | "pending"
  | "fulfilled"
  | "rejected";

export interface StoredProviderRequest {
  requestId: string;
  origin: string;
  request: XianProviderRequest;
  dappMetadata?: WalletConnectedDappMetadata;
  createdAt: number;
  updatedAt: number;
  status: StoredProviderRequestStatus;
  approvalId?: string;
  execution?: { startedAt: number; txHash?: string };
  result?: unknown;
  error?: WalletSerializedError;
}

export interface PersistedApproval {
  id: string;
  requestId: string;
  record: PendingApprovalRecord;
  view: ApprovalView;
  /**
   * Immutable wallet context captured when the user-facing review was built.
   * Missing only for approvals persisted by wallet versions before context
   * binding was introduced; those approvals must never be executed.
   */
  context?: ApprovalContext;
  windowId?: number;
}

export interface WalletControllerStore extends WalletStateStore {
  loadUnlockedSession(): Promise<StoredUnlockedSession | null>;
  saveUnlockedSession(state: StoredUnlockedSession): Promise<void>;
  clearUnlockedSession(): Promise<void>;
  /** False while another send younger than `PENDING_SEND_MS` holds the nonce. */
  reserveSendNonce(key: string, txHash: string, committedNextNonce?: bigint): Promise<boolean>;
  releaseSendNonce(key: string, txHash: string): Promise<void>;
  loadRequestState(requestId: string): Promise<StoredProviderRequest | null>;
  saveRequestState(state: StoredProviderRequest): Promise<void>;
  deleteRequestState(requestId: string): Promise<void>;
  listRequestStates(): Promise<StoredProviderRequest[]>;
  loadApprovalState(approvalId: string): Promise<PersistedApproval | null>;
  /** Publish a new approval together with the request it belongs to. */
  savePendingApproval?(approval: PersistedApproval, request: StoredProviderRequest): Promise<void>;
  saveApprovalState(state: PersistedApproval): Promise<void>;
  deleteApprovalState(approvalId: string): Promise<void>;
  listApprovalStates(): Promise<PersistedApproval[]>;
  /** Atomically consume an approval and mark its pending request executing. */
  claimApprovalExecution?(approvalId: string, startedAt: number): Promise<{
    approval: PersistedApproval; request: StoredProviderRequest;
  } | null>;
}

export interface PopupState {
  hasWallet: boolean;
  unlocked: boolean;
  sessionExpiresAt?: number;
  publicKey?: string;
  rpcUrl: string;
  dashboardUrl?: string;
  chainId?: string;
  resolvedChainId?: string;
  configuredChainId?: string;
  /** The chain of the active network as far as the wallet ever learned it, also while the node is away. */
  knownChainId?: string;
  networkStatus: WalletNetworkStatus;
  activeNetworkId?: string;
  activeNetworkName?: string;
  networkPresets: WalletNetworkPreset[];
  watchedAssets: WalletWatchedAsset[];
  assetNetworkStates: WalletAssetNetworkStates;
  detectedAssets: WalletDetectedAsset[];
  /** Maps contract address to raw balance (number as string), or null if fetch failed. */
  assetBalances: Record<string, string | null>;
  connectedOrigins: string[];
  trustedDappPolicies: XianDappPolicy[];
  connectedDappMetadata: Record<string, WalletConnectedDappMetadata>;
  pendingApprovalCount: number;
  pendingApprovals: ApprovalView[];
  hasRecoveryPhrase: boolean;
  seedSource?: WalletSeedSource;
  mnemonicWordCount?: number;
  /** An account with an old and a new address on the active network is there twice. */
  accounts: ShownWalletAccount[];
  activeAccountIndex: number;
  /** Why the account in use has no address on the active network. */
  missingAddress?: string;
  /** Whether the network has not confirmed the address yet. The holder may share it, sites don't get it. */
  addressUnchecked: boolean;
  /** What is odd about the answers of the node, if anything. */
  nodeWarning?: string;
  /** Whether there is a private key to show. New accounts come back with the recovery phrase. */
  hasPrivateKey: boolean;
  version: string;
}

/** The active account on its way to new keys, see `AccountUpgradeStatus`. */
export type WalletUpgrade = import("@xian-tech/client").AccountUpgradeStatus & {
  publicKey: string;
  /** The names of the other accounts of this wallet that still need theirs. */
  others: string[];
  /** Why the network did not take it, once. */
  error?: string;
};

/** The active account on its way to other keys than those of the recovery phrase, see `KeyChangeStatus`. */
export type WalletKeyChange = import("@xian-tech/client").KeyChangeStatus & {
  publicKey: string;
  /** Why the network did not take it, once. */
  error?: string;
};

export interface WalletConnectedDappMetadata {
  name?: string;
  iconUrl?: string;
  lastSeenAt?: number;
}

export type ApprovalKind =
  | "connect"
  | "switchChain"
  | "signMessage"
  | "signTransaction"
  | "sendTransaction"
  | "sendCall"
  | "watchAsset";

export interface ApprovalNetworkContext {
  readonly presetId: string;
  readonly rpcUrl: string;
  readonly configuredChainId?: string;
  readonly chainId?: string;
}

export interface ApprovalContext {
  readonly account: string;
  readonly network: ApprovalNetworkContext;
  readonly targetNetwork?: ApprovalNetworkContext;
}

export interface PendingApprovalRecord {
  id: string;
  origin: string;
  kind: ApprovalKind;
  request: XianProviderRequest;
  createdAt: number;
}

export interface ApprovalView {
  id: string;
  origin: string;
  kind: ApprovalKind;
  title: string;
  description: string;
  payload: string;
  payloadLabel?: string;
  account?: string;
  chainId?: string;
  createdAt: number;
  approveLabel?: string;
  details?: ApprovalDetail[];
  highlights?: string[];
  warnings?: string[];
  trustSuggestion?: ApprovalTrustSuggestion;
}

export interface ApprovalDetail {
  label: string;
  value: string;
  monospace?: boolean;
  tone?: "default" | "accent" | "warning" | "danger";
}

export interface ApprovalTrustSuggestion {
  label: string;
  description: string;
  broadLabel: string;
  broadDescription: string;
  broadWarning: string;
  exactScope: XianDappPolicyArgumentScope;
  broadScope: XianDappPolicyArgumentScope;
}

export interface WalletWatchedAsset extends XianWatchedAsset {
  hidden?: boolean;
  order?: number;
}

export type WalletAssetNetworkStatus = "available" | "not_found" | "unknown";

export interface WalletAssetNetworkState {
  status?: WalletAssetNetworkStatus;
  hidden?: boolean;
  lastCheckedAt?: string;
  error?: string;
}

export type WalletAssetNetworkStates = Record<
  string,
  Record<string, WalletAssetNetworkState>
>;

export interface WalletAssetBalanceSnapshot {
  balances: Record<string, string | null>;
  assetNetworkStates: WalletAssetNetworkStates;
}

export interface WalletDexPairInfo {
  id: number;
  token0: string;
  token1: string;
  reserve0: string;
  reserve1: string;
  totalSupply: string;
  blockTimestampLast: string | null;
  creationTime: string | null;
}

export interface WalletDexTokenInfo {
  contract: string;
  name: string | null;
  symbol: string | null;
  logoUrl: string | null;
  logoSvg: string | null;
  precision: number | null;
  /** Null when it could not be read. */
  balance: string | null;
  allowance: string;
  feeOnTransfer: boolean;
}

/** An `OwnedName` as it crosses runtime messages, which carry no Date. */
export type WalletName = Omit<OwnedName, "expires"> & { expires: number | "forever" | null };

export interface WalletNames {
  names: WalletName[];
  /** False when the node keeps no index: some names may be missing. */
  complete: boolean;
}

export interface WalletDexSnapshot {
  available: boolean;
  contract: string;
  pairsContract: string;
  reason?: string;
  tradeFeeBps: number;
  maxHops: number;
  pairs: WalletDexPairInfo[];
  tokens: WalletDexTokenInfo[];
}

export interface WalletDetectedAsset extends XianWatchedAsset {
  balance: string | null;
  tracked: boolean;
}

export interface WalletSetupInput {
  password: string;
  privateKey?: string;
  mnemonic?: string;
  createWithMnemonic?: boolean;
  networkName?: string;
  expectedChainId?: string;
  rpcUrl?: string;
  dashboardUrl?: string;
  allowInsecureHttp?: boolean;
}

export interface WalletCreateResult {
  popupState: PopupState;
  generatedMnemonic?: string;
  importedSeedSource: WalletSeedSource;
}

export interface WalletBackupPayload {
  privateProfiles?: StoredPrivateProfile[];
  accountVault?: import("@xian-tech/client").AccountVaultState;
  version: 1;
  type: WalletSeedSource;
  mnemonic?: string;
  privateKey?: string;
  accounts?: Array<{ index: number; name: string; publicKey?: string; privateKey?: string; newAccountNumber?: number }>;
  knownChains?: Record<string, KnownChain>;
  activeAccountIndex?: number;
  activeNetworkId?: string;
  networkPresets?: WalletNetworkPreset[];
  watchedAssets?: Array<{ contract: string; name?: string; symbol?: string; icon?: string; decimals?: number }>;
  assetNetworkStates?: WalletAssetNetworkStates;
}

export interface EncryptedWalletBackup {
  version: 2 | 3;
  kind: "xian-wallet-backup";
  encryption: {
    algorithm: "AES-256-GCM";
    kdf: "PBKDF2-SHA256";
    iterations: number;
    salt: string;
    iv: string;
  };
  ciphertext: string;
}

export type WalletBackup = EncryptedWalletBackup;

export interface WalletSettingsInput {
  networkName?: string;
  expectedChainId?: string;
  rpcUrl: string;
  dashboardUrl?: string;
  allowInsecureHttp?: boolean;
}

export interface WalletNetworkPresetInput {
  id?: string;
  name: string;
  chainId?: string;
  rpcUrl: string;
  dashboardUrl?: string;
  dollarToken?: string;
  allowInsecureHttp?: boolean;
  makeActive?: boolean;
}

export type ProviderRequestStartResult =
  | {
      status: "pending";
      approvalId: string;
    }
  | {
      status: "fulfilled";
      result: unknown;
    }
  | {
      status: "rejected";
      error: WalletSerializedError;
    };

export type ProviderRequestStatusResult =
  | {
      status: "not_found";
    }
  | {
      status: "pending";
      approvalId?: string;
    }
  | {
      status: "fulfilled";
      result: unknown;
    }
  | {
      status: "rejected";
      error: WalletSerializedError;
    };
