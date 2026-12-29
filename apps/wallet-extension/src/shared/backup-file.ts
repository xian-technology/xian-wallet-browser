import type { WalletBackup } from "@xian-tech/wallet-core";

/** The encrypted file of one account, not that of a whole wallet. */
export function isAccountFile(text: string): boolean {
  return /"kind"\s*:\s*"xian-account-(master|backup)-encrypted"/.test(text);
}

export function parseWalletBackupJson(text: string): WalletBackup {
  const trimmed = text.trim();
  if (!trimmed) {
    throw new Error("Paste backup JSON first.");
  }

  let backup: unknown;
  try {
    backup = JSON.parse(trimmed);
  } catch {
    throw new Error("Invalid backup JSON.");
  }

  if (!backup || typeof backup !== "object") {
    throw new Error("Invalid backup JSON.");
  }

  const candidate = backup as {
    version?: unknown;
    kind?: unknown;
  };
  if (![2, 3].includes(candidate.version as number) || candidate.kind !== "xian-wallet-backup") {
    throw new Error("Invalid backup JSON.");
  }

  return backup as WalletBackup;
}

export function downloadJsonText(text: string, filename: string): void {
  const blob = new Blob([text], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
