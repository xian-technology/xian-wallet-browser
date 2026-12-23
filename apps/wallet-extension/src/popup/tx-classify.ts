import { formatNumber } from "@xian-tech/wallet-core";

import { formatBalance } from "../shared/format";
import { ICONS } from "../shared/icons";
import type { StoredLocalActivityTx } from "../shared/storage";

/**
 * Transaction activity row returned by the `/txs_by_sender` RPC. Fields are
 * kept optional where the backend has historically omitted them.
 */
export interface ActivityTx {
  tx_hash: string;
  contract: string;
  function: string;
  sender: string;
  success: boolean;
  chi_used?: number | null;
  created_at?: string | null;
  block_height?: number | null;
  block_hash?: string | null;
  block_time?: string | number | null;
  tx_index?: number | null;
  nonce?: number | null;
  status_code?: number | null;
  result?: unknown;
  payload?: ActivityPayload | string | null;
  envelope?: unknown;
  local?: boolean;
  local_status?: StoredLocalActivityTx["local_status"];
}

export interface ActivityPayload {
  sender?: string;
  nonce?: number;
  contract?: string;
  function?: string;
  kwargs?: Record<string, unknown>;
  stamps_supplied?: number;
  [key: string]: unknown;
}

export type TxCategory =
  | "send"
  | "receive"
  | "swap"
  | "add_liquidity"
  | "remove_liquidity"
  | "create_token"
  | "approve"
  | "private_pool"
  | "contract";

export interface TxClassification {
  category: TxCategory;
  label: string;
  icon: string;
}

const DEX_CONTRACT = "con_dex";
const TOKEN_FACTORY_CONTRACT = "token_factory";

export function activityPayload(tx: ActivityTx): ActivityPayload | null {
  if (typeof tx.payload === "string") {
    try {
      const parsed = JSON.parse(tx.payload) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as ActivityPayload)
        : null;
    } catch {
      return null;
    }
  }
  return tx.payload ?? null;
}

export function activityKwargs(tx: ActivityTx): Record<string, unknown> {
  return activityPayload(tx)?.kwargs ?? {};
}

export function classifyTx(tx: ActivityTx): TxClassification {
  const contract = tx.contract ?? "";
  const fn = tx.function ?? "";
  const kwargs = activityKwargs(tx);

  if (contract === "con_native_shielded_pool" && (fn === "deposit" || fn === "pay" || fn === "withdraw")) {
    const labels = { deposit: "Private XIAN deposit", pay: "Private XIAN payment", withdraw: "Private XIAN withdrawal" };
    return { category: "private_pool", label: labels[fn], icon: ICONS.shieldCheck };
  }
  if (contract === "currency" && fn === "approve" && kwargs.to === "con_native_shielded_pool") {
    return { category: "approve", label: "Private XIAN deposit allowance", icon: ICONS.shieldCheck };
  }

  if (contract === TOKEN_FACTORY_CONTRACT && fn === "create_token") {
    return { category: "create_token", label: "Create token", icon: ICONS.sparkles };
  }

  if (contract === DEX_CONTRACT) {
    if (fn === "addLiquidity") {
      return { category: "add_liquidity", label: "Add liquidity", icon: ICONS.dropletPlus };
    }
    if (fn === "removeLiquidity") {
      return { category: "remove_liquidity", label: "Remove liquidity", icon: ICONS.dropletMinus };
    }
    if (fn.startsWith("swap")) {
      return { category: "swap", label: "Swap", icon: ICONS.repeat };
    }
  }

  if (fn === "transfer") {
    return { category: "send", label: "Send", icon: ICONS.arrowUp };
  }
  if (fn === "transfer_from") {
    return { category: "send", label: "Transfer from", icon: ICONS.arrowUp };
  }
  if (fn === "approve") {
    return { category: "approve", label: "Approve", icon: ICONS.shieldCheck };
  }

  return { category: "contract", label: "Contract call", icon: ICONS.zap };
}

export function formatTxAmount(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "bigint") {
    return formatNumber(value);
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return formatNumber(value);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed === "" ? null : formatBalance(trimmed, 18);
  }
  if (typeof value === "object" && value && "__fixed__" in (value as Record<string, unknown>)) {
    const fixed = (value as Record<string, unknown>).__fixed__;
    if (typeof fixed === "string" || typeof fixed === "number") {
      return formatTxAmount(fixed);
    }
  }
  if (typeof value === "object" && value && "__big_int__" in value && typeof value.__big_int__ === "string") {
    return value.__big_int__;
  }
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
}

/** A contract's own encoding of a moment: year, month, day, hour, minute, second, microsecond. Shown in the UTC it is entered in. */
function contractTime(value: object): string | null {
  const parts = (value as Record<string, unknown>).__time__;
  if (!Array.isArray(parts) || !parts.every(Number.isInteger)) return null;
  const [year = 0, month = 1, day = 1, hour = 0, minute = 0, second = 0] = parts as number[];
  const two = (...units: number[]) => units.map((unit) => String(unit).padStart(2, "0"));
  return `${[year, ...two(month, day)].join("-")} ${two(hour, minute, second).join(":")} UTC`;
}

export function formatTxArgValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string") return value;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (typeof value === "object" && "__fixed__" in (value as Record<string, unknown>)) {
    const fixed = (value as Record<string, unknown>).__fixed__;
    if (typeof fixed === "string" || typeof fixed === "number") return String(fixed);
  }
  try {
    return contractTime(value) ?? JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function formatTxTimestamp(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const parsed = Date.parse(trimmed);
    if (!Number.isNaN(parsed)) {
      return new Date(parsed).toLocaleString();
    }
    return trimmed;
  }
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const asMillis = raw > 1e12 ? raw : raw * 1000;
    return new Date(asMillis).toLocaleString();
  }
  return null;
}
