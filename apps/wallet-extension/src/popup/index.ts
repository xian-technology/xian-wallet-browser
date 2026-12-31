import { fixedUnits } from "@xian-tech/dex";
import { ACCOUNT_TEXT, APPS_TEXT, fixed, formatFiat, normalizeXianRecipient, typeCommasAsPoints, upgradeNotice, xianName, XianClient, type FiatCurrency, type NameTerm, type NamedAccount, type TransactionSubmission, type WatchSubscription } from "@xian-tech/client";
import {
  assertRpcTransportAllowed,
  formatChiWithXianCost,
  formatNumber,
  signingContextForPopup,
  popupSigningContextChanged,
  type ApprovalContext,
  type WalletDexTokenInfo,
  type PopupState,
  type WalletDetectedAsset,
  type WalletUpgrade
} from "@xian-tech/wallet-core";

import {
  type PopupRuntimeState,
  LostAnswerError,
  ACCOUNT_FILE_WAITS_KEY,
  popupStateBanner,
  sendRuntimeMessage,
  type WalletAssetBalanceRuntimeResult,
  type WalletCreateRuntimeResult,
  type WalletDexSnapshotRuntimeResult,
  type WalletSendDirectTransactionRuntimeMessage,
  type WalletActivityChangedRuntimeMessage
} from "../shared/messages";
import { loadCurrency, saveCurrency } from "../shared/currency";
import {
  DEFAULT_AUTO_LOCK,
  type WalletShellMode
} from "../shared/preferences";
import {
  argTypeOf,
  isPositiveRuntimeAmount,
  runtimeNumericText,
  isRecognizedXianRecipient,
  parseArguments,
  parseManualChi,
  parseRuntimeNumberInput,
  type RuntimeArgType,
  type RuntimeNumeric
} from "../runtime-input";
import { activityNetworkKey as activityKey, normalizedActivityTxHash } from "../shared/activity";
import {
  walletStorageConnectionsChanged,
  walletStorageSigningContextChanged,
  loadLocalActivityTxs,
  loadDexAvailability,
  loadRememberedNames,
  rememberName,
  saveDexAvailability,
  STORAGE_KEY,
  SESSION_STORAGE_KEY
} from "../shared/storage";

const appRoot = document.querySelector<HTMLElement>("#app");
if (!appRoot) {
  throw new Error("missing popup root");
}

const root = appRoot;

const toastRoot = document.createElement("div");
toastRoot.id = "toast-root";
document.body.appendChild(toastRoot);
typeCommasAsPoints(document);

/* ── Types ─────────────────────────────────────────────────── */

type PopupTab = NavTab | "send" | "trade";
type FlashTone = "info" | "success" | "danger" | "warning";
type FlashIcon = "info" | "success" | "danger" | "warning" | "none";

interface FlashMessage {
  message: string;
  tone: FlashTone;
  detail?: string;
  icon?: FlashIcon;
  action?: {
    label: string;
    href: string;
    title?: string;
  };
  durationMs?: number;
}

import { renderAccountSeal } from "../shared/account-seal";
import {
  bindTrustOptions,
  renderApproval,
  renderBroadTrustDialog,
  selectedTrust
} from "../shared/approval-view";
import { holdApproveButton } from "../shared/approve-delay";
import { renderSeal } from "../shared/brand";
import {
  escapeAttribute,
  escapeHtml,
  formatBalance,
  formatKnownBalance,
  formatPanelAmount,
  isValidXianAddress,
  truncateHash
} from "../shared/format";
import { downloadJsonText, isAccountFile, parseWalletBackupJson } from "../shared/backup-file";
import { ICONS } from "../shared/icons";
import { keepForm } from "../shared/keep-form";
import { loadTheme, saveTheme, type Theme } from "../shared/theme";
import {
  renderCard,
  renderDialog,
  renderEmpty,
  renderFeeCard,
  renderGroup,
  renderIconButton,
  renderPageHeader,
  renderRow,
  renderSheet,
  renderSummaryRow,
  rowIcon
} from "../shared/ui";
import { renderActivityList, renderTxDetail } from "./activity-view";
import { renderAppSheet, renderApps } from "./apps-view";
import { renderAssetDetail, type AssetMetadata } from "./asset-view";
import {
  assetSubline,
  assetSymbol,
  balanceStateKey,
  findDisplayedAsset,
  isAssetHiddenOnActiveNetwork,
  normalizeLiveBalance,
  renderTokenIcon,
  visibleAssetContracts,
  visibleDetectedAssets,
  visibleWatchedAssets
} from "./assets";
import { addressNote, renderAddress, renderHome, renderManageAssets, renderNextStep, renderNotReady, renderReceive } from "./home-view";
import { NamesPage } from "./names-page";
import { renderNames, type NamesStep } from "./names-view";
import { StakingPage } from "./staking-page";
import { renderStaking, type StakingStep } from "./staking-view";
import {
  renderChoices,
  renderSettingsRoot,
  SHELL_MODE_LABELS,
  THEME_LABELS,
  type SettingsPage
} from "./settings";
import {
  renderAccountsPage,
  renderBackupPage,
  renderContactsPage,
  renderCurrencyPage,
  renderNetworkForm,
  renderNetworksPage,
  renderRemovePage,
  renderSecretPage,
  renderSettingsPage,
  type Contact,
  type NetworkDraft
} from "./settings-pages";
import {
  renderImportChoices,
  renderLoadingScreen,
  renderLockScreen,
  nodeName,
  renderConnectScreen,
  renderPhraseScreen,
  renderProblemScreen,
  renderSetupForm,
  renderWelcome,
  type SetupMode
} from "./setup-view";
import {
  enterDirection,
  renderAccountsSheet,
  renderHeader,
  renderNav,
  type NavTab,
  type View
} from "./shell-view";
import { renderUnusedChiBanner } from "./unused-chi";
import { formatTxArgValue, type ActivityTx } from "./tx-classify";
import {
  shouldCloseReview,
  transactionAccepted,
  transactionFinalStatus,
  type SendTransactionResult,
  type TransactionFlashLabels
} from "./transaction-status";
import {
  NATIVE_TOKEN_CONTRACT,
  estimateSpend,
  nativeShortfallMessage,
  type NativeSpendShortfall
} from "./native-fee";
import { hasIndexedActivityTx, isLocalUnindexedTx, mergeActivityTxs } from "./activity";
import {
  DEFAULT_DEADLINE_MINUTES,
  DEFAULT_SLIPPAGE_BPS,
  DEX_ROUTER,
  blockedIntermediateToken,
  buildDexQuote,
  deadlineFromNow,
  lacks,
  minReceived,
  amountError,
  amountHint,
  runtimeFixedFromString,
  sortedDexTokens,
  tradeAction,
  tokenByContract,
  tokenSymbol,
  useSupportingFeeRoute,
  type DexQuote
} from "./dex";

/* ── State ─────────────────────────────────────────────────── */

let currentState: PopupRuntimeState | null = null;
/** A new wallet's phrase, until the user is done with the page that shows it. */
let generatedMnemonic: string | null = null;
let phraseUncovered = false;
/** The secret on the open settings page, once the password was right. */
let revealedSecret: string | null = null;
let activeTab: PopupTab = "home";
let setupMode: SetupMode = "welcome";
/** After a restored wallet: what the account needs is said once on a page of its own. */
let showNextStep = false;
let flash: FlashMessage | null = null;
let balancesLoading = false;
let balanceGeneration = 0;
let selectedAsset: string | null = null;
let assetMetadata: AssetMetadata = { status: "loading" };
let assetMetadataGeneration = 0;
let showReceive = false;
let managingAssets = false;
let activeApprovalId: string | null = null;
let settingsPage: SettingsPage | null = null;
/** Where a settings page was opened from: closing it goes back there. */
let settingsReturn: { tab: PopupTab } = { tab: "security" };
let networkDraft: NetworkDraft | null = null;
let renamingAccountIndex: number | null = null;
let autoLockEnabled = DEFAULT_AUTO_LOCK;
let autoLockRefreshTimer: ReturnType<typeof setTimeout> | null = null;
let lockStateCheck: Promise<boolean> | null = null;
let balanceWatchClient: XianClient | null = null;
let balanceWatchClientKey: string | null = null;
const balanceSubscriptions = new Map<string, WatchSubscription>();
/* ── Send tab state ────────────────────────────────────────── */

type SendMode = "simple" | "advanced";
type SendStep = "draft" | "review" | "sending";

interface TxArg {
  id: string;
  name: string;
  value: string;
  type: RuntimeArgType;
  fixed?: boolean;
  typeFixed?: boolean;
}

type ContractMethod = {
  name: string;
  arguments: { name: string; type: string }[];
};

let sendMode: SendMode = "simple";
let sendStep: SendStep = "draft";

// Simple send
let simpleToken = "currency";
let simpleTo = "";
/** The reviewed recipient of a simple send. */
let simpleRecipient: NamedAccount | null = null;
let simpleAmount = "";
/** What Max filled in. As long as this is what is asked for, the fee may come out of it. */
let filledByMax = { token: "", amount: "" };
let simpleReviewLoading = false;
let sendReviewRequestId = 0;

// Contacts
let contacts: Contact[] = [];
let contactsLoaded = false;
let sendContract = "";
let sendFunction = "";
let sendArgs: TxArg[] = [];
let sendEstimateMode = true;
let sendManualChi = "";
let reviewedManualChi: number | null = null;
let sendParsedKwargs: Record<string, unknown> | null = null;
let sendReviewedContext: ApprovalContext | null = null;
let sendEstimate: { estimated: number; supply: number } | null = null;
// The simulation of a call sent with a manual chi limit, to say what its unused chi costs.
let sendManualEstimate: { estimated: number; supply: number } | null = null;
let sendChiRate: number | null = null;
let argIdCounter = 0;
let contractMethods: ContractMethod[] = [];
let contractMethodsLoading = false;
let contractMethodsError: string | null = null;
let contractMethodsFor: string | null = null;
let transactionFlashGeneration = 0;

/* ── Trade state ───────────────────────────────────────────── */

type DexAvailabilityStatus = "unknown" | "checking" | "available" | "unavailable";
type TradeStep = "form" | "review" | "approving" | "swapping";
type TradeTokenSide = "from" | "to";

let dexAvailabilityStatus: DexAvailabilityStatus = "unknown";
let dexAvailabilityNetworkKey: string | null = null;
let dexAvailabilityError: string | null = null;
let dexAvailabilityProbe: Promise<void> | null = null;

let tradeStep: TradeStep = "form";
let tradeSnapshot: WalletDexSnapshotRuntimeResult | null = null;
let tradeSnapshotLoading = false;
let tradeSnapshotError: string | null = null;
let tradeSnapshotNetworkKey: string | null = null;
let tradeFromToken = "currency";
let tradeToToken = "";
let tradeAmount = "";
let tradeSlippageBps = DEFAULT_SLIPPAGE_BPS;
let tradeDeadlineMinutes = DEFAULT_DEADLINE_MINUTES;
let tradeEstimate: { estimated: number; supply: number } | null = null;
let tradeChiRate: number | null = null;
let tradeQuoteForReview: DexQuote | null = null;
let tradeKwargsForReview: Record<string, unknown> | null = null;
let tradeReviewedContext: ApprovalContext | null = null;
let tradeApprovalNotice: string | null = null;

function cancelSendReview(): void {
  sendReviewRequestId++;
  simpleReviewLoading = false;
}

function resetSendState(): void {
  sendMode = "simple";
  sendStep = "draft";
  simpleToken = "currency";
  simpleTo = "";
  simpleRecipient = null;
  simpleAmount = "";
  cancelSendReview();
  sendContract = "";
  sendFunction = "";
  sendArgs = [];
  sendEstimateMode = true;
  sendManualChi = "";
  reviewedManualChi = null;
  sendParsedKwargs = null;
  sendReviewedContext = null;
  sendEstimate = null;
  sendManualEstimate = null;
  sendChiRate = null;
  contractMethods = [];
  contractMethodsLoading = false;
  contractMethodsError = null;
  contractMethodsFor = null;
}

function resetTradeForm(): void {
  tradeStep = "form";
  tradeFromToken = "currency";
  tradeToToken = "";
  tradeAmount = "";
  tradeEstimate = null;
  tradeChiRate = null;
  tradeQuoteForReview = null;
  tradeKwargsForReview = null;
  tradeReviewedContext = null;
  tradeApprovalNotice = null;
}

function resetNoWalletUiState(): void {
  activeTab = "home";
  setupMode = "welcome";
  overlay = null;
  settingsPage = null;
  generatedMnemonic = null;
  phraseUncovered = false;
  revealedSecret = null;
  setPhraseUnsaved(false);
  localStorage.removeItem(CONNECTING_KEY);
  networkDraft = null;
  balancesLoading = false;
  balanceGeneration++;
  selectedAsset = null;
  assetMetadataGeneration++;
  showReceive = false;
  managingAssets = false;
  activeApprovalId = null;
  renamingAccountIndex = null;
  contacts = [];
  contactsLoaded = false;
  transactionFlashGeneration++;
  dexAvailabilityStatus = "unknown";
  dexAvailabilityNetworkKey = null;
  dexAvailabilityError = null;
  dexAvailabilityProbe = null;
  tradeSnapshot = null;
  tradeSnapshotLoading = false;
  tradeSnapshotError = null;
  tradeSnapshotNetworkKey = null;
  resetSendState();
  resetTradeForm();
  resetActivityState();
  activityStateKey = null;
  activityRequestId++;
  activityPollGeneration++;
}

function dexNetworkKey(state: PopupRuntimeState): string {
  return [
    state.activeNetworkId ?? "network",
    state.resolvedChainId ?? state.chainId ?? state.configuredChainId ?? "",
    state.rpcUrl
  ].join("|");
}

function resetDexAvailabilityForNetwork(state: PopupRuntimeState): void {
  const networkKey = dexNetworkKey(state);
  if (dexAvailabilityNetworkKey !== networkKey) {
    dexAvailabilityNetworkKey = networkKey;
    dexAvailabilityStatus = "unknown";
    dexAvailabilityError = null;
    dexAvailabilityProbe = null;
    tradeSnapshot = null;
    tradeSnapshotNetworkKey = null;
    tradeSnapshotError = null;
    tradeSnapshotLoading = false;
    resetTradeForm();
  }
}

async function ensureDexAvailability(state: PopupRuntimeState): Promise<void> {
  const networkKey = dexNetworkKey(state);
  resetDexAvailabilityForNetwork(state);
  if (
    dexAvailabilityStatus === "available" ||
    dexAvailabilityStatus === "checking"
  ) {
    return dexAvailabilityProbe ?? undefined;
  }

  const cached = await loadDexAvailability(networkKey).catch(() => null);
  if (cached?.contract === DEX_ROUTER) {
    dexAvailabilityStatus = "available";
    dexAvailabilityError = null;
    renderKeepingInput();
    return;
  }

  dexAvailabilityStatus = "checking";
  dexAvailabilityError = null;
  dexAvailabilityProbe = (async () => {
    try {
      const snapshot = await sendRuntimeMessage<WalletDexSnapshotRuntimeResult>({
        type: "wallet_get_dex_snapshot"
      });
      if (dexAvailabilityNetworkKey !== networkKey) {
        return;
      }
      if (snapshot.available) {
        dexAvailabilityStatus = "available";
        dexAvailabilityError = null;
        tradeSnapshot = snapshot;
        tradeSnapshotNetworkKey = networkKey;
        await saveDexAvailability({
          networkKey,
          contract: DEX_ROUTER,
          checkedAt: new Date().toISOString()
        });
      } else {
        dexAvailabilityStatus = "unavailable";
        dexAvailabilityError = snapshot.reason ?? "DEX is not deployed on this network.";
      }
    } catch (error) {
      if (dexAvailabilityNetworkKey !== networkKey) {
        return;
      }
      dexAvailabilityStatus = "unavailable";
      dexAvailabilityError = formatError(error);
    } finally {
      if (dexAvailabilityNetworkKey === networkKey) {
        dexAvailabilityProbe = null;
        renderKeepingInput();
      }
    }
  })();
  renderKeepingInput();
  return dexAvailabilityProbe;
}

async function loadTradeSnapshot(
  state: PopupRuntimeState,
  options: { force?: boolean } = {}
): Promise<void> {
  const networkKey = dexNetworkKey(state);
  resetDexAvailabilityForNetwork(state);
  if (tradeSnapshotLoading && !options.force) {
    return;
  }
  if (
    !options.force &&
    tradeSnapshot &&
    tradeSnapshotNetworkKey === networkKey
  ) {
    return;
  }

  tradeSnapshotLoading = true;
  tradeSnapshotError = null;
  renderKeepingInput();
  try {
    const snapshot = await sendRuntimeMessage<WalletDexSnapshotRuntimeResult>({
      type: "wallet_get_dex_snapshot"
    });
    if (dexAvailabilityNetworkKey !== networkKey) {
      return;
    }
    captureTradeFormState();
    const wantsAll = isMax(tradeFromToken, tradeAmount);
    tradeSnapshot = snapshot;
    tradeSnapshotNetworkKey = networkKey;
    if (wantsAll) tradeMax();
    tradeSnapshotError = snapshot.available
      ? null
      : snapshot.reason ?? "DEX is not deployed on this network.";
    dexAvailabilityStatus = snapshot.available ? "available" : "unavailable";
    dexAvailabilityError = tradeSnapshotError;
    if (snapshot.available) {
      await saveDexAvailability({
        networkKey,
        contract: DEX_ROUTER,
        checkedAt: new Date().toISOString()
      });
    }
  } catch (error) {
    tradeSnapshotError = formatError(error);
  } finally {
    if (dexAvailabilityNetworkKey === networkKey) {
      tradeSnapshotLoading = false;
      renderKeepingInput();
    }
  }
}

function captureSendFormState(): void {
  const c = root.querySelector<HTMLInputElement>("#send-contract");
  const f = root.querySelector<HTMLSelectElement>("#send-function");
  const s = root.querySelector<HTMLInputElement>("#send-chi");
  if (c) sendContract = c.value.trim();
  if (f) sendFunction = f.value;
  if (s) sendManualChi = s.value.trim();
  for (const arg of sendArgs) {
    const row = root.querySelector<HTMLElement>(
      `[data-arg-id="${arg.id}"]`
    );
    if (!row) continue;
    const n = row.querySelector<HTMLInputElement>(".arg-name");
    const v = row.querySelector<HTMLInputElement>(".arg-value");
    const t = row.querySelector<HTMLSelectElement>(".arg-type");
    if (n) arg.name = n.value.trim();
    if (v) arg.value = v.value;
    if (t) arg.type = t.value as RuntimeArgType;
  }
}

function captureSimpleSendFormState(): void {
  const tokenSelect = root.querySelector<HTMLSelectElement>("#simple-token");
  const toInput = root.querySelector<HTMLInputElement>("#simple-to");
  const amtInput = root.querySelector<HTMLInputElement>("#simple-amount");
  if (tokenSelect) simpleToken = tokenSelect.value;
  if (toInput) simpleTo = toInput.value.trim();
  if (amtInput) simpleAmount = amtInput.value.trim();
}

function sendArgsFromMethod(method: ContractMethod): TxArg[] {
  return method.arguments.map((a) => {
    const t = argTypeOf(a.type);
    return {
      id: String(++argIdCounter),
      name: a.name,
      value: "",
      type: t,
      fixed: true,
      typeFixed: t !== "Any"
    };
  });
}

function syncSendArgsForSelectedFunction(): void {
  const method = contractMethods.find((m) => m.name === sendFunction);
  if (!method) {
    sendArgs = [];
    return;
  }
  if (sendArgs.length === 0) {
    sendArgs = sendArgsFromMethod(method);
  }
}

async function loadContractMethodsForSend(
  contractName: string,
  state: PopupRuntimeState
): Promise<void> {
  const nextContract = contractName.trim();
  if (
    !nextContract ||
    (nextContract === contractMethodsFor &&
      (contractMethodsLoading || contractMethods.length > 0 || contractMethodsError))
  ) {
    return;
  }

  sendContract = nextContract;
  contractMethodsFor = nextContract;
  contractMethods = [];
  contractMethodsLoading = true;
  contractMethodsError = null;
  if (!sendFunction) {
    sendArgs = [];
  }
  renderKeepingInput();

  try {
    const methods = await sendRuntimeMessage<ContractMethod[]>({
      type: "wallet_get_contract_methods",
      contract: nextContract
    });
    if (contractMethodsFor !== nextContract || sendContract !== nextContract) {
      return;
    }
    contractMethods = methods;
    if (!contractMethods.some((method) => method.name === sendFunction)) {
      sendFunction = "";
      sendArgs = [];
    } else {
      syncSendArgsForSelectedFunction();
    }
    contractMethodsLoading = false;
    if (contractMethods.length === 0) {
      contractMethodsError = "No transaction functions found for this contract.";
    }
  } catch (error) {
    if (contractMethodsFor !== nextContract || sendContract !== nextContract) {
      return;
    }
    contractMethodsLoading = false;
    contractMethodsError = formatError(error);
    contractMethods = [];
  }
  if (contractMethodsFor === nextContract) {
    renderKeepingInput();
  }
}

/* ── Utilities ─────────────────────────────────────────────── */

function activePresetAllowsInsecureHttp(state: PopupRuntimeState): boolean {
  return (
    state.networkPresets.find((preset) => preset.id === state.activeNetworkId)
      ?.allowInsecureHttp === true
  );
}

function ensureBalanceWatchClient(state: PopupRuntimeState): XianClient | null {
  if (!state.dashboardUrl) {
    balanceWatchClient = null;
    balanceWatchClientKey = null;
    return null;
  }
  try {
    assertRpcTransportAllowed(state.rpcUrl, activePresetAllowsInsecureHttp(state));
  } catch {
    balanceWatchClient = null;
    balanceWatchClientKey = null;
    return null;
  }
  const nextKey = `${state.rpcUrl}|${state.dashboardUrl}`;
  if (!balanceWatchClient || balanceWatchClientKey !== nextKey) {
    balanceWatchClient = new XianClient({
      vmProfile: "xian_vm_v2",
      rpcUrl: state.rpcUrl,
      dashboardUrl: state.dashboardUrl
    });
    balanceWatchClientKey = nextKey;
  }
  return balanceWatchClient;
}

async function clearBalanceSubscriptions(): Promise<void> {
  const subscriptions = [...balanceSubscriptions.values()];
  balanceSubscriptions.clear();
  await Promise.all(
    subscriptions.map((subscription) =>
      subscription.unsubscribe().catch(() => undefined)
    )
  );
}

function applyVisibleBalanceUpdate(contract: string, value: unknown): void {
  if (!currentState) {
    return;
  }
  const normalized = normalizeLiveBalance(value);
  currentState.assetBalances[contract] = normalized;
  currentState.detectedAssets = currentState.detectedAssets.map((asset) =>
    asset.contract === contract ? { ...asset, balance: normalized } : asset
  );
  renderPassiveWalletDataUpdate();
}

/** Balances arrive while the user types: only pages that show them are redrawn, with the input kept. */
function renderPassiveWalletDataUpdate(): void {
  const shown = activeTab === "home" || openStepPage() !== null ||
    (activeTab === "send" && sendMode === "simple" && sendStep === "draft");
  if (currentState && shown && !root.querySelector(".dragging")) {
    renderKeepingInput();
  }
}

async function syncBalanceSubscriptions(): Promise<void> {
  const state = currentState;
  if (!state?.unlocked || !state.publicKey || !state.dashboardUrl) {
    await clearBalanceSubscriptions();
    return;
  }

  const client = ensureBalanceWatchClient(state);
  if (!client) {
    await clearBalanceSubscriptions();
    return;
  }

  const desired = new Map<string, string>();
  for (const contract of visibleAssetContracts(state)) {
    desired.set(balanceStateKey(contract, state.publicKey), contract);
  }

  for (const [key, subscription] of [...balanceSubscriptions.entries()]) {
    if (desired.has(key)) {
      continue;
    }
    balanceSubscriptions.delete(key);
    void subscription.unsubscribe();
  }

  for (const [key, contract] of desired.entries()) {
    if (balanceSubscriptions.has(key)) {
      continue;
    }
    try {
      const subscription = client.watch.state(key, (message) => {
        if (message.key === key) {
          applyVisibleBalanceUpdate(contract, message.value);
        }
      });
      balanceSubscriptions.set(key, subscription);
    } catch {
      return;
    }
  }
}

function popupSessionExpired(state: PopupRuntimeState): boolean {
  if (!state.unlocked) {
    return false;
  }
  const expiresAt = state.sessionExpiresAt;
  return (
    typeof expiresAt === "number" &&
    Number.isFinite(expiresAt) &&
    expiresAt < Number.MAX_SAFE_INTEGER &&
    expiresAt <= Date.now()
  );
}

async function reconcileLockedState(): Promise<boolean> {
  if (currentState?.hasWallet && !currentState.unlocked) {
    return true;
  }
  if (lockStateCheck) {
    return lockStateCheck;
  }

  const check = (async () => {
    try {
      const state = await sendRuntimeMessage<PopupRuntimeState>({
        type: "wallet_get_popup_state"
      });
      if (currentState && !currentState.hasWallet && state.hasWallet) {
        return false;
      }
      if (!state.unlocked) {
        await applyPopupState(state);
        return true;
      }
      if (
        currentState?.publicKey &&
        currentState.publicKey === state.publicKey
      ) {
        currentState.sessionExpiresAt = state.sessionExpiresAt;
      }
    } catch {
      // A failed lock-state probe should not be treated as a locked wallet.
    }
    return false;
  })();

  lockStateCheck = check;
  try {
    return await check;
  } finally {
    if (lockStateCheck === check) {
      lockStateCheck = null;
    }
  }
}

function applyReceiptStateWrites(execution: unknown): void {
  if (
    !currentState ||
    execution == null ||
    typeof execution !== "object" ||
    !Array.isArray((execution as { state?: unknown[] }).state)
  ) {
    return;
  }

  const writes = (execution as { state: Array<{ key?: unknown; value?: unknown }> }).state;
  const address = currentState.publicKey;
  if (!address) {
    return;
  }

  for (const write of writes) {
    if (typeof write?.key !== "string") {
      continue;
    }
    const suffix = `.balances:${address}`;
    if (!write.key.endsWith(suffix)) {
      continue;
    }
    const contract = write.key.slice(0, write.key.length - suffix.length);
    if (contract) {
      applyVisibleBalanceUpdate(contract, write.value);
    }
  }
}

/* ── Flash ─────────────────────────────────────────────────── */

function flashIconSvg(icon: FlashIcon | undefined, tone: FlashTone): string {
  const resolved = icon ?? tone;
  switch (resolved) {
    case "success":
      return ICONS.checkCircle;
    case "danger":
      return ICONS.xCircle;
    case "warning":
      return ICONS.alertTriangle;
    case "info":
      return ICONS.zap;
    case "none":
      return "";
  }
}

function renderToast(): void {
  if (!flash) {
    toastRoot.innerHTML = "";
    return;
  }
  const icon = flashIconSvg(flash.icon, flash.tone);
  const action = flash.action
    ? `<a class="flash-action" href="${escapeAttribute(flash.action.href)}" target="_blank" rel="noopener" title="${escapeAttribute(flash.action.title ?? flash.action.href)}">${escapeHtml(flash.action.label)}${ICONS.externalLink}</a>`
    : "";
  const html = `
    <div class="flash-toast flash-${flash.tone}" role="status">
      ${icon ? `<span class="flash-icon" aria-hidden="true">${icon}</span>` : ""}
      <span class="flash-content">
        <span class="flash-message">${escapeHtml(flash.message)}</span>
        ${flash.detail ? `<span class="flash-detail">${escapeHtml(flash.detail)}</span>` : ""}
        ${action}
      </span>
    </div>
  `;
  if (toastRoot.innerHTML !== html) {
    toastRoot.innerHTML = html;
  }
}

let flashTimer: ReturnType<typeof setTimeout> | null = null;

function setFlash(
  message: string,
  tone: FlashTone = "info",
  options: Omit<FlashMessage, "message" | "tone"> = {}
): void {
  flash = { message, tone, ...options };
  renderToast();
  if (flashTimer) {
    clearTimeout(flashTimer);
  }
  const durationMs = options.durationMs ?? (options.action ? 6000 : 3000);
  if (durationMs <= 0) {
    flashTimer = null;
    return;
  }
  flashTimer = setTimeout(() => {
    flash = null;
    flashTimer = null;
    renderToast();
  }, durationMs);
}

function clearFlash(): void {
  flash = null;
  renderToast();
  if (flashTimer) {
    clearTimeout(flashTimer);
    flashTimer = null;
  }
}

function transactionExplorerUrl(
  state: PopupRuntimeState,
  txHash: string | null | undefined
): string | null {
  const trimmedHash = txHash?.trim();
  const dashboardUrl = state.dashboardUrl?.trim();
  if (!trimmedHash || !dashboardUrl) {
    return null;
  }

  try {
    const parsed = new URL(dashboardUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
  } catch {
    return null;
  }

  return `${dashboardUrl.replace(/\/+$/, "")}/explorer/tx/${encodeURIComponent(trimmedHash)}`;
}

function transactionFlashAction(
  state: PopupRuntimeState,
  txHash: string | null | undefined
): FlashMessage["action"] | undefined {
  const href = transactionExplorerUrl(state, txHash);
  if (!href || !txHash) {
    return undefined;
  }
  return {
    label: "View transaction",
    href,
    title: txHash
  };
}

function setTransactionFlash(
  state: PopupRuntimeState,
  message: string,
  tone: FlashTone,
  txHash: string | null | undefined,
  options: {
    detail?: string;
    icon?: FlashIcon;
    durationMs?: number;
  } = {}
): void {
  setFlash(message, tone, {
    ...options,
    action: transactionFlashAction(state, txHash),
    detail: options.detail ?? (txHash ? truncateHash(txHash) : undefined),
    durationMs: options.durationMs ?? 6000
  });
}

function scheduleTransactionStatusFlash(
  state: PopupRuntimeState,
  result: SendTransactionResult,
  generation: number,
  delayMs: number,
  labels: TransactionFlashLabels = {}
): void {
  const status = transactionFinalStatus(result, labels);
  window.setTimeout(() => {
    if (generation !== transactionFlashGeneration) {
      return;
    }
    setTransactionFlash(state, status.message, status.tone, result.txHash, {
      icon: status.icon,
      detail: status.detail
    });
  }, delayMs);
}

function showSubmittedTransactionFlash(
  state: PopupRuntimeState,
  result: SendTransactionResult,
  labels: TransactionFlashLabels = {}
): {
  generation: number;
  sentFlashShown: boolean;
} {
  const txHash =
    typeof result.txHash === "string" && result.txHash.trim()
      ? result.txHash
      : null;
  const generation = ++transactionFlashGeneration;
  const sentFlashShown = result.submitted === true;
  if (sentFlashShown) {
    setTransactionFlash(state, labels.sent ?? "Transaction sent.", "info", txHash, {
      icon: "info"
    });
  }
  return { generation, sentFlashShown };
}

/**
 * Run an async action and surface any failure as a danger flash toast,
 * then re-render. Collapses the repeated try/catch pattern at call sites.
 */
async function withErrorFlash<T>(action: () => Promise<T>): Promise<T | undefined> {
  try {
    return await action();
  } catch (error) {
    setFlash(formatError(error), "danger");
    renderKeepingInput();
    return undefined;
  }
}

/* ── State setters ─────────────────────────────────────────── */

function setActiveTab(tab: PopupTab): void {
  if (activeTab === "send" && tab !== "send") cancelSendReview();
  activeTab = tab;
  overlay = null;
  selectedAsset = null;
  showReceive = false;
  managingAssets = false;
  settingsPage = null;
  closeStepPages();
  networkDraft = null;
  activeApprovalId = null;
  revealedSecret = null;
  selectedTxHash = null;
  if (tab === "activity" && currentState?.publicKey) {
    if (activityStateKey !== activityKey(currentState, currentState.publicKey)) {
      resetActivityState();
    }
    void fetchActivityTxs(currentState.publicKey);
  }
  if (currentState) {
    render(currentState);
  }
}

function draftFromPreset(
  preset: PopupState["networkPresets"][number]
): NetworkDraft {
  return {
    id: preset.builtin ? undefined : preset.id,
    name: preset.name,
    chainId: preset.chainId ?? "",
    rpcUrl: preset.rpcUrl,
    dashboardUrl: preset.dashboardUrl ?? "",
    dollarToken: preset.dollarToken ?? "",
    allowInsecureHttp: preset.allowInsecureHttp === true,
    makeActive: true
  };
}

function defaultNetworkDraft(state: PopupRuntimeState): NetworkDraft {
  return {
    name: "",
    chainId: "",
    rpcUrl: state.rpcUrl,
    dashboardUrl: state.dashboardUrl ?? "",
    dollarToken: "",
    allowInsecureHttp: false,
    makeActive: true
  };
}

/* ── Refresh ───────────────────────────────────────────────── */

async function refresh(nextFlash?: FlashMessage | null): Promise<void> {
  if (nextFlash) {
    const { message, tone, ...options } = nextFlash;
    setFlash(message, tone, options);
  } else if (nextFlash === null) {
    clearFlash();
  }
  const state = await sendRuntimeMessage<PopupRuntimeState>({
    type: "wallet_get_popup_state"
  });
  await applyPopupState(state);
}

async function removeWalletAndApplyState(shellMode: WalletShellMode): Promise<void> {
  const removedState = await sendRuntimeMessage<PopupState>({
    type: "wallet_remove"
  });
  setFlash("Wallet removed.");
  await applyPopupState({
    ...removedState,
    shellMode
  });
}

async function applyPopupState(state: PopupRuntimeState): Promise<void> {
  const contextChanged = popupSigningContextChanged(currentState, state);
  if (contextChanged) {
    accountProfile = null;
    upgrade = null;
    stakeToFetch = null;
    showReceive = false;
    resetSendState();
    resetTradeForm();
  }
  const nextActivityKey =
    state.unlocked && state.publicKey ? activityKey(state, state.publicKey) : null;
  const activityContextChanged =
    activeTab === "activity" &&
    nextActivityKey != null &&
    activityStateKey !== nextActivityKey;
  if (activityContextChanged) {
    resetActivityState();
  }
  // The state comes without balances. What is known stays until they are read again: a page may be in the middle of a step.
  const readBefore = currentState?.unlocked === true && !contextChanged && currentState.publicKey === state.publicKey;
  if (readBefore) {
    state.assetBalances = currentState!.assetBalances;
  }
  currentState = state;
  if (state.unlocked && !contactsLoaded) {
    contacts = await sendRuntimeMessage<Contact[]>({ type: "contacts_get" });
    contactsLoaded = true;
  }

  if (!state.hasWallet) {
    resetNoWalletUiState();
  }
  if (!state.unlocked) {
    balanceGeneration++;
    closeStepPages();
    overlay = null;
    settingsPage = null;
    networkDraft = null;
    generatedMnemonic = null;
    phraseUncovered = false;
    revealedSecret = null;
    resetSendState();
    resetActivityState();
    contactsLoaded = false;
    contacts = [];
  }

  // The placeholder has another height, so it only stands in for the first answer.
  balancesLoading =
    state.unlocked &&
    (balancesLoading || !readBefore) &&
    (state.watchedAssets.length > 0 ||
      visibleDetectedAssets(state).length > 0);
  if (contextChanged) {
    closeStepPages();
    render(state);
    void openStepPage()?.open();
  } else {
    renderKeepingInput(state);
  }
  if (activityContextChanged && state.publicKey) {
    void fetchActivityTxs(state.publicKey);
  }
  void syncBalanceSubscriptions();
  void refreshDetectedAssets();
  void refreshBalances();
  void refreshAccountProfile();
  void refreshUpgrade();
  void refreshStakeToFetch();
}

const MAX_AUTO_LOCK_REFRESH_DELAY_MS = 2_147_483_647;

function scheduleAutoLockRefresh(state: PopupRuntimeState | null): void {
  if (autoLockRefreshTimer) {
    clearTimeout(autoLockRefreshTimer);
    autoLockRefreshTimer = null;
  }

  const expiresAt = state?.unlocked ? state.sessionExpiresAt : undefined;
  if (
    typeof expiresAt !== "number" ||
    !Number.isFinite(expiresAt) ||
    expiresAt >= Number.MAX_SAFE_INTEGER
  ) {
    return;
  }

  const delay = expiresAt - Date.now();
  if (delay > MAX_AUTO_LOCK_REFRESH_DELAY_MS) {
    return;
  }

  autoLockRefreshTimer = setTimeout(() => {
    autoLockRefreshTimer = null;
    void refresh(null);
  }, Math.max(0, delay + 50));
}

async function refreshDetectedAssets(): Promise<void> {
  if (!currentState?.unlocked) {
    if (currentState) {
      currentState.detectedAssets = [];
    }
    await clearBalanceSubscriptions();
    return;
  }
  if (await reconcileLockedState()) {
    return;
  }

  try {
    const detectedAssets = await sendRuntimeMessage<WalletDetectedAsset[]>({
      type: "wallet_get_detected_assets"
    });
    if (await reconcileLockedState()) {
      return;
    }
    if (!currentState) {
      return;
    }
    currentState.detectedAssets = detectedAssets;
    for (const asset of detectedAssets) {
      if (
        asset.balance != null &&
        currentState.assetBalances[asset.contract] == null
      ) {
        currentState.assetBalances[asset.contract] = asset.balance;
      }
    }
    renderPassiveWalletDataUpdate();
    void syncBalanceSubscriptions();
  } catch {
    if (currentState) {
      currentState.detectedAssets = [];
      renderPassiveWalletDataUpdate();
    }
  }
}

/** Catches what the dashboard cannot tell: there may be none, and a lost connection misses transfers. */
const READ_BALANCES_EVERY_MS = 30_000;

async function refreshBalances(): Promise<void> {
  if (
    !currentState?.unlocked ||
    (currentState.watchedAssets.length === 0 &&
      visibleDetectedAssets(currentState).length === 0)
  ) {
    balancesLoading = false;
    return;
  }
  if (await reconcileLockedState()) {
    balancesLoading = false;
    return;
  }
  void refreshXianPrice();
  const gen = ++balanceGeneration;
  const shown = () => JSON.stringify(
    [balancesLoading, currentState?.assetBalances, currentState?.assetNetworkStates],
    (key, value) => key === "lastCheckedAt" ? undefined : value
  );
  const before = shown();
  try {
    const snapshot = await sendRuntimeMessage<WalletAssetBalanceRuntimeResult>({
      type: "wallet_get_asset_balances"
    });
    if (gen !== balanceGeneration) {
      return;
    }
    if (await reconcileLockedState()) {
      balancesLoading = false;
      return;
    }
    if (currentState) {
      currentState.assetBalances = snapshot.balances;
      currentState.assetNetworkStates = snapshot.assetNetworkStates;
    }
  } catch {
    if (gen !== balanceGeneration) {
      return;
    }
  }
  balancesLoading = false;
  // Drawing the page for nothing could swallow a click or the focus.
  if (shown() !== before) renderPassiveWalletDataUpdate();
}

/** Where the account in use stands on its way to new keys; null until the network answered. */
let upgrade: WalletUpgrade | null = null;
let upgradeTimer: ReturnType<typeof setTimeout> | undefined;
/** The page "Protect your account" and the network change it, and this page may stay open. */
const UPGRADE_REFRESH_MS = 5_000;

async function refreshUpgrade(): Promise<void> {
  const key = openAccountKey();
  clearTimeout(upgradeTimer);
  if (!key || currentState?.addressUnchecked) {
    // The network confirms the address, or gives one, as soon as it can be reached.
    if (currentState?.addressUnchecked || currentState?.missingAddress === ACCOUNT_TEXT.waiting) upgradeTimer = setTimeout(() => void refresh(null), UPGRADE_REFRESH_MS);
    return;
  }
  const next = await sendRuntimeMessage<WalletUpgrade>({ type: "wallet_get_upgrade" }).catch(() => upgrade);
  if (openAccountKey() !== key) return;
  if (JSON.stringify(next) !== JSON.stringify(upgrade)) {
    upgrade = next;
    renderPassiveWalletDataUpdate();
  }
  clearTimeout(upgradeTimer);
  if (!upgrade || upgradeNotice(upgrade)) upgradeTimer = setTimeout(() => void refreshUpgrade(), UPGRADE_REFRESH_MS);
}

/** Stake that is free and not in the wallet yet. The second transaction is easily forgotten. */
let stakeToFetch: string | null = null;

async function refreshStakeToFetch(): Promise<void> {
  const key = openAccountKey();
  if (!key) return;
  const next = await sendRuntimeMessage<string | null>({ type: "wallet_get_stake_to_fetch" }).catch(() => stakeToFetch);
  if (openAccountKey() !== key || next === stakeToFetch) return;
  stakeToFetch = next;
  renderPassiveWalletDataUpdate();
}

/** What one XIAN costs, and on which network in which currency; null could not be loaded. */
let xianPrice: { key: string; price: number | null } | null = null;

function priceKey(): string {
  const preset = currentState?.networkPresets.find(({ id }) => id === currentState?.activeNetworkId);
  return JSON.stringify([preset?.id, preset?.rpcUrl, preset?.dollarToken, loadCurrency().currency]);
}

async function loadXianPrice(): Promise<void> {
  const key = priceKey();
  const price = await sendRuntimeMessage<number>({ type: "wallet_get_xian_price", currency: loadCurrency().currency });
  if (priceKey() === key) xianPrice = { key, price };
}

/** Follows the price while the user wants to see it. Without one, the balance goes back to XIAN. */
async function refreshXianPrice(): Promise<void> {
  if (!loadCurrency().shown) return;
  const key = priceKey();
  const before = JSON.stringify(xianPrice);
  await loadXianPrice().catch(() => {
    if (priceKey() === key) xianPrice = { key, price: null };
  });
  if (JSON.stringify(xianPrice) !== before) renderPassiveWalletDataUpdate();
}

/** The balance in the user's currency while they want to see it so; null shows XIAN. */
function fiatBalance(balance: string | null): string | null {
  const { currency, shown } = loadCurrency();
  if (!shown) return null;
  if (xianPrice?.key !== priceKey()) return "…";
  return xianPrice.price === null ? null : `≈ ${formatFiat(balance, xianPrice.price, currency)}`;
}

/** The name and picture of the account in use, as far as the network knows them. */
let accountProfile: NamedAccount | null = null;

async function refreshAccountProfile(): Promise<void> {
  const key = openAccountKey();
  if (!key) return;
  const profile = await sendRuntimeMessage<NamedAccount | null>({
    type: "wallet_lookup_account",
    text: currentState!.publicKey!
  }).catch(() => null);
  if (openAccountKey() !== key || shownProfile(profile) === shownProfile(accountProfile)) return;
  accountProfile = profile;
  renderPassiveWalletDataUpdate();
}

/** The unlocked account on its network; null while the wallet is locked. */
function openAccountKey(): string | null {
  return currentState?.unlocked && currentState.publicKey ? activityKey(currentState, currentState.publicKey) : null;
}

/** An account without a name looks the same as one that was not looked up. */
function shownProfile(profile: NamedAccount | null): string {
  return [profile?.name, profile?.image].join("\n");
}

type TokenMetadata = Omit<Extract<AssetMetadata, { status: "loaded" }>, "status">;

async function fetchAssetMetadata(contract: string): Promise<void> {
  const generation = ++assetMetadataGeneration;
  const metadata = await sendRuntimeMessage<TokenMetadata>({ type: "wallet_get_token_metadata", contract }).then(
    (loaded): AssetMetadata => ({ status: "loaded", ...loaded }),
    (): AssetMetadata => ({ status: "unavailable" })
  );
  if (generation === assetMetadataGeneration) {
    assetMetadata = metadata;
    renderKeepingInput();
  }
}

async function addTokenToWallet(
  contract: string,
  options: { confirmedInactive?: boolean } = {}
): Promise<void> {
  let metadata: TokenMetadata | null = null;
  try {
    metadata = await sendRuntimeMessage<TokenMetadata>({ type: "wallet_get_token_metadata", contract });
    if (!metadata.name && !metadata.symbol) {
      setFlash(`No token found at ${contract}.`, "danger");
      return;
    }
  } catch (error) {
    if (!isMissingContractError(error)) {
      throw error;
    }
    if (!options.confirmedInactive) {
      openOverlay({ kind: "inactiveToken", contract });
      return;
    }
  }

  await sendRuntimeMessage<PopupState>({
    type: "wallet_track_asset",
    asset: {
      contract,
      name: metadata?.name ?? undefined,
      symbol: metadata?.symbol ?? undefined,
      icon: metadata?.logoSvg ?? metadata?.logoUrl ?? undefined
    }
  });
  setFlash(
    metadata?.symbol
      ? `Added ${metadata.symbol}.`
      : options.confirmedInactive
        ? `Added ${contract} as inactive.`
        : `Added ${contract}.`,
    "success"
  );
  overlay = null;
  const field = root.querySelector<HTMLInputElement>("#add-token-input");
  if (field) {
    field.value = "";
  }
  await refresh(null);
}

/* ── Names and staking ─────────────────────────────────────── */

const pageHost = {
  request: sendRuntimeMessage,
  state: () => currentState!,
  unlocked: async () => !(await reconcileLockedState()),
  draw: () => {
    if (openStepPage()) renderKeepingInput();
  },
  say: (message: string) => setFlash(message, "warning"),
  fail: async (error: unknown) => {
    if (!(await reconcileLockedState())) setFlash(formatError(error), "danger");
  },
  announce: (result: SendTransactionResult, labels: TransactionFlashLabels) => {
    const { generation, sentFlashShown } = showSubmittedTransactionFlash(currentState!, result, labels);
    scheduleTransactionStatusFlash(currentState!, result, generation, sentFlashShown ? 1600 : 0, labels);
  },
  changed: () => void refresh()
};

const names = new NamesPage({
  ...pageHost,
  remembered: async () => loadRememberedNames(openAccountKey()!),
  remember: async (name) => rememberName(openAccountKey()!, name)
});

const staking = new StakingPage(pageHost);

/** The settings page that leads through steps, if one is open. */
function openStepPage(): NamesPage | StakingPage | null {
  switch (settingsPage) {
    case "names":
      return names;
    case "staking":
      return staking;
    default:
      return null;
  }
}

function closeStepPages(): void {
  names.close();
  staking.close();
}

const NAMES_DEPTH: Record<NamesStep["at"], number> = { list: 1, name: 2, offer: 3, pictures: 3, review: 4, sending: 5 };
const STAKING_DEPTH: Record<StakingStep["at"], number> = { list: 1, choose: 2, validator: 3, amount: 4, allow: 5, review: 6, sending: 7 };

/* ── Overlays ──────────────────────────────────────────────── */

/** What lies over the page: at most one dialog or picker at a time. */
type Overlay =
  | { kind: "accounts" }
  | { kind: "sendToken" }
  | { kind: "contacts" }
  | { kind: "tradeToken"; side: TradeTokenSide }
  | { kind: "recipient"; recipient: string }
  | { kind: "inactiveToken"; contract: string }
  | { kind: "contact"; name: string; address: string }
  | { kind: "deleteContact"; id: string }
  | { kind: "deleteAccount"; index: number }
  | { kind: "deleteNetwork"; id: string }
  | { kind: "removeAsset"; contract: string }
  | { kind: "broadTrust"; approvalId: string }
  | { kind: "app"; origin: string }
  | { kind: "disconnectAll" }
  | { kind: "removeLocked" };

let overlay: Overlay | null = null;
let showAllApps = false;

function openOverlay(next: Overlay): void {
  overlay = next;
  renderKeepingInput();
}

function closeOverlay(): void {
  overlay = null;
  renderKeepingInput();
}

function renderTokenChoices(
  tokens: Array<{ contract: string; symbol: string; name?: string | null; icon?: string | null; tracked: boolean }>,
  selected: string,
  attribute: string
): string {
  return renderGroup(
    tokens
      .map((token) =>
        renderRow({
          title: token.symbol,
          note: assetSubline(token),
          leadHtml: renderTokenIcon(token),
          endHtml: token.contract === selected ? `<span class="row-check">${ICONS.check}</span>` : "",
          attributes: { [attribute]: token.contract, "aria-pressed": String(token.contract === selected) }
        })
      )
      .join("")
  );
}

function renderSendTokenSheet(state: PopupRuntimeState): string {
  const tokens = visibleWatchedAssets(state).map((asset) => ({ ...asset, symbol: assetSymbol(asset), tracked: true }));
  return renderSheet({
    id: "send-token-title",
    title: "Asset to send",
    bodyHtml: renderTokenChoices(tokens, simpleToken, "data-pick-token"),
    close: {}
  });
}

function renderTradeTokenSheet(state: PopupRuntimeState, side: TradeTokenSide): string {
  const [selected, other] = side === "from" ? [tradeFromToken, tradeToToken] : [tradeToToken, tradeFromToken];
  const tracked = new Set(state.watchedAssets.map((asset) => asset.contract));
  const tokens = sortedDexTokens(tradeSnapshot)
    .filter((token) => token.contract !== other)
    .map((token) => ({
      contract: token.contract,
      name: token.name,
      symbol: tokenSymbol(token),
      icon: token.logoSvg ?? token.logoUrl,
      tracked: tracked.has(token.contract)
    }));
  return renderSheet({
    id: "trade-token-title",
    title: side === "from" ? "Pay with" : "Receive",
    bodyHtml: tokens.length > 0
      ? renderTokenChoices(tokens, selected, `data-pick-trade-${side}`)
      : renderEmpty(ICONS.layers, "No tokens", "There is nothing to trade on this network yet."),
    close: {}
  });
}

function renderContactSheet(): string {
  const rows = contacts.map((contact) =>
    renderRow({
      title: contact.name,
      note: truncateHash(contact.address, 8, 6),
      noteMono: true,
      leadHtml: renderAccountSeal(contact.address),
      attributes: { "data-pick-contact": contact.address }
    })
  );
  const manage = renderRow({
    title: contacts.length > 0 ? "Manage contacts" : "Add a contact",
    leadHtml: rowIcon(contacts.length > 0 ? ICONS.pencil : ICONS.plus),
    attributes: { "data-settings-page": "contacts" }
  });
  return renderSheet({
    id: "contacts-title",
    title: "Contacts",
    bodyHtml: (rows.length > 0 ? renderGroup(rows.join("")) : "") + renderGroup(manage),
    close: {}
  });
}

const CANCEL = { label: "Cancel", className: "secondary", attributes: {} };

function renderOverlay(state: PopupRuntimeState, open: Overlay): string {
  switch (open.kind) {
    case "accounts":
      return renderAccountsSheet(state, accountProfile);
    case "app":
      return renderAppSheet(state, open.origin);
    case "disconnectAll":
      return renderDialog({
        id: "disconnect-all-title",
        title: APPS_TEXT.disconnectAllTitle,
        copy: APPS_TEXT.disconnectAllNote,
        actions: [CANCEL, { label: APPS_TEXT.disconnectAll, className: "danger", attributes: { "data-disconnect-all": true } }]
      });
    case "sendToken":
      return renderSendTokenSheet(state);
    case "tradeToken":
      return renderTradeTokenSheet(state, open.side);
    case "contacts":
      return renderContactSheet();
    case "recipient":
      return renderDialog({
        id: "recipient-confirm-title",
        title: "Check the recipient",
        copy: xianName(open.recipient)
          ? "Nobody on this network has this name. What you send there may be lost."
          : "This is neither a Xian address nor a contract name. What you send there may be lost.",
        value: open.recipient,
        actions: [
          CANCEL,
          { label: "Send anyway", className: "danger", attributes: { "data-confirm-unrecognized-recipient": true } }
        ]
      });
    case "inactiveToken":
      return renderDialog({
        id: "token-unavailable-title",
        title: "Token not found",
        copy: `There is no such contract on ${state.activeNetworkName ?? "the current network"}. You can add it anyway and it stays inactive until it exists.`,
        value: open.contract,
        actions: [CANCEL, { label: "Add inactive", attributes: { "data-confirm-unavailable-token": true } }]
      });
    case "contact":
      return renderDialog({
        id: "contact-confirm-title",
        title: "Save this address?",
        copy: "It does not look like a Xian address, which has 64 hexadecimal characters.",
        value: open.address,
        actions: [CANCEL, { label: "Save anyway", attributes: { "data-confirm-contact": true } }]
      });
    case "deleteContact":
      return renderDialog({
        id: "contact-delete-title",
        title: "Remove contact?",
        copy: "Only the saved name goes. The address and your transactions are not affected.",
        value: contacts.find((contact) => contact.id === open.id)?.name,
        actions: [CANCEL, { label: "Remove", className: "danger", attributes: { "data-confirm-delete-contact": open.id } }]
      });
    case "deleteAccount":
      return renderDialog({
        id: "account-delete-title",
        title: "Remove account?",
        copy: "Your recovery phrase can bring this account back. If it came from a file or you changed its keys, only that file and its password do.",
        value: state.accounts.find((account) => account.index === open.index)?.name,
        actions: [CANCEL, { label: "Remove", className: "danger", attributes: { "data-confirm-delete-account": open.index } }]
      });
    case "deleteNetwork":
      return renderDialog({
        id: "network-delete-title",
        title: "Delete network?",
        copy: "This removes the saved connection. Your accounts are not affected.",
        value: state.networkPresets.find((preset) => preset.id === open.id)?.name,
        actions: [CANCEL, { label: "Delete", className: "danger", attributes: { "data-confirm-delete-network": open.id } }]
      });
    case "removeAsset":
      return renderDialog({
        id: "asset-remove-title",
        title: "Remove from wallet?",
        copy: "The asset leaves your list. Your balance stays on the network and you can add it again.",
        value: open.contract,
        actions: [CANCEL, { label: "Remove", className: "danger", attributes: { "data-confirm-remove-selected-asset": open.contract } }]
      });
    case "broadTrust": {
      const approval = state.pendingApprovals.find((item) => item.id === open.approvalId);
      return approval ? renderBroadTrustDialog(approval) : "";
    }
    case "removeLocked":
      return "";
  }
}

/* ── Render dispatch ───────────────────────────────────────── */

let lastView: View | null = null;
let lastTab: PopupTab = "home";
let lastOverlay: Overlay["kind"] | null = null;
let lastBalance: string | null = null;
/** Where each page was left, to return to it. */
const scrollByView = new Map<string, number>();

function homeView(): View {
  if (selectedAsset) return { key: `asset:${selectedAsset}`, depth: managingAssets ? 2 : 1 };
  if (showReceive) return { key: "receive", depth: 1 };
  return managingAssets ? { key: "assets", depth: 1 } : { key: "home", depth: 0 };
}

const SEND_DEPTH: Record<SendStep, number> = { draft: 1, review: 3, sending: 4 };
const TRADE_DEPTH: Record<TradeStep, number> = { form: 1, review: 2, approving: 3, swapping: 3 };

function settingsView(): View {
  if (!settingsPage) return { key: "settings", depth: 0 };
  if (settingsPage === "names") return { key: `settings:names:${names.step.at}`, depth: NAMES_DEPTH[names.step.at] };
  if (settingsPage === "staking") return { key: `settings:staking:${staking.step.at}`, depth: STAKING_DEPTH[staking.step.at] };
  return networkDraft ? { key: "settings:network", depth: 2 } : { key: `settings:${settingsPage}`, depth: 1 };
}

function currentView(): View {
  if (activeApprovalId) {
    return { key: `approval:${activeApprovalId}`, depth: 1 };
  }
  switch (activeTab) {
    case "home":
      return homeView();
    case "send":
      return sendStep === "draft"
        ? { key: `send:${sendMode}`, depth: sendMode === "simple" ? 1 : 2 }
        : { key: `send:${sendStep}`, depth: SEND_DEPTH[sendStep] };
    case "trade":
      return { key: `trade:${tradeStep}`, depth: TRADE_DEPTH[tradeStep] };
    case "activity":
      return selectedTxHash ? { key: `tx:${selectedTxHash}`, depth: 1 } : { key: "activity", depth: 0 };
    case "apps":
      return { key: "apps", depth: 0 };
    case "security":
      return settingsView();
  }
}

function walletContent(): HTMLElement | null {
  return root.querySelector<HTMLElement>(".wallet-content");
}

function restoreScroll(): void {
  const content = walletContent();
  if (content && lastView) {
    content.scrollTop = scrollByView.get(lastView.key) ?? 0;
  }
}

function render(state: PopupRuntimeState | null): void {
  if (state?.hasWallet && popupSessionExpired(state)) {
    void reconcileLockedState();
  }
  if (lastView) {
    scrollByView.set(lastView.key, walletContent()?.scrollTop ?? 0);
  }

  if (state?.hasWallet && state.unlocked && !generatedMnemonic && !asksForNetwork(state)) {
    renderUnlocked(state);
  } else {
    lastView = null;
    renderOutside(state);
  }
  renderToast();
  scheduleAutoLockRefresh(state);
}

/** Draws the page again without losing what the user typed into it. */
function renderKeepingInput(state = currentState): void {
  if (press) {
    press.redraw = true;
    return;
  }
  const restore = keepForm(root);
  render(state);
  restore();
  // Details that are open again make the page long enough to scroll to where it was.
  restoreScroll();
}

/** A held button. The page keeps its elements until it is released: a new one under the pointer gets no click. */
let press: { redraw: boolean } | null = null;

function watchPress(): void {
  const release = (): void => {
    const redraw = press?.redraw;
    press = null;
    // The click comes first.
    if (redraw) setTimeout(() => renderKeepingInput());
  };
  window.addEventListener("pointerdown", (event) => { if (event.button === 0) press = { redraw: false }; }, true);
  // A menu or another window can take the release.
  for (const type of ["pointerup", "pointercancel", "contextmenu", "blur"]) window.addEventListener(type, release, true);
}

/** The pages without the wallet's frame: first run, the new phrase, the lock. */
function renderOutside(state: PopupRuntimeState | null): void {
  if (!state?.hasWallet) {
    renderSetup(state);
  } else if (!state.unlocked) {
    renderLocked(state);
  } else if (generatedMnemonic) {
    root.innerHTML = renderPhraseScreen(generatedMnemonic, phraseUncovered);
    bindPhraseScreen();
  } else {
    root.innerHTML = renderConnectScreen(ownNetwork(state));
    bindConnectScreen();
  }
}

/** The network in use, if the holder added it. */
function ownNetwork({ networkPresets, activeNetworkId }: PopupRuntimeState) {
  return networkPresets.find(({ id, builtin }) => id === activeNetworkId && !builtin);
}

function asksForNetwork({ networkStatus }: PopupRuntimeState): boolean {
  const waiting = localStorage.getItem(CONNECTING_KEY);
  if (waiting === null) return false;
  if (networkStatus !== "ready") return true;
  localStorage.removeItem(CONNECTING_KEY);
  showNextStep = waiting === RESTORED;
  return false;
}

function renderSetup(state: PopupRuntimeState | null): void {
  root.innerHTML =
    setupMode === "welcome"
      ? renderWelcome()
      : setupMode === "import"
        ? renderImportChoices()
        : renderSetupForm(setupMode, setupMode === "create" && accountFileWaits());
  bindSetupEvents();
}

function renderLocked(state: PopupRuntimeState): void {
  root.innerHTML = renderLockScreen({
    address: state.publicKey ?? "",
    banner: popupStateBanner(state),
    confirmRemoval: overlay?.kind === "removeLocked"
  });

  root.querySelector<HTMLFormElement>("#unlock-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    void unlock();
  });
  onClick("[data-lock-remove-wallet]", () => openOverlay({ kind: "removeLocked" }));
  onClick("[data-lock-confirm-remove]", () => {
    void withErrorFlash(() => removeWalletAndApplyState(state.shellMode));
  });
}

async function unlock(): Promise<void> {
  const field = root.querySelector<HTMLInputElement>("#unlock-password")!;
  try {
    await sendRuntimeMessage<PopupState>({ type: "wallet_unlock", password: field.value.trim() });
  } catch {
    setFlash("That password is not right.", "danger");
    field.select();
    field.classList.remove("is-wrong");
    void field.offsetWidth;
    field.classList.add("is-wrong");
    return;
  }
  activeTab = "home";
  await refresh(null);
}

/* ═══════════════════════════════════════════════════════════
   UNLOCKED – WALLET SHELL
   ═══════════════════════════════════════════════════════════ */

function renderUnlocked(state: PopupRuntimeState): void {
  resetDexAvailabilityForNetwork(state);
  if (activeTab === "home" && dexAvailabilityStatus === "unknown") {
    void ensureDexAvailability(state);
  }

  // Drawing a page may correct the state it is drawn from (an asset or request that is gone).
  const page = renderTabPanel(state);
  const view = currentView();
  const enter = enterDirection(lastView, view);
  const overlayHtml = overlay ? renderOverlay(state, overlay) : "";
  const overlayKind = overlay?.kind ?? null;

  root.innerHTML = `
    <div class="wallet-app" ${overlayHtml ? "inert" : ""}>
      ${renderHeader(state, accountProfile)}
      <div class="wallet-content" ${enter ? `data-enter="${enter}"` : ""}>${page}</div>
      ${view.depth === 0 ? renderNav(activeTab, lastTab) : ""}
    </div>
    <div class="overlay" ${overlayKind !== lastOverlay ? "data-enter" : ""}>${overlayHtml}</div>
  `;

  if (enter === "forward" || enter === "fade") {
    scrollByView.set(view.key, 0);
  }
  lastView = view;
  restoreScroll();
  if (overlayHtml && overlayKind !== lastOverlay) {
    root.querySelector<HTMLElement>("[role=dialog] .rows button, [role=dialog] button")?.focus();
  }
  lastTab = view.depth === 0 ? activeTab : lastTab;
  lastOverlay = overlayKind;
  bindUnlockedEvents(state);
}

function renderTabPanel(state: PopupRuntimeState): string {
  const approval = state.pendingApprovals.find((item) => item.id === activeApprovalId);
  if (approval) {
    return `${renderPageHeader("Request", { "data-close-approval": true })}${renderApproval(approval)}`;
  }
  activeApprovalId = null;
  switch (activeTab) {
    case "home":
      return renderHomeTab(state);
    case "send":
      return renderNotReady("Send", { "data-back-home": true }, state, upgrade) ?? renderSendTab(state);
    case "trade":
      return renderNotReady("Swap", { "data-back-home": true }, state, upgrade) ?? renderTradeTab(state);
    case "activity":
      return renderActivityTab(state);
    case "apps":
      return renderApps(state, { showAll: showAllApps });
    case "security":
      return renderSettings(state);
  }
}

function renderHomeTab(state: PopupRuntimeState): string {
  const asset = selectedAsset ? findDisplayedAsset(state, selectedAsset) : null;
  if (asset) {
    return renderAssetDetail({
      state,
      asset,
      tracked: state.watchedAssets.some((item) => item.contract === asset.contract),
      balancesLoading,
      metadata: assetMetadata
    });
  }
  selectedAsset = null;
  if (showReceive) {
    return renderNotReady("Receive", { "data-close-receive": true }, state, null) ?? renderReceive(state.publicKey ?? "", accountProfile, addressNote(state));
  }
  if (managingAssets) {
    return renderManageAssets(state);
  }
  const nextStep = showNextStep ? renderNextStep(upgrade) : null;
  if (nextStep) return nextStep;
  const balance = state.assetBalances.currency ?? null;
  const balanceChanged = lastBalance !== null && balance !== null && balance !== lastBalance;
  lastBalance = balance;
  return renderHome({
    state,
    balancesLoading,
    balanceChanged,
    phraseUnsaved: state.hasRecoveryPhrase && isPhraseUnsaved(),
    accountFileWaits: accountFileWaits(),
    stakeToFetch,
    upgrade,
    profile: accountProfile,
    currency: loadCurrency().currency,
    fiat: fiatBalance(balance),
    swap: { status: dexAvailabilityStatus, reason: dexAvailabilityError }
  });
}

/** An image that does not load leaves the letter behind it. */
function bindImageFallbacks(): void {
  for (const image of root.querySelectorAll<HTMLImageElement>("[data-token-icon-image], [data-app-favicon], [data-avatar-image]")) {
    const settle = () => {
      image.parentElement?.classList.toggle("is-loaded", image.naturalWidth > 0);
    };
    image.addEventListener("load", settle);
    image.addEventListener("error", settle);
    if (image.complete) {
      settle();
    }
  }
}

async function loadBackupFileIntoTextarea(
  fileInput: HTMLInputElement,
  textareaSelector: string
): Promise<void> {
  const file = fileInput.files?.[0];
  if (!file) {
    return;
  }

  const text = await file.text();
  if (leadAccountFile(text)) return;
  parseWalletBackupJson(text);
  const textarea = root.querySelector<HTMLTextAreaElement>(textareaSelector);
  if (!textarea) {
    throw new Error("Backup import field is not available.");
  }
  textarea.value = text.trim();
  setFlash(`Loaded ${file.name}.`, "success");
}

function bindBackupFileChooser(inputSelector: string, textareaSelector: string): void {
  root
    .querySelector<HTMLInputElement>(inputSelector)
    ?.addEventListener("change", (event) => {
      const input = event.currentTarget;
      if (!(input instanceof HTMLInputElement)) {
        return;
      }
      void withErrorFlash(async () => {
        try {
          await loadBackupFileIntoTextarea(input, textareaSelector);
        } catch (error) {
          input.value = "";
          throw error;
        }
      });
    });
}

/* ═══════════════════════════════════════════════════════════
   ACTIVITY TAB
   ═══════════════════════════════════════════════════════════ */

let activityTxs: ActivityTx[] = [];
let activityLoading = false;
let activityError: string | null = null;
let activityNotice: string | null = null;
let activityStateKey: string | null = null;
let activityRequestId = 0;
let activityPollGeneration = 0;
const ACTIVITY_TX_POLL_DELAYS_MS = [0, 750, 2_000, 5_000, 10_000];

async function loadLocalActivityForKey(networkKey: string): Promise<ActivityTx[]> {
  try {
    return (await loadLocalActivityTxs(networkKey)) as ActivityTx[];
  } catch {
    return [];
  }
}

function normalizeActivityPayload(value: unknown): ActivityTx[] {
  if (Array.isArray(value)) {
    return value as ActivityTx[];
  }
  if (value && typeof value === "object") {
    const items = (value as { items?: unknown }).items;
    return Array.isArray(items) ? (items as ActivityTx[]) : [];
  }
  return [];
}

async function readJsonBodyOrNull(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text.trim()) {
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function decodeActivityValue(value: unknown): ActivityTx[] {
  if (typeof value !== "string" || !value.trim()) {
    return [];
  }
  let decoded = "";
  try {
    decoded = atob(value);
  } catch {
    return [];
  }
  if (!decoded.trim()) {
    return [];
  }
  try {
    return normalizeActivityPayload(JSON.parse(decoded));
  } catch {
    return [];
  }
}

async function loadActivityTxsFromRpc(
  rpcUrl: string,
  address: string,
  allowInsecureHttp: boolean
): Promise<ActivityTx[]> {
  assertRpcTransportAllowed(rpcUrl, allowInsecureHttp);
  const resp = await fetch(
    `${rpcUrl}/abci_query?path=%22/txs_by_sender/${address}/limit=50/offset=0%22`
  );
  if (!resp.ok) {
    throw new Error("Activity is unavailable on this network.");
  }
  const data = await readJsonBodyOrNull(resp);
  return decodeActivityValue(
    (data as { result?: { response?: { value?: unknown } } } | null)
      ?.result?.response?.value
  );
}

function resetActivityState(): void {
  activityTxs = [];
  activityError = null;
  activityNotice = null;
  activityLoading = false;
  selectedTxHash = null;
}

function isCurrentActivityRequest(requestId: number, networkKey: string): boolean {
  const state = currentState;
  return requestId === activityRequestId && !!state?.publicKey && activityKey(state, state.publicKey) === networkKey;
}

async function fetchActivityTxs(
  address: string,
  options: { showLoading?: boolean } = {}
): Promise<void> {
  const state = currentState;
  if (!state) {
    return;
  }
  const requestKey = activityKey(state, address);
  const requestId = ++activityRequestId;
  activityStateKey = requestKey;
  const showLoading = options.showLoading ?? true;
  if (showLoading) {
    activityLoading = true;
  }
  activityError = null;
  if (showLoading) {
    renderKeepingInput();
  }
  const localTxs = await loadLocalActivityForKey(requestKey);
  try {
    const txs = await loadActivityTxsFromRpc(
      state.rpcUrl,
      address,
      activePresetAllowsInsecureHttp(state)
    );
    if (!isCurrentActivityRequest(requestId, requestKey)) {
      return;
    }
    activityTxs = mergeActivityTxs(txs, localTxs);
    activityNotice = activityTxs.some(isLocalUnindexedTx)
      ? "Recent submissions are shown from this device until indexed history catches up."
      : null;
  } catch {
    if (!isCurrentActivityRequest(requestId, requestKey)) {
      return;
    }
    activityTxs = localTxs;
    if (localTxs.length > 0) {
      activityError = null;
      activityNotice = "Showing saved submissions only. Indexed history is unavailable on this network.";
    } else {
      activityError = "Activity is unavailable on this network.";
      activityNotice = null;
    }
  }
  activityLoading = false;
  renderKeepingInput();
}

function refreshActivityAfterTransaction(
  expectedKey: string,
  txHash: string
): void {
  const generation = ++activityPollGeneration;

  const poll = (attempt: number) => {
    const delay = ACTIVITY_TX_POLL_DELAYS_MS[attempt];
    if (delay == null) {
      return;
    }
    window.setTimeout(() => {
      void (async () => {
        const state = currentState;
        if (
          generation !== activityPollGeneration ||
          !state?.publicKey ||
          activityKey(state, state.publicKey) !== expectedKey
        ) {
          return;
        }

        await fetchActivityTxs(state.publicKey, {
          showLoading: activeTab === "activity" && attempt === 0
        });

        if (hasIndexedActivityTx(activityTxs, txHash)) {
          return;
        }
        poll(attempt + 1);
      })();
    }, delay);
  };

  poll(0);
}

function isWalletActivityChangedMessage(
  message: unknown
): message is WalletActivityChangedRuntimeMessage {
  return (
    typeof message === "object" &&
    message !== null &&
    (message as { type?: unknown }).type === "wallet_activity_changed"
  );
}

function handleWalletActivityChanged(message: WalletActivityChangedRuntimeMessage): void {
  const state = currentState;
  if (!state?.publicKey || activityKey(state, state.publicKey) !== message.networkKey) {
    return;
  }

  applyReceiptStateWrites(message.execution);
  void refresh(null);
  void openStepPage()?.load();

  refreshActivityAfterTransaction(message.networkKey, message.txHash);
}

let selectedTxHash: string | null = null;

function renderActivityTab(state: PopupRuntimeState): string {
  const expectedHash = selectedTxHash && normalizedActivityTxHash(selectedTxHash);
  const selected = expectedHash
    ? activityTxs.find((tx) => normalizedActivityTxHash(tx.tx_hash) === expectedHash)
    : undefined;
  if (selected) {
    return renderTxDetail(selected, state.dashboardUrl);
  }
  selectedTxHash = null;
  return `<div class="page"><h1 class="tab-title">Activity</h1>${renderActivityBody()}</div>`;
}

function renderActivityBody(): string {
  const retry = `<button type="button" class="button small secondary" data-retry-activity>Try again</button>`;
  if (activityLoading) {
    return `<div class="rows is-loading" role="status" aria-label="Loading transactions">${`<div class="row"><span class="skeleton row-icon"></span><span class="skeleton">Loading transactions</span></div>`.repeat(4)}</div>`;
  }
  if (activityTxs.length === 0) {
    return activityError
      ? renderEmpty(ICONS.alertTriangle, "Activity could not be loaded", activityError, retry)
      : renderEmpty(ICONS.clock, "Nothing here yet", "Transactions you sign on this network show up here.");
  }
  const notice = activityNotice
    ? `<div class="banner banner-warning banner-action"><span>${escapeHtml(activityNotice)}</span>${retry}</div>`
    : "";
  return notice + renderActivityList(activityTxs);
}

/* ═══════════════════════════════════════════════════════════
   SEND TAB
   ═══════════════════════════════════════════════════════════ */

function renderSendTab(state: PopupRuntimeState): string {
  switch (sendStep) {
    case "draft":
      return sendMode === "simple" ? renderSimpleSend(state) : renderSendDraft();
    case "review":
      return renderSendReview(state);
    case "sending":
      return renderWorking("Sending transaction");
  }
}

/** While the wallet signs and waits for the network. */
function renderWorking(label: string): string {
  return `<div class="working" role="status">${renderSeal("seal-lg is-working")}<p>${escapeHtml(label)}…</p></div>`;
}

function renderTokenButton(
  token: { contract: string; symbol: string; icon?: string | null; tracked: boolean } | null,
  attribute: string
): string {
  return `
    <button type="button" class="token-button" ${attribute} aria-haspopup="dialog">
      ${token ? renderTokenIcon({ ...token, size: 24 }) : ""}
      <span>${escapeHtml(token?.symbol ?? "Select")}</span>
      ${ICONS.chevronDown}
    </button>
  `;
}

function renderSimpleSend(state: PopupRuntimeState): string {
  const tokens = visibleWatchedAssets(state);
  if (!tokens.some((asset) => asset.contract === simpleToken)) {
    simpleToken = tokens.find((asset) => asset.contract === "currency")?.contract ?? tokens[0]?.contract ?? "currency";
  }
  const asset = state.watchedAssets.find((item) => item.contract === simpleToken) ?? { contract: simpleToken };
  const symbol = assetSymbol(asset);
  const available = state.assetBalances[simpleToken];

  return `
    <div class="page">
      ${renderPageHeader("Send", { "data-back-home": true })}
      <label>
        Recipient
        <span class="field-with-button">
          <input id="simple-to" class="mono" value="${escapeAttribute(simpleTo)}" placeholder="Name or address" autocomplete="off" autocapitalize="off" spellcheck="false" />
          ${renderIconButton("Contacts", ICONS.contacts, { "data-toggle-contacts": true })}
        </span>
      </label>
      <div class="amount-panel">
        <div class="amount-panel-line">
          <input id="simple-amount" class="amount-input" type="text" inputmode="decimal" autocomplete="off" value="${escapeAttribute(simpleAmount)}" placeholder="0" aria-label="Amount" />
          ${renderTokenButton({ ...asset, symbol, tracked: true }, "data-toggle-token-picker")}
          <input type="hidden" id="simple-token" value="${escapeAttribute(simpleToken)}" />
        </div>
        <div class="amount-panel-line muted">
          <span>Available: ${balancesLoading ? "…" : escapeHtml(formatKnownBalance(available, asset.decimals, symbol))}</span>
          ${available == null ? "" : `<button type="button" class="text-button" data-max-amount title="Use the whole balance">Max</button>`}
        </div>
      </div>
      ${renderGroup(
        (simpleToken === "currency"
          ? renderRow({
              title: "Send privately",
              note: "To an invoice from the recipient",
              tag: "a",
              leadHtml: rowIcon(ICONS.veil),
              endHtml: ICONS.externalLink,
              attributes: { href: "private-payments.html#send" }
            })
          : "") +
          renderRow({
            title: "Contract call",
            note: "Any function with your own arguments",
            leadHtml: rowIcon(ICONS.sliders),
            endHtml: ICONS.chevronRight,
            attributes: { "data-switch-advanced": true }
          }),
        "Other ways to send"
      )}
      <footer class="page-actions">
        <button type="button" class="button" data-review-simple ${simpleReviewLoading ? "disabled" : ""}>
          ${simpleReviewLoading ? `<span class="spinner"></span> Estimating the fee` : "Review"}
        </button>
      </footer>
    </div>
  `;
}

function latestSendState(state: PopupRuntimeState): PopupRuntimeState {
  return currentState?.unlocked ? currentState : state;
}

function transferAmount(state: PopupRuntimeState): RuntimeNumeric | null {
  simpleTo = normalizeXianRecipient(simpleTo);
  const amount = parseRuntimeNumberInput(simpleAmount);
  if (!simpleTo) {
    setFlash("Enter a name or an address.", "warning");
  } else if (/^xmi1:/i.test(simpleTo)) {
    setFlash(simpleToken === "currency"
      ? "This is a private XIAN invoice. Choose Send privately to pay it."
      : "This invoice is for native XIAN. Select XIAN to send privately.", "warning");
  } else if (amount == null || !isPositiveRuntimeAmount(amount)) {
    setFlash(amountHint(simpleAmount), "warning");
  } else {
    return amount;
  }
  render(state);
  return null;
}

async function transferRecipient(
  requestId: number, state: PopupRuntimeState, confirmedUnrecognized?: boolean
): Promise<NamedAccount | null> {
  const typed = simpleTo;
  const recipient = await sendRuntimeMessage<NamedAccount | null>({ type: "wallet_lookup_account", text: typed })
    ?? { account: typed, name: null, image: null };
  if (requestId !== sendReviewRequestId) return null;
  if (recipient.account === state.publicKey) {
    setFlash("You can't send tokens to your own address.", "warning");
  } else if (!confirmedUnrecognized && !isRecognizedXianRecipient(recipient.account)) {
    overlay = { kind: "recipient", recipient: typed };
  } else {
    return recipient;
  }
  simpleReviewLoading = false;
  render(latestSendState(state));
  return null;
}

function estimateTransfer(state: PopupRuntimeState, to: string, amount: RuntimeNumeric) {
  const contract = simpleToken;
  return estimateSpend({
    balance: contract === NATIVE_TOKEN_CONTRACT ? state.assetBalances[NATIVE_TOKEN_CONTRACT] : null,
    amount: runtimeNumericText(amount),
    estimate: (value) => sendRuntimeMessage<{ estimated: number; supply: number }>({
      type: "wallet_estimate_transaction",
      contract,
      function: "transfer",
      kwargs: { to, amount: parseRuntimeNumberInput(value) }
    }),
    chiRate: sendRuntimeMessage<number | null>({ type: "wallet_get_chi_rate" })
  });
}

function beginSendReview() {
  const requestId = ++sendReviewRequestId;
  return {
    requestId,
    cancelled: async () => (await reconcileLockedState()) || requestId !== sendReviewRequestId
  };
}

function transferTimeout(requestId: number, state: PopupRuntimeState) {
  return setTimeout(() => {
    if (requestId !== sendReviewRequestId) return;
    cancelSendReview();
    setFlash("Estimation timed out. Try again.", "warning");
    render(state);
  }, 15000);
}

async function reviewSimpleSend(
  state: PopupRuntimeState,
  options: { confirmedUnrecognized?: boolean } = {}
): Promise<void> {
  if (simpleReviewLoading) return;
  const review = beginSendReview();
  if (await review.cancelled()) return;
  const activeState = latestSendState(state);
  const amount = transferAmount(activeState);
  if (amount === null) return;
  simpleReviewLoading = true;
  clearFlash();
  render(activeState);

  const timeout = transferTimeout(review.requestId, activeState);
  try {
    await prepareTransfer(review, activeState, amount, options);
  } catch (error) {
    if (await review.cancelled()) return;
    simpleReviewLoading = false;
    setFlash(formatError(error), "danger");
    render(latestSendState(activeState));
  } finally {
    clearTimeout(timeout);
  }
}

async function prepareTransfer(
  review: ReturnType<typeof beginSendReview>, state: PopupRuntimeState, amount: RuntimeNumeric,
  options: { confirmedUnrecognized?: boolean }
): Promise<void> {
  const recipient = await transferRecipient(review.requestId, state, options.confirmedUnrecognized);
  if (!recipient || review.requestId !== sendReviewRequestId) return;
  const spend = await estimateTransfer(state, recipient.account, amount);
  if (await review.cancelled()) return;
  simpleReviewLoading = false;
  if (spend.shortfall) return reviewShortfall(state, spend.shortfall, options);
  sendContract = simpleToken;
  sendFunction = "transfer";
  sendReviewedContext = signingContextForPopup(state);
  sendEstimateMode = true;
  simpleRecipient = recipient;
  sendParsedKwargs = { to: recipient.account, amount };
  sendEstimate = spend.estimate;
  sendChiRate = spend.chiRate;
  sendStep = "review";
  render(latestSendState(state));
}

function reviewShortfall(
  state: PopupRuntimeState, shortfall: NativeSpendShortfall,
  options: { confirmedUnrecognized?: boolean }
): Promise<void> | void {
  if (shortfall.max !== "0" && isMax(simpleToken, simpleAmount)) {
    simpleAmount = shortfall.max;
    return reviewSimpleSend(state, options);
  }
  setFlash(nativeShortfallMessage(shortfall), "warning");
  render(latestSendState(state));
}

function renderArgValueInput(arg: TxArg): string {
  const field = `id="arg-value-${escapeAttribute(arg.id)}" class="arg-value"`;
  switch (arg.type) {
    case "bool":
      return `<select ${field}><option value="true" ${arg.value === "true" ? "selected" : ""}>true</option><option value="false" ${arg.value !== "true" ? "selected" : ""}>false</option></select>`;
    case "datetime":
      return `<input type="datetime-local" ${field} value="${escapeAttribute(arg.value)}" />`;
    case "timedelta":
      return `<input type="number" ${field} value="${escapeAttribute(arg.value)}" placeholder="seconds" />`;
    case "decimal":
      return `<input ${field} data-decimal value="${escapeAttribute(arg.value)}" placeholder="value" />`;
    case "dict":
      return `<input ${field} value="${escapeAttribute(arg.value)}" placeholder='{"key": "value"}' />`;
    case "list":
      return `<input ${field} value="${escapeAttribute(arg.value)}" placeholder='[1, 2, 3]' />`;
    default:
      return `<input ${field} value="${escapeAttribute(arg.value)}" placeholder="value" />`;
  }
}

const ARG_TYPE_OPTIONS: RuntimeArgType[] = [
  "str",
  "int",
  "decimal",
  "bool",
  "dict",
  "list",
  "datetime",
  "timedelta",
  "Any"
];

function renderArgRow(arg: TxArg): string {
  const typeOptions = ARG_TYPE_OPTIONS.map(
    (type) =>
      `<option value="${type}" ${arg.type === type ? "selected" : ""}>${type === "datetime" ? "datetime (UTC)" : type}</option>`
  ).join("");
  return `
    <div class="arg-row" data-arg-id="${escapeAttribute(arg.id)}">
      <input type="hidden" class="arg-name" value="${escapeAttribute(arg.name)}" />
      <span class="arg-label">${escapeHtml(arg.name)}</span>
      <select id="arg-type-${escapeAttribute(arg.id)}" class="arg-type" aria-label="Type of ${escapeAttribute(arg.name)}" ${arg.typeFixed ? "disabled" : ""}>${typeOptions}</select>
      ${renderArgValueInput(arg)}
    </div>
  `;
}

function functionPlaceholder(): string {
  if (contractMethodsLoading) return "Loading…";
  if (!sendContract) return "Enter a contract first";
  return contractMethods.length > 0 ? "Select a function" : "No functions found";
}

function renderFunctionSelect(): string {
  const names = contractMethods.length > 0 ? contractMethods.map((method) => method.name) : [sendFunction].filter(Boolean);
  return `
    <label>
      Function
      <select id="send-function" ${!sendContract || contractMethodsLoading ? "disabled" : ""}>
        <option value="">${functionPlaceholder()}</option>
        ${names.map((name) => `<option value="${escapeAttribute(name)}" ${name === sendFunction ? "selected" : ""}>${escapeHtml(name)}</option>`).join("")}
      </select>
    </label>
    ${contractMethodsError && !contractMethodsLoading ? `<p class="hint danger-text">${escapeHtml(contractMethodsError)}</p>` : ""}
  `;
}

function renderChiMode(mode: "estimate" | "manual", label: string): string {
  const selected = sendEstimateMode === (mode === "estimate");
  return `
    <label class="check">
      <input type="radio" name="chi-mode" value="${mode}" ${selected ? "checked" : ""} data-chi-mode="${mode}" />
      <span>${label}</span>
    </label>
  `;
}

function renderSendDraft(): string {
  return `
    <div class="page" data-contract-draft>
      ${renderPageHeader("Contract call", { "data-switch-simple": true })}
      <label>
        Contract
        <input id="send-contract" class="mono" value="${escapeAttribute(sendContract)}" placeholder="e.g. currency" autocomplete="off" autocapitalize="off" spellcheck="false" />
      </label>
      ${renderFunctionSelect()}
      ${sendFunction
        ? renderCard("Arguments", sendArgs.length > 0 ? sendArgs.map(renderArgRow).join("") : `<p class="muted">This function takes none.</p>`)
        : ""}
      <section class="s-card stack">
        <h2 class="s-card-title">Fee limit</h2>
        ${renderChiMode("estimate", "Estimate it")}
        ${renderChiMode("manual", "Set the chi myself")}
        ${sendEstimateMode
          ? ""
          : `<label>Chi limit <input id="send-chi" type="number" min="1" value="${escapeAttribute(sendManualChi)}" placeholder="Checked against a simulation on review" /></label>
             <p class="hint">Half of the chi you set but do not use is charged.</p>`}
      </section>
      <footer class="page-actions">
        <button type="button" class="button" data-review-tx>Review</button>
      </footer>
    </div>
  `;
}

/** What a transfer does, in one glance, above the exact call that does it. */
function renderTransferStatement(state: PopupRuntimeState): string {
  const { to, amount } = sendParsedKwargs ?? {};
  if (sendFunction !== "transfer" || typeof to !== "string" || amount === undefined) {
    return "";
  }
  const asset = state.watchedAssets.find((item) => item.contract === sendContract) ?? { contract: sendContract };
  const contact = contacts.find((item) => item.address.toLowerCase() === to.toLowerCase());
  const known = simpleRecipient?.account === to ? simpleRecipient : null;
  // A web picture would show its server who is about to pay; one from the chain does not.
  const image = known?.image?.startsWith("data:") ? known.image : null;
  const names = [...new Set([contact?.name, known?.name].filter(Boolean))].join(" · ");
  return `
    <div class="statement">
      ${renderTokenIcon({ ...asset, symbol: assetSymbol(asset), tracked: true, size: 44 })}
      <strong>${escapeHtml(formatTxArgValue(amount))} ${escapeHtml(assetSymbol(asset))}</strong>
      <span class="statement-recipient muted">to ${names ? `${renderAccountSeal(to, image)}<strong>${escapeHtml(names)}</strong>` : "this address"}</span>
      ${renderAddress(to)}
    </div>
  `;
}

function renderSendReview(state: PopupRuntimeState): string {
  const entries = Object.entries(sendParsedKwargs ?? {});
  const chi = sendEstimate?.estimated ?? reviewedManualChi;
  return `
    <div class="page">
      ${renderPageHeader("Review", { "data-edit-tx": true })}
      ${renderTransferStatement(state)}
      ${renderCard(
        "Transaction summary",
        `
          ${renderSummaryRow("Contract", sendContract)}
          ${renderSummaryRow("Function", sendFunction)}
          <div class="s-section-label">Arguments</div>
          ${entries.length > 0
            ? entries.map(([key, entry]) => renderSummaryRow(key, formatTxArgValue(entry), { monospace: true })).join("")
            : `<p class="muted">No arguments</p>`}
        `
      )}
      ${renderFeeCard(formatChiWithXianCost(chi, sendChiRate) ?? "Not provided")}
      ${sendEstimate || reviewedManualChi === null
        ? ""
        : renderUnusedChiBanner({ supplied: reviewedManualChi, estimate: sendManualEstimate, chiRate: sendChiRate })}
      <footer class="page-actions">
        <button type="button" class="button secondary" data-edit-tx>Edit</button>
        <button type="button" class="button sign" data-send-tx>Send transaction</button>
      </footer>
    </div>
  `;
}

/* ═══════════════════════════════════════════════════════════
   TRADE TAB
   ═══════════════════════════════════════════════════════════ */

function formatTradeNumber(value: number | string, maxDecimals = 6): string {
  if (typeof value === "string") return formatBalance(value, 18);
  if (!Number.isFinite(value)) return "0";
  if (value === 0) return "0";
  const abs = Math.abs(value);
  const decimals =
    abs >= 1000
      ? Math.min(2, maxDecimals)
      : abs >= 1
        ? Math.min(4, maxDecimals)
        : abs >= 0.0001
          ? Math.min(6, maxDecimals)
          : Math.min(8, maxDecimals);
  return formatNumber(value, {
    maximumFractionDigits: decimals,
    minimumFractionDigits: 0
  });
}

function formatTradePercent(value: number, decimals = 2): string {
  if (!Number.isFinite(value)) return "—";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(decimals)}%`;
}

function formatBps(bps: number): string {
  return `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : 2)}%`;
}

function normalizeTradeSelection(): void {
  const tokens = sortedDexTokens(tradeSnapshot);
  if (tokens.length === 0) {
    return;
  }
  if (!tokens.some((token) => token.contract === tradeFromToken)) {
    tradeFromToken =
      tokens.find((token) => token.contract === "currency")?.contract ??
      tokens[0]!.contract;
  }
  if (
    !tradeToToken ||
    tradeToToken === tradeFromToken ||
    !tokens.some((token) => token.contract === tradeToToken)
  ) {
    tradeToToken =
      tokens.find((token) => token.contract !== tradeFromToken)?.contract ?? "";
  }
}

function currentTradeQuote(): {
  quote: DexQuote | null;
  error: string | null;
} {
  if (!tradeSnapshot?.available) {
    return { quote: null, error: null };
  }
  const amount = runtimeFixedFromString(tradeAmount);
  if (!amount || amount.__fixed__ === "0") {
    return { quote: null, error: amountError(tradeAmount) };
  }
  if (!tradeFromToken || !tradeToToken) {
    return { quote: null, error: "Select both tokens." };
  }
  if (tradeFromToken === tradeToToken) {
    return { quote: null, error: "Tokens must differ." };
  }
  const quote = buildDexQuote(
    tradeSnapshot,
    tradeFromToken,
    tradeToToken,
    amount.__fixed__
  );
  return quote
    ? { quote, error: null }
    : { quote: null, error: "No pool swaps this amount between these tokens." };
}

function renderTradeRoute(quote: DexQuote): string {
  const contracts = [quote.hops[0]?.fromToken, ...quote.hops.map((hop) => hop.toToken)].filter(
    (contract): contract is string => Boolean(contract)
  );
  const steps = contracts.map(
    (contract) =>
      `<span title="${escapeAttribute(contract)}">${escapeHtml(tokenSymbol(tokenByContract(tradeSnapshot, contract)) || contract.slice(0, 6))}</span>`
  );
  return `
    <div class="s-row">
      <span class="s-row-key">Route</span>
      <span class="s-row-val trade-route">${steps.join(ICONS.chevronRight)}</span>
    </div>
  `;
}

function priceImpactTone(percent: number): string | undefined {
  if (percent >= 5) return "danger";
  return percent >= 1.5 ? "warning" : undefined;
}

function renderTradeQuoteSummary(snapshot: WalletDexSnapshotRuntimeResult, quote: DexQuote): string {
  const from = tokenSymbol(tokenByContract(snapshot, tradeFromToken));
  const to = tokenSymbol(tokenByContract(snapshot, tradeToToken));
  const impact = Number(quote.priceImpact) * 100;
  const blocked = blockedIntermediateToken(snapshot, quote);
  const notices = [
    useSupportingFeeRoute(snapshot, quote) &&
      `<div class="banner banner-warning">One of these tokens takes a fee on every transfer, so you may receive less.</div>`,
    blocked && `<div class="banner banner-danger">This route passes through ${escapeHtml(blocked)}, which takes a fee on transfers. It cannot be used.</div>`,
    impact >= 5 && `<div class="banner banner-danger">This swap moves the price a lot. Try a smaller amount.</div>`
  ].filter(Boolean);
  return `
    ${renderCard(
      "",
      renderSummaryRow("Rate", `1 ${from} ≈ ${formatTradeNumber(Number(quote.amountOut) / Number(quote.amountIn))} ${to}`) +
        renderSummaryRow("Least you receive", `${formatTradeNumber(minReceived(quote, tradeSlippageBps))} ${to}`) +
        renderSummaryRow("Price impact", formatTradePercent(-impact, 2), { title: `${impact.toFixed(4)}%`, tone: priceImpactTone(impact) }) +
        renderSummaryRow("DEX fee", formatBps(quote.feeBps)) +
        renderTradeRoute(quote)
    )}
    ${notices.join("")}
  `;
}

function renderTradeTab(state: PopupRuntimeState): string {
  switch (tradeStep) {
    case "form":
      return renderTradeForm(state);
    case "review":
      return renderTradeReview(state);
    case "approving":
      return renderWorking("Allowing the DEX to use the token");
    case "swapping":
      return renderWorking("Sending swap");
  }
}

function renderTradePanel(
  side: TradeTokenSide,
  token: WalletDexTokenInfo | null,
  tracked: ReadonlySet<string>,
  inputHtml: string
): string {
  const button = token && {
    contract: token.contract,
    symbol: tokenSymbol(token),
    icon: token.logoSvg ?? token.logoUrl,
    tracked: tracked.has(token.contract)
  };
  return `
    <div class="amount-panel">
      <span class="amount-panel-label">${side === "from" ? "You pay" : "You receive"}</span>
      <div class="amount-panel-line">
        ${inputHtml}
        ${renderTokenButton(button, `data-toggle-trade-token-picker="${side}"`)}
      </div>
      ${token
        ? `<div class="amount-panel-line muted">
            <span>Balance: ${escapeHtml(token.balance === null ? "unknown" : formatTradeNumber(token.balance))}</span>
            ${side === "from" && token.balance !== null ? `<button type="button" class="text-button" data-trade-max>Max</button>` : ""}
          </div>`
        : ""}
    </div>
  `;
}

function renderTradeUnavailable(): string {
  return `
    <div class="page">
      ${renderPageHeader("Swap", { "data-back-home": true })}
      ${dexAvailabilityStatus === "checking"
        ? renderWorking("Looking for a DEX")
        : renderEmpty(ICONS.repeat, "No swaps here", dexAvailabilityError ?? "There is no DEX on this network yet.")}
    </div>
  `;
}

function renderTradeForm(state: PopupRuntimeState): string {
  if (dexAvailabilityStatus !== "available") {
    void ensureDexAvailability(state);
    return renderTradeUnavailable();
  }
  if (!tradeSnapshotLoading && (!tradeSnapshot || tradeSnapshotNetworkKey !== dexNetworkKey(state))) {
    void loadTradeSnapshot(state);
  }
  normalizeTradeSelection();

  const fromToken = tokenByContract(tradeSnapshot, tradeFromToken);
  const toToken = tokenByContract(tradeSnapshot, tradeToToken);
  const { quote, error } = currentTradeQuote();
  const tracked = new Set(state.watchedAssets.map((asset) => asset.contract));
  const action = tradeSnapshotLoading
    ? { label: "Loading markets…", attribute: "data-review-trade", ready: false }
    : tradeAction(tradeSnapshot, fromToken, quote, tradeAmount);
  const option = (value: number, selected: number, label: string) =>
    `<option value="${value}" ${value === selected ? "selected" : ""}>${label}</option>`;

  return `
    <div class="page">
      ${renderPageHeader("Swap", { "data-back-home": true }, renderIconButton("Refresh markets", ICONS.refresh, { "data-refresh-trade": true }))}
      ${tradeSnapshotError ? `<div class="banner banner-warning">${escapeHtml(tradeSnapshotError)}</div>` : ""}
      ${tradeApprovalNotice ? `<div class="banner banner-success">${escapeHtml(tradeApprovalNotice)}</div>` : ""}
      <div class="trade-pair">
        ${renderTradePanel("from", fromToken, tracked, `<input id="trade-amount" class="amount-input" type="text" inputmode="decimal" autocomplete="off" value="${escapeAttribute(tradeAmount)}" placeholder="0" aria-label="Amount to pay" />`)}
        <button type="button" class="trade-flip" data-trade-flip aria-label="Swap the two tokens" title="Swap the two tokens">${ICONS.flip}</button>
        ${renderTradePanel("to", toToken, tracked, `<output class="amount-input">${quote ? escapeHtml(formatPanelAmount(quote.amountOut)) : `<span class="muted">0</span>`}</output>`)}
      </div>
      ${error ? `<div class="banner banner-warning">${escapeHtml(error)}</div>` : ""}
      ${tradeSnapshot && quote ? renderTradeQuoteSummary(tradeSnapshot, quote) : ""}
      <details id="trade-settings" class="disclosure">
        <summary>Slippage ${formatBps(tradeSlippageBps)} · valid for ${tradeDeadlineMinutes} min</summary>
        <div class="field-pair">
          <label>
            Slippage
            <select id="trade-slippage">${[50, 100, 300, 500].map((bps) => option(bps, tradeSlippageBps, formatBps(bps))).join("")}</select>
          </label>
          <label>
            Valid for
            <select id="trade-deadline">${[10, 20, 30, 60].map((minutes) => option(minutes, tradeDeadlineMinutes, `${minutes} min`)).join("")}</select>
          </label>
        </div>
      </details>
      <footer class="page-actions">
        <button type="button" class="button${action.attribute === "data-approve-trade" ? " sign" : ""}" ${action.attribute} ${action.ready ? "" : "disabled"}>${escapeHtml(action.label)}</button>
      </footer>
    </div>
  `;
}

function renderTradeReview(state: PopupRuntimeState): string {
  if (!tradeSnapshot || !tradeQuoteForReview || !tradeKwargsForReview) {
    tradeStep = "form";
    return renderTradeForm(state);
  }
  const quote = tradeQuoteForReview;
  const from = tokenSymbol(tokenByContract(tradeSnapshot, tradeFromToken));
  const to = tokenSymbol(tokenByContract(tradeSnapshot, tradeToToken));
  const minOut = (tradeKwargsForReview.amountOutMin as { __fixed__: string }).__fixed__;
  const impact = Number(quote.priceImpact) * 100;
  const fee = tradeEstimate ? formatChiWithXianCost(tradeEstimate.estimated, tradeChiRate) : null;

  return `
    <div class="page">
      ${renderPageHeader("Review", { "data-edit-trade": true })}
      <div class="statement">
        <span class="muted">Swap ${escapeHtml(formatTradeNumber(quote.amountIn))} ${escapeHtml(from)} for about</span>
        <strong>${escapeHtml(formatTradeNumber(quote.amountOut))} ${escapeHtml(to)}</strong>
        <span class="muted">at least ${escapeHtml(formatTradeNumber(minOut))} ${escapeHtml(to)}</span>
      </div>
      ${renderCard(
        "Swap summary",
        `
          ${renderSummaryRow("Price impact", formatTradePercent(-impact, 2), { tone: priceImpactTone(impact) })}
          ${renderTradeRoute(quote)}
          ${renderSummaryRow("Contract", DEX_ROUTER)}
          ${renderSummaryRow("Function", tradeSwapFunction(tradeSnapshot, quote))}
        `
      )}
      ${renderFeeCard(fee ?? "Not available")}
      <footer class="page-actions">
        <button type="button" class="button secondary" data-edit-trade>Edit</button>
        <button type="button" class="button sign" data-send-trade>Send swap</button>
      </footer>
    </div>
  `;
}

function captureTradeFormState(): void {
  const amount = root.querySelector<HTMLInputElement>("#trade-amount");
  const from = root.querySelector<HTMLInputElement | HTMLSelectElement>("#trade-from");
  const to = root.querySelector<HTMLInputElement | HTMLSelectElement>("#trade-to");
  const slippage = root.querySelector<HTMLSelectElement>("#trade-slippage");
  const deadline = root.querySelector<HTMLSelectElement>("#trade-deadline");
  if (amount) tradeAmount = amount.value.trim();
  if (from) tradeFromToken = from.value;
  if (to) tradeToToken = to.value;
  if (slippage) {
    const parsed = Number(slippage.value);
    if (Number.isFinite(parsed) && parsed >= 0) {
      tradeSlippageBps = parsed;
    }
  }
  if (deadline) {
    const parsed = Number(deadline.value);
    if (Number.isFinite(parsed) && parsed > 0) {
      tradeDeadlineMinutes = parsed;
    }
  }
}

function tradeSwapFunction(snapshot: WalletDexSnapshotRuntimeResult, quote: DexQuote): string {
  return useSupportingFeeRoute(snapshot, quote)
    ? "swapExactTokensForTokensSupportingFeeOnTransferTokens"
    : "swapExactTokensForTokens";
}

function buildTradeSwapKwargs(
  state: PopupRuntimeState,
  quote: DexQuote
): Record<string, unknown> {
  return {
    amountIn: fixed(quote.amountIn),
    amountOutMin: fixed(minReceived(quote, tradeSlippageBps)),
    path: quote.path,
    src: tradeFromToken,
    to: state.publicKey,
    deadline: deadlineFromNow(tradeDeadlineMinutes)
  };
}

async function handleTradeApproval(state: PopupRuntimeState): Promise<void> {
  captureTradeFormState();
  if (await reconcileLockedState() || tradeStep !== "form") {
    return;
  }
  if (!tradeSnapshot?.available) {
    setFlash("DEX market data is not loaded.", "warning");
    render(state);
    return;
  }
  const { quote } = currentTradeQuote();
  if (!quote) {
    setFlash("Enter a valid trade amount.", "warning");
    render(state);
    return;
  }

  const kwargs = {
    amount: fixed(quote.amountIn),
    to: DEX_ROUTER
  };
  const notificationState = currentState?.unlocked ? currentState : state;
  tradeStep = "approving";
  clearFlash();
  render(notificationState);
  try {
    const result = await sendRuntimeMessage<
      SendTransactionResult & Record<string, unknown>
    >({
      type: "wallet_send_direct_transaction",
      reviewedContext: signingContextForPopup(state),
      contract: tradeFromToken,
      function: "approve",
      kwargs
    });
    const { generation, sentFlashShown } =
      showSubmittedTransactionFlash(notificationState, result, {
        sent: "Approval transaction sent."
      });

    if (transactionAccepted(result)) {
      tradeStep = "form";
      tradeApprovalNotice =
        "Approval complete. Review and send the swap to complete the trade.";
      await loadTradeSnapshot(notificationState, { force: true });
    } else {
      tradeStep = "form";
      tradeApprovalNotice = null;
      render(currentState?.unlocked ? currentState : notificationState);
    }
    scheduleTransactionStatusFlash(
      notificationState,
      result,
      generation,
      sentFlashShown ? 1600 : 0,
      {
        finalized: "Approval finalized. Review and send the swap.",
        accepted: "Approval accepted. Review and send the swap.",
        failed: "Approval failed."
      }
    );
  } catch (error) {
    tradeStep = "form";
    tradeApprovalNotice = null;
    if (await reconcileLockedState()) {
      return;
    }
    setFlash(formatError(error), "danger");
    render(currentState?.unlocked ? currentState : notificationState);
  }
}

/** Whether the amount still is what Max filled in: then it follows the balance, and the fee can come out of it. */
function isMax(token: string, amount: string): boolean {
  return filledByMax.token === token && filledByMax.amount === amount;
}

function tradeMax(): void {
  const token = tokenByContract(tradeSnapshot, tradeFromToken);
  if (token?.balance) {
    tradeAmount = token.balance;
    filledByMax = { token: token.contract, amount: tradeAmount };
    // A redraw keeps what the field says.
    const field = root.querySelector<HTMLInputElement>("#trade-amount");
    if (field) field.value = tradeAmount;
  }
}

async function handleTradeReview(state: PopupRuntimeState): Promise<void> {
  tradeReviewedContext = signingContextForPopup(state);
  captureTradeFormState();
  if (await reconcileLockedState()) {
    return;
  }
  if (!tradeSnapshot?.available) {
    await loadTradeSnapshot(state, { force: true });
  }
  if (!tradeSnapshot?.available) {
    setFlash(tradeSnapshotError ?? "DEX market data is not loaded.", "warning");
    render(currentState?.unlocked ? currentState : state);
    return;
  }

  const { quote, error } = currentTradeQuote();
  if (!quote) {
    setFlash(error ?? "Enter a valid trade amount.", "warning");
    render(currentState?.unlocked ? currentState : state);
    return;
  }
  const fromToken = tokenByContract(tradeSnapshot, tradeFromToken);
  if (fromToken && lacks(fromToken, quote.amountIn)) {
    setFlash(`Insufficient ${tokenSymbol(fromToken)} balance.`, "warning");
    render(currentState?.unlocked ? currentState : state);
    return;
  }
  if (fromToken && fixedUnits(fromToken.allowance) < fixedUnits(quote.amountIn)) {
    setFlash(`Approve ${tokenSymbol(fromToken)} first.`, "warning");
    render(currentState?.unlocked ? currentState : state);
    return;
  }
  const blocked = blockedIntermediateToken(tradeSnapshot, quote);
  if (blocked) {
    setFlash(`Route unavailable: ${blocked} is fee-on-transfer.`, "warning");
    render(currentState?.unlocked ? currentState : state);
    return;
  }

  const snapshot = tradeSnapshot;
  const fn = tradeSwapFunction(snapshot, quote);
  const kwargs = buildTradeSwapKwargs(state, quote);
  tradeQuoteForReview = quote;
  tradeKwargsForReview = kwargs;
  tradeEstimate = null;
  tradeChiRate = null;
  clearFlash();
  try {
    const spend = await estimateSpend({
      balance: fromToken?.contract === NATIVE_TOKEN_CONTRACT ? fromToken.balance : null,
      amount: quote.amountIn,
      estimate: (value) => sendRuntimeMessage<{ estimated: number; supply: number }>({
        type: "wallet_estimate_transaction",
        contract: DEX_ROUTER,
        function: fn,
        kwargs: value === quote.amountIn
          ? kwargs
          : buildTradeSwapKwargs(state, buildDexQuote(snapshot, tradeFromToken, tradeToToken, value)!)
      }),
      chiRate: sendRuntimeMessage<number | null>({ type: "wallet_get_chi_rate" })
    });
    if (await reconcileLockedState()) {
      return;
    }
    const { shortfall } = spend;
    if (shortfall && shortfall.max !== "0" && isMax(tradeFromToken, tradeAmount)) {
      tradeAmount = shortfall.max;
      render(currentState?.unlocked ? currentState : state);
      return await handleTradeReview(currentState?.unlocked ? currentState : state);
    }
    if (shortfall) {
      setFlash(nativeShortfallMessage(shortfall), "warning");
      render(currentState?.unlocked ? currentState : state);
      return;
    }
    tradeEstimate = spend.estimate;
    tradeChiRate = spend.chiRate;
    tradeStep = "review";
    render(currentState?.unlocked ? currentState : state);
  } catch (error) {
    if (await reconcileLockedState()) {
      return;
    }
    setFlash(formatError(error), "danger");
    render(currentState?.unlocked ? currentState : state);
  }
}

async function handleTradeSend(state: PopupRuntimeState): Promise<void> {
  if (!tradeSnapshot || !tradeQuoteForReview || !tradeKwargsForReview || !tradeReviewedContext) {
    tradeStep = "form";
    render(state);
    return;
  }
  if (await reconcileLockedState() || tradeStep !== "review") {
    return;
  }

  const quote = tradeQuoteForReview;
  const kwargs = tradeKwargsForReview;
  const fn = tradeSwapFunction(tradeSnapshot, quote);
  const chi = tradeEstimate?.supply;
  const notificationState = currentState?.unlocked ? currentState : state;
  tradeStep = "swapping";
  render(notificationState);

  try {
    const result = await sendRuntimeMessage<
      SendTransactionResult & Record<string, unknown>
    >({
      type: "wallet_send_direct_transaction",
      reviewedContext: tradeReviewedContext,
      contract: DEX_ROUTER,
      function: fn,
      kwargs,
      chi
    });
    const { generation, sentFlashShown } =
      showSubmittedTransactionFlash(notificationState, result, {
        sent: "Swap transaction sent."
      });

    if (shouldCloseReview(result)) {
      resetTradeForm();
      activeTab = "home";
    } else {
      tradeStep = "review";
    }
    void refresh();
    render(currentState?.unlocked ? currentState : notificationState);
    scheduleTransactionStatusFlash(
      notificationState,
      result,
      generation,
      sentFlashShown ? 1600 : 0,
      {
        finalized: "Swap finalized.",
        accepted: "Swap accepted.",
        failed: "Swap failed."
      }
    );
  } catch (error) {
    tradeStep = "review";
    if (await reconcileLockedState()) {
      return;
    }
    reportFailedSend(currentState?.unlocked ? currentState : notificationState, error, resetTradeForm);
  }
}

/* ═══════════════════════════════════════════════════════════
   SETTINGS TAB
   ═══════════════════════════════════════════════════════════ */

const THEME_ICONS: Record<Theme, string> = { system: ICONS.palette, light: ICONS.sun, dark: ICONS.moon };
const SHELL_MODE_ICONS: Record<WalletShellMode, string> = { popup: ICONS.wallet, sidePanel: ICONS.panel };

function renderSettings(state: PopupRuntimeState): string {
  switch (settingsPage) {
    case null:
      return renderSettingsRoot({
        accountCount: new Set(state.accounts.map(({ index }) => index)).size,
        contactCount: contacts.length,
        accountName: accountProfile?.name ?? null,
        stakeToFetch,
        hasRecoveryPhrase: state.hasRecoveryPhrase,
        hasPrivateKey: state.hasPrivateKey,
        phraseUnsaved: isPhraseUnsaved(),
        autoLock: autoLockEnabled,
        networkName: state.activeNetworkName ?? "Unknown",
        networkStatus: state.networkStatus,
        explorerUrl: state.dashboardUrl ? `${state.dashboardUrl.replace(/\/+$/, "")}/explorer` : null,
        currency: loadCurrency().currency,
        theme: loadTheme(),
        shellMode: state.shellMode,
        version: chrome.runtime.getManifest().version_name ?? chrome.runtime.getManifest().version
      });
    case "accounts":
      return renderAccountsPage(state, renamingAccountIndex);
    case "names":
      return renderNotReady("Names", { "data-settings-back": true }, state, upgrade) ?? renderNames(names.model());
    case "staking":
      return renderNotReady("Staking", { "data-settings-back": true }, state, upgrade) ?? renderStaking(staking.model());
    case "contacts":
      return renderContactsPage(contacts);
    case "phrase":
    case "privateKey":
      return renderSecretPage(settingsPage, revealedSecret);
    case "backup":
      return renderBackupPage();
    case "networks":
      return networkDraft ? renderNetworkForm(networkDraft) : renderNetworksPage(state);
    case "currency":
      return renderCurrencyPage(loadCurrency().currency);
    case "appearance":
      return renderSettingsPage("appearance", renderChoices(THEME_LABELS, loadTheme(), "data-theme-choice", THEME_ICONS));
    case "window":
      return renderSettingsPage(
        "window",
        `${renderChoices(SHELL_MODE_LABELS, state.shellMode, "data-shell-mode", SHELL_MODE_ICONS)}
         <p class="hint">Requests from sites always open in a window of their own.</p>`
      );
    case "remove":
      return renderRemovePage(state.hasRecoveryPhrase, isPhraseUnsaved());
  }
}

/** Pages open from the settings list, and from wherever they are needed. */
function openSettingsPage(page: SettingsPage): void {
  settingsReturn = { tab: activeTab };
  settingsPage = page;
  activeTab = "security";
  overlay = null;
  clearFlash();
  render(currentState);
  void openStepPage()?.open();
}

function closeSettingsPage(): void {
  settingsPage = null;
  closeStepPages();
  revealedSecret = null;
  renamingAccountIndex = null;
  networkDraft = null;
  activeTab = settingsReturn.tab;
  clearFlash();
  render(currentState);
}

/* ═══════════════════════════════════════════════════════════
   EVENT BINDING
   ═══════════════════════════════════════════════════════════ */

/** Runs the handler for a click on any element the selector matches. */
function onClick(selector: string, handler: (element: HTMLElement) => void): void {
  for (const element of root.querySelectorAll<HTMLElement>(selector)) {
    element.addEventListener("click", () => handler(element));
  }
}

/** Runs the handler instead of submitting; the browser has checked required fields by then. */
function onSubmit(selector: string, handler: (form: HTMLFormElement) => void | Promise<void>): void {
  root.querySelector<HTMLFormElement>(selector)?.addEventListener("submit", (event) => {
    event.preventDefault();
    void withErrorFlash(async () => handler(event.currentTarget as HTMLFormElement));
  });
}

/** Overlays close by their first button, by Escape, and by a click beside them. */
function bindOverlayDismissal(): void {
  root.addEventListener("click", (event) => {
    const target = event.target as HTMLElement;
    if (overlay && (target.closest("[data-dismiss]") || target.matches(".app-dialog-backdrop"))) {
      closeOverlay();
    }
  });
  document.addEventListener("keydown", (event) => {
    if (overlay && event.key === "Escape") {
      event.preventDefault();
      closeOverlay();
    }
  });
}

async function copySecret(secret: string): Promise<void> {
  await navigator.clipboard.writeText(secret);
  setFlash("Copied.", "success");
}

function bindPhraseScreen(): void {
  const finish = (saved: boolean) => {
    generatedMnemonic = null;
    phraseUncovered = false;
    setPhraseUnsaved(!saved);
    render(currentState);
  };
  onClick("[data-uncover-phrase]", () => {
    phraseUncovered = true;
    render(currentState);
  });
  onClick("[data-copy-secret]", (button) => void withErrorFlash(() => copySecret(button.dataset.copySecret!)));
  onClick("[data-phrase-saved]", () => finish(true));
  onClick("[data-phrase-later]", () => finish(false));
}

function bindConnectScreen(): void {
  onClick("[data-connect-later]", () => {
    localStorage.removeItem(CONNECTING_KEY);
    clearFlash();
    render(currentState);
  });
  onSubmit("#connect-form", async (form) => {
    form.inert = true;
    try {
      const rpcUrl = value("#connect-rpc-url");
      await sendRuntimeMessage<PopupState>({
        type: "wallet_save_network_preset",
        id: ownNetwork(currentState!)?.id,
        name: value("#connect-name") || nodeName(rpcUrl),
        chainId: value("#connect-chain-id") || undefined,
        rpcUrl,
        dashboardUrl: value("#connect-dashboard-url") || undefined,
        allowInsecureHttp: checked("#connect-allow-insecure-http"),
        makeActive: true
      });
      await refresh(null);
      if (currentState?.networkStatus === "ready") {
        setFlash("Connected.", "success");
      } else {
        setFlash(currentState?.networkStatus === "mismatch"
          ? "This node belongs to another network than the chain ID says."
          : "No answer from this address. Check it and try again.", "danger");
      }
    } finally {
      form.inert = false;
    }
  });
}

function bindSetupEvents(): void {
  bindBackupFileChooser("#setup-backup-file", "#setup-backup-json");
  onClick("[data-setup-mode]", (button) => {
    clearFlash();
    setupMode = button.dataset.setupMode as SetupMode;
    localStorage.removeItem(ACCOUNT_FILE_WAITS_KEY);
    render(currentState);
    root.querySelector<HTMLElement>("#setup-form textarea, #setup-form input")?.focus();
  });
  onSubmit("#setup-form", () => (setupMode === "importBackup" ? importBackup("#setup-backup-json", "#setup-password") : createWallet()));
}

/** Whether this is the file of one account. It needs a wallet to go into, so that comes first. */
function leadAccountFile(text: string): boolean {
  if (!isAccountFile(text)) return false;
  if (currentState?.hasWallet) throw new Error("This file holds one account. Open it under Settings, Accounts.");
  localStorage.setItem(ACCOUNT_FILE_WAITS_KEY, "1");
  setupMode = "create";
  render(currentState);
  return true;
}

/** Replaces whatever wallet there is with the one in the backup. */
async function importBackup(jsonSelector: string, passwordSelector: string): Promise<void> {
  if (leadAccountFile(value(jsonSelector))) return;
  await sendRuntimeMessage<PopupState>({
    type: "wallet_import_backup",
    backup: parseWalletBackupJson(value(jsonSelector)),
    password: value(passwordSelector)
  });
  setPhraseUnsaved(false);
  settingsPage = null;
  activeTab = "home";
  localStorage.setItem(CONNECTING_KEY, RESTORED);
  resetSendState();
  await refresh({ tone: "success", message: "Wallet imported." });
}

/** Whether a new password was typed the same twice; if not, the user hears about it. */
function isRepeated(password: string, confirmation: string): boolean {
  if (value(password) === value(confirmation)) return true;
  setFlash("The passwords do not match.", "warning");
  root.querySelector<HTMLInputElement>(confirmation)?.select();
  return false;
}

async function createWallet(): Promise<void> {
  if (!isRepeated("#setup-password", "#setup-confirm")) return;
  const result = await sendRuntimeMessage<WalletCreateRuntimeResult>({
    type: "wallet_create",
    password: value("#setup-password"),
    createWithMnemonic: setupMode !== "importPrivateKey",
    mnemonic: value("#setup-mnemonic") || undefined,
    privateKey: value("#setup-private-key") || undefined,
  });

  currentState = result.popupState;
  localStorage.setItem(CONNECTING_KEY, setupMode === "create" ? "created" : RESTORED);
  generatedMnemonic = result.generatedMnemonic ?? null;
  // Until the user says otherwise: closing the popup now must not lose the reminder.
  setPhraseUnsaved(generatedMnemonic !== null);
  activeTab = "home";
  if (!generatedMnemonic) {
    setFlash("Wallet imported.", "success");
  }
  balancesLoading =
    currentState.unlocked &&
    (currentState.watchedAssets.length > 0 || visibleDetectedAssets(currentState).length > 0);
  render(currentState);
  void syncBalanceSubscriptions();
  void refreshDetectedAssets();
  void refreshBalances();
}

function bindUnlockedEvents(state: PopupRuntimeState): void {
  bindImageFallbacks();
  bindShell(state);
  bindHome(state);
  bindManageAssets(state);
  bindAsset();
  bindTrade(state);
  bindSimpleSend(state);
  bindContractCall(state);
  bindSendReview(state);
  bindActivity(state);
  bindApps();
  bindApproval();
  bindAccounts();
  bindNames();
  bindStaking();
  bindContacts(state);
  bindNetworks(state);
  bindSecrets(state);
  bindPreferences(state);
}

function bindShell(state: PopupRuntimeState): void {
  onClick("[data-tab]", (button) => {
    clearFlash();
    setActiveTab(button.dataset.tab as PopupTab);
  });
  onClick("[data-toggle-account-menu]", () => (overlay ? closeOverlay() : openOverlay({ kind: "accounts" })));
  onClick("[data-open-networks]", () => openSettingsPage("networks"));
  onClick("[data-settings-page]", (row) => openSettingsPage(row.dataset.settingsPage as SettingsPage));
  onClick("[data-settings-back]", closeSettingsPage);
  onClick("[data-refresh]", (button) => {
    button.classList.add("is-spinning");
    void withErrorFlash(async () => {
      await refresh();
      setFlash("Data refreshed.", "success");
    });
  });
  onClick("[data-lock]", () => {
    void withErrorFlash(async () => {
      const lockedState = await sendRuntimeMessage<PopupState>({ type: "wallet_lock" });
      await applyPopupState({ ...lockedState, shellMode: state.shellMode });
    });
  });
}

function bindHome(state: PopupRuntimeState): void {
  onClick("[data-next-step-later]", () => {
    showNextStep = false;
    render(currentState);
  });
  const checkedReceiveAddress = async () => {
    const address = await sendRuntimeMessage<string>({ type: "wallet_receive_address" });
    if (address !== state.publicKey || !currentState?.unlocked || popupSigningContextChanged(state, currentState)) {
      throw new Error("Wallet changed while checking the receive address.");
    }
    return address;
  };
  onClick("[data-copy-address]", () => {
    void withErrorFlash(async () => {
      await navigator.clipboard.writeText(await checkedReceiveAddress());
      setFlash("Address copied.", "success");
    });
  });
  onClick("[data-toggle-currency]", () => {
    void withErrorFlash(async () => {
      if (fiatBalance(null) !== null) {
        saveCurrency({ shown: false });
      } else {
        await loadXianPrice();
        saveCurrency({ shown: true });
      }
      clearFlash();
      render(currentState);
    });
  });
  onClick("[data-show-receive]", () => {
    void withErrorFlash(async () => {
      if (state.publicKey) await checkedReceiveAddress();
      clearFlash();
      showReceive = true;
      render(state);
    });
  });
  onClick("[data-close-receive]", () => setActiveTab("home"));
  onClick("[data-go-send]", () => {
    clearFlash();
    setActiveTab("send");
  });
  onClick("[data-go-trade]", () => {
    clearFlash();
    tradeStep = "form";
    setActiveTab("trade");
    void loadTradeSnapshot(state, { force: true });
  });
  onClick("[data-back-home]", () => {
    clearFlash();
    setActiveTab("home");
  });
}

/* ── Assets ────────────────────────────────────────────────── */

async function updateAssets(assets: Array<{ contract: string; hidden?: boolean; order?: number }>): Promise<void> {
  await sendRuntimeMessage<PopupState>({ type: "wallet_update_assets", assets });
  await refresh(null);
}

function bindManageAssets(state: PopupRuntimeState): void {
  onClick("[data-toggle-manage-assets]", () => {
    managingAssets = !managingAssets;
    render(state);
  });
  onSubmit("#add-token-form", () => addTokenToWallet(value("#add-token-input")));
  onClick("[data-confirm-unavailable-token]", () => {
    if (overlay?.kind === "inactiveToken") {
      const { contract } = overlay;
      void withErrorFlash(() => addTokenToWallet(contract, { confirmedInactive: true }));
    }
  });
  onClick("[data-toggle-hide]", (row) => {
    const asset = state.watchedAssets.find((item) => item.contract === row.dataset.toggleHide);
    if (asset) {
      const hidden = !isAssetHiddenOnActiveNetwork(state, asset);
      void withErrorFlash(() => updateAssets([{ contract: asset.contract, hidden }]));
    }
  });
  const list = root.querySelector<HTMLElement>("#manage-asset-list .rows");
  if (list) {
    bindAssetOrder(list);
  }
}

/** Rows move in the page while dragged; the drop stores the order they then have. */
function bindAssetOrder(list: HTMLElement): void {
  let dragged: HTMLElement | null = null;
  for (const row of list.querySelectorAll<HTMLElement>("[data-drag-contract]")) {
    row.addEventListener("dragstart", (event) => {
      dragged = row;
      row.classList.add("dragging");
      event.dataTransfer?.setData("text/plain", row.dataset.dragContract!);
    });
    row.addEventListener("dragend", () => {
      dragged = null;
      row.classList.remove("dragging");
    });
    row.addEventListener("dragover", (event) => {
      event.preventDefault();
      if (dragged && dragged !== row) {
        const box = row.getBoundingClientRect();
        list.insertBefore(dragged, event.clientY < box.top + box.height / 2 ? row : row.nextSibling);
      }
    });
    row.addEventListener("drop", (event) => {
      event.preventDefault();
      const rows = [...list.querySelectorAll<HTMLElement>("[data-drag-contract]")];
      void withErrorFlash(() => updateAssets(rows.map((item, order) => ({ contract: item.dataset.dragContract!, order }))));
    });
  }
}

function bindAsset(): void {
  onClick("[data-select-token]", (row) => {
    const contract = row.dataset.selectToken!;
    selectedAsset = contract;
    assetMetadata = { status: "loading" };
    clearFlash();
    render(currentState);
    void fetchAssetMetadata(contract);
  });
  onClick("[data-back-to-list]", () => {
    selectedAsset = null;
    clearFlash();
    render(currentState);
  });
  onClick("[data-send-asset]", (button) => {
    simpleToken = button.dataset.sendAsset!;
    clearFlash();
    setActiveTab("send");
  });
  onSubmit("#decimals-form", async () => {
    const decimals = parseInt(value("#decimals-input"), 10);
    if (!Number.isFinite(decimals) || decimals < 0 || decimals > 18) {
      setFlash("Decimals must be between 0 and 18.", "warning");
      return;
    }
    await sendRuntimeMessage<PopupState>({ type: "wallet_update_asset_decimals", contract: selectedAsset!, decimals });
    await refresh({ tone: "success", message: "Decimal places updated." });
  });
  onClick("[data-remove-selected-asset]", () => openOverlay({ kind: "removeAsset", contract: selectedAsset! }));
  onClick("[data-confirm-remove-selected-asset]", (button) => {
    void withErrorFlash(async () => {
      overlay = null;
      selectedAsset = null;
      await sendRuntimeMessage<PopupState>({
        type: "wallet_remove_asset",
        contract: button.dataset.confirmRemoveSelectedAsset!
      });
      await refresh({ tone: "success", message: "Asset removed." });
    });
  });
  onClick("[data-track-asset]", (button) => {
    const asset = currentState && findDisplayedAsset(currentState, button.dataset.trackAsset!);
    if (!asset) {
      return;
    }
    void withErrorFlash(async () => {
      await sendRuntimeMessage<PopupState>({
        type: "wallet_track_asset",
        asset: {
          contract: asset.contract,
          name: asset.name ?? undefined,
          symbol: asset.symbol ?? undefined,
          icon: asset.icon ?? undefined,
          decimals: asset.decimals
        }
      });
      await refresh({ tone: "success", message: `${assetSymbol(asset)} added to wallet.` });
    });
  });
}

/* ── Swap ──────────────────────────────────────────────────── */

/** A changed input makes the reviewed quote and the last approval's notice stale. */
function resetTradeReview(): void {
  tradeEstimate = null;
  tradeQuoteForReview = null;
  tradeKwargsForReview = null;
  tradeApprovalNotice = null;
}

function bindTrade(state: PopupRuntimeState): void {
  const change = (apply: () => void) => {
    apply();
    resetTradeReview();
    overlay = null;
    render(state);
  };
  root.querySelector("#trade-amount")?.addEventListener("input", () => {
    captureTradeFormState();
    resetTradeReview();
    renderKeepingInput(state);
  });
  for (const select of root.querySelectorAll("#trade-slippage, #trade-deadline")) {
    select.addEventListener("change", () => {
      captureTradeFormState();
      resetTradeReview();
      renderKeepingInput(state);
    });
  }
  onClick("[data-refresh-trade]", () => void loadTradeSnapshot(state, { force: true }));
  onClick("[data-toggle-trade-token-picker]", (button) =>
    openOverlay({ kind: "tradeToken", side: button.dataset.toggleTradeTokenPicker as TradeTokenSide })
  );
  onClick("[data-pick-trade-from]", (row) => change(() => (tradeFromToken = row.dataset.pickTradeFrom!)));
  onClick("[data-pick-trade-to]", (row) => change(() => (tradeToToken = row.dataset.pickTradeTo!)));
  onClick("[data-trade-max]", () => change(tradeMax));
  onClick("[data-trade-flip]", () =>
    change(() => {
      [tradeFromToken, tradeToToken] = [tradeToToken, tradeFromToken];
      tradeAmount = "";
    })
  );
  onClick("[data-approve-trade]", () => void handleTradeApproval(state));
  onClick("[data-review-trade]", () => void handleTradeReview(state));
  onClick("[data-edit-trade]", () => {
    tradeStep = "form";
    clearFlash();
    render(state);
  });
  onClick("[data-send-trade]", () => void handleTradeSend(state));
}

/* ── Send ──────────────────────────────────────────────────── */

function editTransfer(): void {
  const wasLoading = simpleReviewLoading;
  cancelSendReview();
  if (wasLoading) renderKeepingInput();
}

function bindSimpleSend(state: PopupRuntimeState): void {
  // A review being prepared is for what the form said before.
  root.querySelectorAll("#simple-to, #simple-amount").forEach((field) => field.addEventListener("input", editTransfer));
  const change = (apply: () => void) => {
    cancelSendReview();
    captureSimpleSendFormState();
    apply();
    overlay = null;
    render(latestSendState(state));
  };
  onClick("[data-toggle-token-picker]", () => openOverlay({ kind: "sendToken" }));
  onClick("[data-pick-token]", (row) => change(() => (simpleToken = row.dataset.pickToken!)));
  onClick("[data-toggle-contacts]", () => {
    captureSimpleSendFormState();
    openOverlay({ kind: "contacts" });
  });
  onClick("[data-pick-contact]", (row) => change(() => (simpleTo = row.dataset.pickContact!)));
  onClick("[data-max-amount]", () => {
    void (async () => {
      const balance = (await reconcileLockedState()) ? null : (currentState ?? state).assetBalances[simpleToken];
      if (balance != null) {
        change(() => {
          simpleAmount = balance;
          filledByMax = { token: simpleToken, amount: simpleAmount };
        });
      }
    })();
  });
  onClick("[data-review-simple]", () => {
    captureSimpleSendFormState();
    void reviewSimpleSend(state);
  });
  onClick("[data-confirm-unrecognized-recipient]", () => {
    if (overlay?.kind === "recipient") {
      simpleTo = overlay.recipient;
      overlay = null;
      void reviewSimpleSend(state, { confirmedUnrecognized: true });
    }
  });
  onClick("[data-switch-advanced]", () => change(() => (sendMode = "advanced")));
  onClick("[data-switch-simple]", () => {
    cancelSendReview();
    captureSendFormState();
    sendMode = "simple";
    render(state);
  });
}

function bindContractCall(state: PopupRuntimeState): void {
  const form = root.querySelector("[data-contract-draft]");
  if (!form) return;
  form.addEventListener("input", cancelSendReview);
  if (sendContract.trim()) {
    void Promise.resolve().then(() => loadContractMethodsForSend(sendContract, state));
  }
  root.querySelector("#send-contract")?.addEventListener("blur", () => {
    captureSendFormState();
    void loadContractMethodsForSend(sendContract, state);
  });
  root.querySelector("#send-function")?.addEventListener("change", () => {
    captureSendFormState();
    sendArgs = [];
    syncSendArgsForSelectedFunction();
    render(state);
  });
  for (const select of root.querySelectorAll(".arg-type")) {
    select.addEventListener("change", () => {
      captureSendFormState();
      render(state);
    });
  }
  for (const radio of root.querySelectorAll<HTMLInputElement>("[data-chi-mode]")) {
    radio.addEventListener("change", () => {
      captureSendFormState();
      sendEstimateMode = radio.dataset.chiMode === "estimate";
      render(state);
    });
  }
  onClick("[data-review-tx]", () => void reviewContractCall(state));
}

function contractCallDraft(state: PopupRuntimeState) {
  if (!sendContract || !sendFunction) throw new Error("Contract and function are required.");
  const manualChi = sendEstimateMode ? null : parseManualChi(sendManualChi);
  if (!sendEstimateMode && manualChi === null) {
    throw new Error("Enter a positive whole number for the chi limit.");
  }
  return {
    contract: sendContract,
    function: sendFunction,
    kwargs: parseArguments(sendArgs),
    context: signingContextForPopup(state),
    manualChi
  };
}

async function reviewContractCall(state: PopupRuntimeState): Promise<void> {
  const { cancelled } = beginSendReview();
  captureSendFormState();
  if (await cancelled()) return;
  let call;
  try {
    call = contractCallDraft(state);
  } catch (error) {
    setFlash(formatError(error), "warning");
    render(state);
    return;
  }

  try {
    const [estimate, rate] = await estimateContractCall(call);
    if (await cancelled()) return;
    showCallReview(call, estimate, rate);
  } catch (error) {
    if (await cancelled()) return;
    setFlash(formatError(error), "danger");
  }
  render(latestSendState(state));
}

function showCallReview(
  call: ReturnType<typeof contractCallDraft>,
  estimate: typeof sendEstimate,
  rate: number | null
): void {
  sendContract = call.contract;
  sendFunction = call.function;
  sendParsedKwargs = call.kwargs;
  sendReviewedContext = call.context;
  reviewedManualChi = call.manualChi;
  sendEstimate = call.manualChi === null ? estimate : null;
  sendManualEstimate = call.manualChi === null ? null : estimate;
  sendChiRate = rate;
  sendStep = "review";
  clearFlash();
}

function estimateContractCall(call: ReturnType<typeof contractCallDraft>) {
  const estimate = sendRuntimeMessage<{ estimated: number; supply: number }>({
    type: "wallet_estimate_transaction",
    contract: call.contract,
    function: call.function,
    kwargs: call.kwargs
  });
  const chiRate = sendRuntimeMessage<number | null>({ type: "wallet_get_chi_rate" });
  // A manual limit only needs the estimate to warn about unused chi.
  return call.manualChi === null
    ? Promise.all([estimate, chiRate])
    : Promise.all([estimate.catch(() => null), chiRate.catch(() => null)]);
}

function bindSendReview(state: PopupRuntimeState): void {
  onClick("[data-use-chi-estimate]", () => {
    sendEstimateMode = true;
    sendEstimate = sendManualEstimate;
    sendManualEstimate = null;
    sendManualChi = "";
    reviewedManualChi = null;
    clearFlash();
    render(state);
  });
  onClick("[data-edit-tx]", () => {
    sendStep = "draft";
    clearFlash();
    render(state);
  });
  onClick("[data-send-tx]", () => void sendReviewedTransaction(state));
}

/** Without an answer the payment may have gone out: the user gets to see the activity, not the same button again. */
function reportFailedSend(state: PopupRuntimeState, error: unknown, resetForm: () => void): void {
  if (!(error instanceof LostAnswerError)) {
    setFlash(formatError(error), "danger");
    render(state);
    return;
  }
  resetForm();
  setFlash(error.message, "warning", { durationMs: 15_000 });
  setActiveTab("activity");
}

function reviewedTransaction(): WalletSendDirectTransactionRuntimeMessage | null {
  const chi = sendEstimate?.supply ?? reviewedManualChi;
  if (!sendParsedKwargs || !sendReviewedContext || chi === null) return null;
  return {
    type: "wallet_send_direct_transaction",
    reviewedContext: sendReviewedContext,
    contract: sendContract,
    function: sendFunction,
    kwargs: sendParsedKwargs,
    chi
  };
}

async function sendReviewedTransaction(state: PopupRuntimeState): Promise<void> {
  if ((await reconcileLockedState()) || sendStep !== "review") return;
  const request = reviewedTransaction();
  if (!request) return;
  sendStep = "sending";
  render(state);

  try {
    const result = await sendRuntimeMessage<SendTransactionResult & Record<string, unknown>>(request);
    reportSentTransaction(state, result);
  } catch (error) {
    sendStep = "review";
    if (await reconcileLockedState()) return;
    reportFailedSend(latestSendState(state), error, resetSendState);
  }
}

function reportSentTransaction(state: PopupRuntimeState, result: SendTransactionResult & Record<string, unknown>): void {
  const notificationState = latestSendState(state);
  const { generation, sentFlashShown } = showSubmittedTransactionFlash(notificationState, result);

  if (shouldCloseReview(result)) {
    resetSendState();
    activeTab = "home";
  } else {
    sendStep = "review";
  }
  void refresh();
  render(latestSendState(state));
  scheduleTransactionStatusFlash(notificationState, result, generation, sentFlashShown ? 1600 : 0);
}

/* ── Activity, apps and requests ───────────────────────────── */

function bindActivity(state: PopupRuntimeState): void {
  onClick("[data-select-tx]", (row) => {
    selectedTxHash = row.dataset.selectTx!;
    render(state);
  });
  onClick("[data-close-tx-detail]", () => {
    selectedTxHash = null;
    render(state);
  });
  onClick("[data-retry-activity]", () => {
    if (state.publicKey) {
      void fetchActivityTxs(state.publicKey);
    }
  });
}

function bindApps(): void {
  const change = (message: string, request: Parameters<typeof sendRuntimeMessage>[0]) =>
    void withErrorFlash(async () => {
      await sendRuntimeMessage<PopupState>(request);
      await refresh({ tone: "success", message });
    });
  onClick("[data-toggle-all-apps]", () => {
    showAllApps = !showAllApps;
    renderKeepingInput();
  });
  onClick("[data-manage-app]", (button) => openOverlay({ kind: "app", origin: button.dataset.manageApp! }));
  onClick("[data-disconnect-all-prompt]", () => openOverlay({ kind: "disconnectAll" }));
  onClick("[data-disconnect-all]", () => {
    overlay = null;
    change(APPS_TEXT.disconnectedAll, { type: "wallet_disconnect_all_origins" });
  });
  onClick("[data-disconnect-origin]", (button) => {
    const { disconnectOrigin, appName } = button.dataset;
    overlay = null;
    change(APPS_TEXT.disconnected(appName!), { type: "wallet_disconnect_origin", origin: disconnectOrigin! });
  });
  onClick("[data-remove-trusted-policy]", (button) =>
    change(APPS_TEXT.revoked, {
      type: "wallet_remove_trusted_dapp_policy",
      policyId: button.dataset.removeTrustedPolicy!
    })
  );
}

function resolveApproval(approvalId: string, approved: boolean, trust?: "exact" | "any"): void {
  void withErrorFlash(async () => {
    await sendRuntimeMessage<null>({ type: "approval_resolve", approvalId, approved, trust });
    // The app may have sent its next request already: that one stays open.
    if (activeApprovalId === approvalId) {
      activeApprovalId = null;
      overlay = null;
    }
    await refresh(approved ? { tone: "success", message: "Approved." } : { tone: "info", message: "Rejected." });
  });
}

/** Opens a request only once its data is here: a redraw before that would find nothing to show and close it. */
async function openArrivedApproval(approvalId: string): Promise<void> {
  const state = await sendRuntimeMessage<PopupRuntimeState>({ type: "wallet_get_popup_state" });
  overlay = null;
  clearFlash();
  activeApprovalId = approvalId;
  await applyPopupState(state);
}

function bindApproval(): void {
  onClick("[data-open-approval]", (row) => {
    activeApprovalId = row.dataset.openApproval!;
    clearFlash();
    render(currentState);
  });
  onClick("[data-close-approval]", () => {
    activeApprovalId = null;
    render(currentState);
  });
  const approvalId = activeApprovalId;
  if (!approvalId) {
    return;
  }
  bindTrustOptions(root);
  const approveButton = root.querySelector<HTMLButtonElement>("[data-approve]");
  if (approveButton) {
    holdApproveButton(approveButton, approvalId);
  }
  onClick("[data-reject]", () => resolveApproval(approvalId, false));
  onClick("[data-approve]", () => {
    const trust = selectedTrust(root);
    if (trust === "broad") {
      openOverlay({ kind: "broadTrust", approvalId });
    } else {
      resolveApproval(approvalId, true, trust);
    }
  });
  onClick("[data-confirm-broad-trust]", () => resolveApproval(approvalId, true, "any"));
}

/* ── Settings ──────────────────────────────────────────────── */

function bindAccounts(): void {
  onClick("[data-switch-account]", (row) => {
    overlay = null;
    void withErrorFlash(async () => {
      await sendRuntimeMessage<PopupState>({ type: "wallet_switch_account", index: Number(row.dataset.switchAccount), address: row.dataset.address });
      resetSendState();
      await refresh(null);
    });
  });
  onClick("[data-add-account-prompt]", () => {
    overlay = null;
    void withErrorFlash(async () => {
      const added = await sendRuntimeMessage<WalletCreateRuntimeResult>({ type: "wallet_add_account" });
      if (added.generatedMnemonic) {
        // The wallet came from a private key, so these words are new and nobody has seen them.
        generatedMnemonic = added.generatedMnemonic;
        phraseUncovered = false;
        setPhraseUnsaved(true);
      }
      await refresh({ tone: "success", message: "Account added." });
    });
  });
  onClick("[data-start-rename]", (button) => {
    renamingAccountIndex = Number(button.dataset.startRename);
    render(currentState);
    root.querySelector<HTMLInputElement>("[data-rename-input]")?.select();
  });
  onClick("[data-cancel-rename]", () => {
    renamingAccountIndex = null;
    render(currentState);
  });
  onSubmit("[data-rename-form]", async (form) => {
    await sendRuntimeMessage<PopupState>({
      type: "wallet_rename_account",
      index: Number(form.dataset.renameForm),
      name: value("[data-rename-input]")
    });
    renamingAccountIndex = null;
    await refresh(null);
  });
  onClick("[data-delete-account]", (button) =>
    openOverlay({ kind: "deleteAccount", index: Number(button.dataset.deleteAccount) })
  );
  onClick("[data-confirm-delete-account]", (button) => {
    overlay = null;
    void withErrorFlash(async () => {
      await sendRuntimeMessage<PopupState>({
        type: "wallet_remove_account",
        index: Number(button.dataset.confirmDeleteAccount)
      });
      await refresh({ tone: "info", message: "Account removed." });
    });
  });
}

function bindNames(): void {
  onClick("[data-names-retry]", () => void names.open());
  onClick("[data-names-back]", () => names.back());
  onClick("[data-name-open]", (row) => names.openName(row.dataset.nameOpen!));
  onClick("[data-name-renew]", (row) => names.openOffer(row.dataset.nameRenew!));
  onClick("[data-name-term]", (row) => names.chooseTerm(row.dataset.nameTerm as NameTerm));
  onClick("[data-name-pictures]", (row) => void names.openPictures(row.dataset.namePictures!));
  onClick("[data-name-picture]", (row) => void names.pickPicture(Number(row.dataset.namePicture)));
  onClick("[data-name-choose]", (row) => void names.review({ kind: "choose", name: row.dataset.nameChoose! }));
  onClick("[data-name-unpicture]", (row) => void names.review({ kind: "unpicture", name: row.dataset.nameUnpicture! }));
  onClick("[data-name-approve]", () => void names.approve());
  onClick("[data-name-review]", () => {
    if (names.step.at === "offer") void names.review(names.step.change);
  });
  onClick("[data-name-send]", () => void names.send());
  onSubmit("#name-form", () => names.lookUp(value("#name-text")));
  onSubmit("#picture-form", () => names.lookUpPicture(value("#picture-text")));
}

function bindStaking(): void {
  onClick("[data-staking-retry]", () => void staking.load());
  onClick("[data-staking-back]", () => staking.back());
  onClick("[data-staking-more]", () => staking.showMore());
  onClick("[data-stake-choose]", () => staking.openChoice());
  onClick("[data-stake-validator]", (row) => staking.openValidator(row.dataset.stakeValidator!));
  onClick("[data-stake-add]", () => staking.openAmount("stake"));
  onClick("[data-stake-out]", () => staking.openAmount("takeOut"));
  onClick("[data-stake-collect]", (row) => void staking.review({ kind: "collect", validator: row.dataset.stakeCollect! }));
  onClick("[data-stake-fetch]", (row) => void staking.review({ kind: "fetch", id: Number(row.dataset.stakeFetch) }));
  onClick("[data-stake-most]", (button) => {
    root.querySelector<HTMLInputElement>("#stake-amount")!.value = button.dataset.stakeMost!;
  });
  onClick("[data-stake-everything]", () => void staking.enter(null));
  onClick("[data-stake-allow]", () => void staking.allow());
  onClick("[data-stake-send]", () => void staking.send());
  onSubmit("#stake-form", () => staking.enter(value("#stake-amount")));
}

function bindContacts(state: PopupRuntimeState): void {
  const change = async (request: Parameters<typeof sendRuntimeMessage>[0], message: string) => {
    contacts = await sendRuntimeMessage<Contact[]>(request);
    overlay = null;
    setFlash(message, "success");
    render(state);
  };
  const add = (name: string, address: string) =>
    change({ type: "contacts_add", contact: { id: crypto.randomUUID(), name, address } }, "Contact saved.");

  onSubmit("#add-contact-form", async () => {
    const name = value("#contact-name");
    const address = value("#contact-address");
    if (!name || !address) {
      setFlash("Name and address are required.", "warning");
    } else if (isValidXianAddress(address)) {
      await add(name, address);
    } else {
      openOverlay({ kind: "contact", name, address });
    }
  });
  onClick("[data-confirm-contact]", () => {
    if (overlay?.kind === "contact") {
      const { name, address } = overlay;
      void withErrorFlash(() => add(name, address));
    }
  });
  onClick("[data-delete-contact]", (button) => openOverlay({ kind: "deleteContact", id: button.dataset.deleteContact! }));
  onClick("[data-confirm-delete-contact]", (button) => {
    const id = button.dataset.confirmDeleteContact!;
    void withErrorFlash(() => change({ type: "contacts_remove", id }, "Contact removed."));
  });
}

function bindNetworks(state: PopupRuntimeState): void {
  const change = (message: string, request: Parameters<typeof sendRuntimeMessage>[0]) =>
    withErrorFlash(async () => {
      await sendRuntimeMessage<PopupState>(request);
      networkDraft = null;
      overlay = null;
      await refresh({ tone: "success", message });
    });
  const edit = (draft: NetworkDraft | null) => {
    networkDraft = draft;
    clearFlash();
    render(state);
  };
  onClick("[data-new-network]", () => edit(defaultNetworkDraft(state)));
  onClick("[data-edit-network]", (button) => {
    const preset = state.networkPresets.find((item) => item.id === button.dataset.editNetwork);
    if (preset) {
      edit(draftFromPreset(preset));
    }
  });
  onClick("[data-cancel-network]", () => edit(null));
  onClick("[data-switch-network]", (row) => {
    const presetId = row.dataset.switchNetwork!;
    if (presetId !== state.activeNetworkId) {
      void change("Network switched.", { type: "wallet_switch_network", presetId });
    }
  });
  onClick("[data-delete-network]", (button) => openOverlay({ kind: "deleteNetwork", id: button.dataset.deleteNetwork! }));
  onClick("[data-confirm-delete-network]", (button) => {
    void change("Network deleted.", {
      type: "wallet_remove_network_preset",
      presetId: button.dataset.confirmDeleteNetwork!
    });
  });
  onSubmit("#network-form", async () => {
    await change("Network saved.", {
      type: "wallet_save_network_preset",
      id: networkDraft?.id,
      name: value("#network-name"),
      chainId: value("#network-chain-id") || undefined,
      rpcUrl: value("#network-rpc-url"),
      dashboardUrl: value("#network-dashboard-url") || undefined,
      dollarToken: value("#network-dollar-token") || undefined,
      allowInsecureHttp: checked("#network-allow-insecure-http"),
      makeActive: checked("#network-make-active")
    });
  });
}

function bindSecrets(state: PopupRuntimeState): void {
  onSubmit("#export-form", async () => {
    const page = settingsPage;
    const secret = await sendRuntimeMessage<string>({
      type: page === "phrase" ? "wallet_reveal_mnemonic" : "wallet_reveal_private_key",
      password: value("#export-password")
    });
    // The user may have left the page while the key was derived.
    if (settingsPage === page) {
      revealedSecret = secret;
      render(state);
    }
  });
  onClick("[data-copy-secret]", (button) => void withErrorFlash(() => copySecret(button.dataset.copySecret!)));
  onClick("[data-hide-secrets]", () => {
    if (settingsPage === "phrase") {
      setPhraseUnsaved(false);
    }
    closeSettingsPage();
  });
  bindBackupFileChooser("#import-backup-file", "#import-backup-json");
  onSubmit("#import-wallet-form", () => importBackup("#import-backup-json", "#import-backup-password"));
  onSubmit("#export-wallet-form", async (form) => {
    if (!isRepeated("#backup-password", "#backup-confirm")) return;
    const backup = await sendRuntimeMessage<Record<string, unknown>>({
      type: "wallet_export",
      password: value("#backup-password")
    });
    downloadJsonText(JSON.stringify(backup, null, 2), `xian-wallet-backup-${new Date().toISOString().slice(0, 10)}.json`);
    form.reset();
    setFlash("Backup exported.", "success");
  });
  onClick("[data-confirm-remove]", () => void withErrorFlash(() => removeWalletAndApplyState(state.shellMode)));
}

function bindPreferences(state: PopupRuntimeState): void {
  onClick("[data-toggle-auto-lock]", () => {
    void withErrorFlash(async () => {
      const enabled = !autoLockEnabled;
      currentState = await sendRuntimeMessage<PopupRuntimeState>({ type: "wallet_set_auto_lock", enabled });
      autoLockEnabled = enabled;
      render(currentState);
    });
  });
  onClick("[data-currency-choice]", (row) => {
    saveCurrency({ currency: row.dataset.currencyChoice as FiatCurrency });
    render(state);
    void refreshXianPrice();
  });
  onClick("[data-theme-choice]", (row) => {
    saveTheme(row.dataset.themeChoice as Theme);
    render(state);
  });
  onClick("[data-shell-mode]", (row) => {
    const shellMode = row.dataset.shellMode as WalletShellMode;
    if (shellMode !== state.shellMode) {
      void withErrorFlash(() => switchShellMode(shellMode));
    }
  });
}

async function switchShellMode(shellMode: WalletShellMode): Promise<void> {
  currentState = await sendRuntimeMessage<PopupRuntimeState>({ type: "wallet_set_shell_mode", shellMode });
  if (shellMode === "sidePanel" && chrome.sidePanel?.open) {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.windowId) {
      await chrome.sidePanel.open({ windowId: tab.windowId });
      window.close();
      return;
    }
  }
  setFlash(
    shellMode === "sidePanel" ? "The toolbar button now opens the side panel." : "The toolbar button now opens the popup.",
    "success"
  );
  render(currentState);
}

/* ── Unsaved recovery phrase ───────────────────────────────── */

const PHRASE_UNSAVED_KEY = "xian-phrase-unsaved";

/** Only a reminder for this browser, so it lives next to the theme and not in the wallet. */
function isPhraseUnsaved(): boolean {
  return localStorage.getItem(PHRASE_UNSAVED_KEY) !== null;
}

/**
 * The setup is over but no network answered yet. A popup closes when its user looks up the address of a node,
 * so this outlives it.
 */
const CONNECTING_KEY = "xian-connecting";
const RESTORED = "restored";

/** The wallet is made, or was made, for the account of a file. */
function accountFileWaits(): boolean {
  return localStorage.getItem(ACCOUNT_FILE_WAITS_KEY) !== null;
}

function setPhraseUnsaved(unsaved: boolean): void {
  if (unsaved) {
    localStorage.setItem(PHRASE_UNSAVED_KEY, "1");
  } else {
    localStorage.removeItem(PHRASE_UNSAVED_KEY);
  }
}

/* ── DOM helpers ───────────────────────────────────────────── */

function value(selector: string): string {
  const element =
    root.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector);
  if (!element) {
    return "";
  }
  return element.value.trim();
}

function checked(selector: string): boolean {
  const element = root.querySelector<HTMLInputElement>(selector);
  return Boolean(element?.checked);
}

function formatError(error: unknown): string {
  if (error instanceof Error) {
    const msg = error.message;
    const data = (error as Error & { data?: unknown }).data;
    if (data && typeof data === "object") {
      const obj = data as Record<string, unknown>;
      const dataStr =
        "error" in obj && typeof obj.error === "string"
          ? obj.error
          : JSON.stringify(data);
      return msg ? `${msg}: ${dataStr}` : dataStr;
    }
    return msg || "Unknown error";
  }
  return String(error) || "Unknown error";
}

function isMissingContractError(error: unknown): boolean {
  const message = formatError(error);
  return /Module\s.+\snot found/is.test(message);
}

/* ── Init ──────────────────────────────────────────────────── */

chrome.runtime.onMessage.addListener(
  (message: unknown) => {
    const runtimeMessage =
      typeof message === "object" && message !== null
        ? (message as { type?: unknown; approvalId?: unknown })
        : null;
    if (
      runtimeMessage?.type === "approval_notify" &&
      typeof runtimeMessage.approvalId === "string"
    ) {
      void openArrivedApproval(runtimeMessage.approvalId);
      return;
    }
    if (isWalletActivityChangedMessage(message)) {
      handleWalletActivityChanged(message);
    }
  }
);

chrome.storage.onChanged.addListener(
  (changes: Record<string, unknown>, areaName: string) => {
    if (areaName === "local" && walletStorageSigningContextChanged(changes[STORAGE_KEY])) {
      void refresh(null);
      return;
    }
    if (areaName === "local" && walletStorageConnectionsChanged(changes[STORAGE_KEY])) {
      void refresh();
      return;
    }
    if (areaName === "session" && SESSION_STORAGE_KEY in changes) {
      void reconcileLockedState();
    }
  }
);

window.addEventListener("beforeunload", () => {
  if (autoLockRefreshTimer) {
    clearTimeout(autoLockRefreshTimer);
    autoLockRefreshTimer = null;
  }
  void clearBalanceSubscriptions();
});

root.innerHTML = renderLoadingScreen();
bindOverlayDismissal();
watchPress();

async function initializePopup(): Promise<void> {
  try {
    autoLockEnabled = await sendRuntimeMessage<boolean>({
      type: "wallet_get_auto_lock"
    });
  } catch {
    autoLockEnabled = DEFAULT_AUTO_LOCK;
  }
  try {
    await refresh(null);
  } catch (error) {
    if (!currentState) root.innerHTML = renderProblemScreen(error instanceof Error ? error.message : String(error));
  }
}

void initializePopup();
setInterval(() => { if (!document.hidden) void refreshBalances(); }, READ_BALANCES_EVERY_MS);
