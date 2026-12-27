import type { XianWatchAssetRequest } from "@xian-tech/provider";

const MAX_TEXT = 256;
/** As much as a token can store on the chain in one transaction. */
const MAX_ICON = 128 * 1024;

function text(value: unknown, field: string, limit: number): string | undefined {
  if (value == null) {
    return undefined;
  }
  if (typeof value !== "string" || value.length > limit) {
    throw new TypeError(`asset ${field} must be a text of at most ${limit} characters`);
  }
  return value.trim() || undefined;
}

/**
 * The token a site wants to add. It is stored in the wallet's state for good,
 * so a site must not make that state too large to be read or written again.
 */
export function parseWatchedAsset(params: Record<string, unknown>): XianWatchAssetRequest["options"] {
  if (params.type != null && params.type !== "token") {
    throw new TypeError("only assets of type 'token' are supported");
  }
  const { contract, name, symbol, icon, decimals } = (params.options ?? {}) as Record<string, unknown>;
  const contractName = typeof contract === "string" ? contract.trim() : "";
  if (!/^[a-zA-Z][a-zA-Z0-9_]{0,254}$/.test(contractName)) {
    throw new TypeError("asset contract must be a contract name");
  }
  if (decimals != null && !(Number.isSafeInteger(decimals) && (decimals as number) >= 0)) {
    throw new TypeError("asset decimals must be a non-negative integer");
  }
  return {
    contract: contractName,
    name: text(name, "name", MAX_TEXT),
    symbol: text(symbol, "symbol", MAX_TEXT),
    icon: text(icon, "icon", MAX_ICON),
    decimals: (decimals ?? undefined) as number | undefined
  };
}
