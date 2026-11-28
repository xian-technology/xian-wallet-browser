import { generateMnemonic, mnemonicToSeed, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { decodeRuntime, Ed25519Signer, isValidEd25519Key } from "@xian-tech/client";

import type {
  EncryptedWalletBackup,
  WalletBackup,
  WalletBackupPayload,
  WalletSeedSource
} from "./types.js";

const ENCODER = new TextEncoder();
const DECODER = new TextDecoder();
export const WALLET_KDF_ITERATIONS = 600_000;
export const LEGACY_WALLET_KDF_ITERATIONS = 250_000;
export const MAX_WALLET_KDF_ITERATIONS = 2_000_000;
const ITERATIONS = WALLET_KDF_ITERATIONS;

export function isValidWalletKdfIterations(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) &&
    value >= LEGACY_WALLET_KDF_ITERATIONS && value <= MAX_WALLET_KDF_ITERATIONS;
}

export function assertWalletKdfIterations(iterations: number): void {
  if (!isValidWalletKdfIterations(iterations)) {
    throw new Error("invalid wallet encryption parameters");
  }
}

function decodeWalletSalt(value: string): Uint8Array {
  const salt = base64ToBytes(value);
  if (salt.length !== 16) {
    throw new Error("invalid wallet encryption parameters");
  }
  return salt;
}
const SESSION_KEY_LENGTH = 32;
const MNEMONIC_STRENGTH_BY_WORD_COUNT = new Map<number, number>([
  [12, 128],
  [15, 160],
  [18, 192],
  [21, 224],
  [24, 256]
]);

function getWebCrypto(): Crypto {
  if (globalThis.crypto?.subtle) {
    return globalThis.crypto;
  }
  throw new Error("Web Crypto API is not available");
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return Uint8Array.from(bytes).buffer;
}

function bytesToHex(bytes: Uint8Array): string {
  return [...bytes]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function deriveKey(
  password: string,
  salt: Uint8Array,
  iterations: number = ITERATIONS
): Promise<CryptoKey> {
  assertWalletKdfIterations(iterations);
  const passwordKey = await getWebCrypto().subtle.importKey(
    "raw",
    ENCODER.encode(password),
    "PBKDF2",
    false,
    ["deriveKey"]
  );
  return getWebCrypto().subtle.deriveKey(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      iterations,
      salt: toArrayBuffer(salt)
    },
    passwordKey,
    {
      name: "AES-GCM",
      length: 256
    },
    false,
    ["encrypt", "decrypt"]
  );
}

async function deriveSessionKeyBytes(
  password: string,
  salt: Uint8Array,
  iterations: number = ITERATIONS
): Promise<Uint8Array> {
  assertWalletKdfIterations(iterations);
  const passwordKey = await getWebCrypto().subtle.importKey(
    "raw",
    ENCODER.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const derivedBits = await getWebCrypto().subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      iterations,
      salt: toArrayBuffer(salt)
    },
    passwordKey,
    SESSION_KEY_LENGTH * 8
  );
  return new Uint8Array(derivedBits);
}

async function importSessionKey(sessionKey: string): Promise<CryptoKey> {
  const bytes = base64ToBytes(sessionKey);
  if (bytes.length !== SESSION_KEY_LENGTH) {
    throw new Error("wallet session key must be 32 bytes");
  }
  return getWebCrypto().subtle.importKey(
    "raw",
    toArrayBuffer(bytes),
    {
      name: "AES-GCM",
      length: 256
    },
    false,
    ["encrypt", "decrypt"]
  );
}

async function encryptText(value: string, password: string): Promise<string> {
  const salt = getWebCrypto().getRandomValues(new Uint8Array(16));
  const iv = getWebCrypto().getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt);
  const ciphertext = new Uint8Array(
    await getWebCrypto().subtle.encrypt(
      { name: "AES-GCM", iv: toArrayBuffer(iv) },
      key,
      toArrayBuffer(ENCODER.encode(value))
    )
  );
  return JSON.stringify({
    algorithm: "AES-GCM",
    iterations: ITERATIONS,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(ciphertext)
  });
}

async function decryptText(payload: string, password: string): Promise<string> {
  const parsed = JSON.parse(payload) as {
    iterations?: number;
    salt: string;
    iv: string;
    ciphertext: string;
  };
  // Metadata-free payloads were written with the original work factor.
  const iterations = parsed.iterations === undefined
    ? LEGACY_WALLET_KDF_ITERATIONS
    : parsed.iterations;
  const salt = decodeWalletSalt(parsed.salt);
  const iv = base64ToBytes(parsed.iv);
  const ciphertext = base64ToBytes(parsed.ciphertext);
  if (iv.length !== 12 || ciphertext.length < 16) {
    throw new Error("invalid wallet encryption parameters");
  }
  const key = await deriveKey(password, salt, iterations);
  try {
    const plaintext = await getWebCrypto().subtle.decrypt(
      { name: "AES-GCM", iv: toArrayBuffer(iv) },
      key,
      toArrayBuffer(ciphertext)
    );
    return DECODER.decode(plaintext);
  } catch {
    throw new Error("invalid password");
  }
}

async function encryptTextWithSessionKey(
  value: string,
  sessionKey: string
): Promise<string> {
  const iv = getWebCrypto().getRandomValues(new Uint8Array(12));
  const key = await importSessionKey(sessionKey);
  const ciphertext = new Uint8Array(
    await getWebCrypto().subtle.encrypt(
      { name: "AES-GCM", iv: toArrayBuffer(iv) },
      key,
      toArrayBuffer(ENCODER.encode(value))
    )
  );
  return JSON.stringify({
    algorithm: "AES-GCM",
    keySource: "wallet-session-key",
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(ciphertext)
  });
}

async function decryptTextWithSessionKey(
  payload: string,
  sessionKey: string
): Promise<string> {
  const parsed = JSON.parse(payload) as {
    keySource?: string;
    iv: string;
    ciphertext: string;
  };
  if (parsed.keySource !== "wallet-session-key") {
    throw new Error("payload is not encrypted with a wallet session key");
  }
  const key = await importSessionKey(sessionKey);
  try {
    const plaintext = await getWebCrypto().subtle.decrypt(
      { name: "AES-GCM", iv: toArrayBuffer(base64ToBytes(parsed.iv)) },
      key,
      toArrayBuffer(base64ToBytes(parsed.ciphertext))
    );
    return DECODER.decode(plaintext);
  } catch {
    throw new Error("invalid password");
  }
}

function assertMnemonicWordCount(wordCount: number): void {
  if (!MNEMONIC_STRENGTH_BY_WORD_COUNT.has(wordCount)) {
    throw new Error("mnemonic word count must be one of 12, 15, 18, 21, or 24");
  }
}

export function normalizePrivateKeyInput(value?: string): string | undefined {
  if (!value) {
    return undefined;
  }
  const normalized = value.trim().replace(/^0x/, "").toLowerCase();
  if (!isValidEd25519Key(normalized)) {
    throw new Error("private key must be a 32-byte hex seed");
  }
  return normalized;
}

export function normalizeMnemonicInput(value?: string): string | undefined {
  if (!value) {
    return undefined;
  }
  const normalized = value
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((part) => part.length > 0)
    .join(" ");
  if (normalized.length === 0) {
    return undefined;
  }
  if (!validateMnemonic(normalized, wordlist)) {
    throw new Error("mnemonic must be a valid BIP39 English phrase");
  }
  return normalized;
}

export function generateMnemonicPhrase(wordCount: number = 12): string {
  assertMnemonicWordCount(wordCount);
  return generateMnemonic(wordlist, MNEMONIC_STRENGTH_BY_WORD_COUNT.get(wordCount) ?? 128);
}

export async function derivePrivateKeyFromMnemonic(
  mnemonic: string,
  accountIndex: number = 0
): Promise<string> {
  if (!Number.isInteger(accountIndex) || accountIndex < 0 || accountIndex > 0xffffffff) {
    throw new Error("account index must be an integer between 0 and 4294967295");
  }
  const normalized = normalizeMnemonicInput(mnemonic);
  if (!normalized) {
    throw new Error("mnemonic must be a valid BIP39 English phrase");
  }
  const seed = await mnemonicToSeed(normalized);
  const context = ENCODER.encode("xian-wallet-seed-v2");
  const indexBytes = new Uint8Array(4);
  new DataView(indexBytes.buffer).setUint32(0, accountIndex, false);
  const buffer = new Uint8Array(seed.length + context.length + 4);
  buffer.set(seed, 0);
  buffer.set(context, seed.length);
  buffer.set(indexBytes, seed.length + context.length);
  const digest = await getWebCrypto().subtle.digest(
    "SHA-256",
    toArrayBuffer(buffer)
  );
  return bytesToHex(new Uint8Array(digest));
}

export async function createWalletSecret(input?: {
  privateKey?: string;
  mnemonic?: string;
  createWithMnemonic?: boolean;
  mnemonicWordCount?: number;
}): Promise<{
  privateKey: string;
  mnemonic?: string;
  generatedMnemonic?: string;
  seedSource: WalletSeedSource;
  mnemonicWordCount?: number;
}> {
  const normalizedPrivateKey = normalizePrivateKeyInput(input?.privateKey);
  const normalizedMnemonic = normalizeMnemonicInput(input?.mnemonic);

  if (normalizedPrivateKey && normalizedMnemonic) {
    throw new Error("provide either a private key or a mnemonic, not both");
  }

  if (normalizedMnemonic || input?.createWithMnemonic) {
    const mnemonic =
      normalizedMnemonic ??
      generateMnemonicPhrase(input?.mnemonicWordCount ?? 12);
    const privateKey = await derivePrivateKeyFromMnemonic(mnemonic);
    return {
      privateKey,
      mnemonic,
      generatedMnemonic: normalizedMnemonic ? undefined : mnemonic,
      seedSource: "mnemonic",
      mnemonicWordCount: mnemonic.split(" ").length
    };
  }

  return {
    privateKey: normalizedPrivateKey ?? new Ed25519Signer().privateKey,
    seedSource: "privateKey"
  };
}

export function createPrivateKey(privateKey?: string): string {
  return normalizePrivateKeyInput(privateKey) ?? new Ed25519Signer().privateKey;
}

export async function encryptPrivateKey(
  privateKey: string,
  password: string
): Promise<string> {
  return encryptText(privateKey, password);
}

export async function decryptPrivateKey(
  payload: string,
  password: string
): Promise<string> {
  const privateKey = normalizePrivateKeyInput(await decryptText(payload, password));
  if (!privateKey) {
    throw new Error("missing private key after decryption");
  }
  return privateKey;
}

export async function createWalletSessionKey(password: string): Promise<{
  walletEncryptionSalt: string;
  walletEncryptionIterations: number;
  sessionKey: string;
}> {
  const walletEncryptionSalt = bytesToBase64(
    getWebCrypto().getRandomValues(new Uint8Array(16))
  );
  return {
    walletEncryptionSalt,
    walletEncryptionIterations: ITERATIONS,
    sessionKey: await deriveWalletSessionKey(password, walletEncryptionSalt, ITERATIONS)
  };
}

export async function deriveWalletSessionKey(
  password: string,
  walletEncryptionSalt: string,
  iterations: number = LEGACY_WALLET_KDF_ITERATIONS
): Promise<string> {
  const sessionKeyBytes = await deriveSessionKeyBytes(
    password,
    decodeWalletSalt(walletEncryptionSalt),
    iterations
  );
  return bytesToBase64(sessionKeyBytes);
}

export async function encryptSecretTextWithSessionKey(
  value: string,
  sessionKey: string
): Promise<string> {
  return encryptTextWithSessionKey(value, sessionKey);
}

export async function decryptSecretTextWithSessionKey(
  payload: string,
  sessionKey: string
): Promise<string> {
  return decryptTextWithSessionKey(payload, sessionKey);
}

export async function encryptPrivateKeyWithSessionKey(
  privateKey: string,
  sessionKey: string
): Promise<string> {
  const normalized = normalizePrivateKeyInput(privateKey);
  if (!normalized) {
    throw new Error("private key must be a 32-byte hex seed");
  }
  return encryptTextWithSessionKey(normalized, sessionKey);
}

export async function decryptPrivateKeyWithSessionKey(
  payload: string,
  sessionKey: string
): Promise<string> {
  const privateKey = normalizePrivateKeyInput(
    await decryptTextWithSessionKey(payload, sessionKey)
  );
  if (!privateKey) {
    throw new Error("missing private key after decryption");
  }
  return privateKey;
}

export async function encryptMnemonic(
  mnemonic: string,
  password: string
): Promise<string> {
  const normalized = normalizeMnemonicInput(mnemonic);
  if (!normalized) {
    throw new Error("mnemonic must be a valid BIP39 English phrase");
  }
  return encryptText(normalized, password);
}

export async function decryptMnemonic(
  payload: string,
  password: string
): Promise<string> {
  const mnemonic = normalizeMnemonicInput(await decryptText(payload, password));
  if (!mnemonic) {
    throw new Error("missing mnemonic after decryption");
  }
  return mnemonic;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isEncryptedWalletBackup(value: unknown): value is EncryptedWalletBackup {
  return (
    isRecord(value) &&
    (value.version === 2 || value.version === 3) &&
    value.kind === "xian-wallet-backup" &&
    isRecord(value.encryption) &&
    value.encryption.algorithm === "AES-256-GCM" &&
    value.encryption.kdf === "PBKDF2-SHA256" &&
    typeof value.encryption.iterations === "number" &&
    typeof value.encryption.salt === "string" &&
    typeof value.encryption.iv === "string" &&
    typeof value.ciphertext === "string"
  );
}

function assertWalletBackupPayload(value: unknown): WalletBackupPayload {
  if (!isRecord(value) || value.version !== 1 || typeof value.type !== "string") {
    throw new Error("invalid wallet backup");
  }
  if (value.type !== "mnemonic" && value.type !== "privateKey") {
    throw new Error("invalid wallet backup seed type");
  }
  return value as unknown as WalletBackupPayload;
}

export async function encryptWalletBackupPayload(
  backup: WalletBackupPayload,
  password: string
): Promise<EncryptedWalletBackup> {
  const encrypted = JSON.parse(
    await encryptText(JSON.stringify(backup, (_name, value) =>
      typeof value === "bigint" ? { __big_int__: value.toString() } : value
    ), password)
  ) as {
    algorithm: string;
    iterations: number;
    salt: string;
    iv: string;
    ciphertext: string;
  };
  return {
    version: backup.accountVault ? 3 : 2,
    kind: "xian-wallet-backup",
    encryption: {
      algorithm: "AES-256-GCM",
      kdf: "PBKDF2-SHA256",
      iterations: encrypted.iterations,
      salt: encrypted.salt,
      iv: encrypted.iv
    },
    ciphertext: encrypted.ciphertext
  };
}

export async function decryptWalletBackup(
  backup: WalletBackup,
  password: string
): Promise<WalletBackupPayload> {
  if (!isEncryptedWalletBackup(backup)) {
    throw new Error("invalid wallet backup");
  }

  if (!isValidWalletKdfIterations(backup.encryption.iterations)) {
    throw new Error("invalid wallet backup encryption parameters");
  }

  const encryptedText = JSON.stringify({
    algorithm: "AES-GCM",
    iterations: backup.encryption.iterations,
    salt: backup.encryption.salt,
    iv: backup.encryption.iv,
    ciphertext: backup.ciphertext
  });
  try {
    const payload = assertWalletBackupPayload(
      decodeRuntime(await decryptText(encryptedText, password))
    );
    if ((backup.version === 3) !== Boolean(payload.accountVault)) throw new Error("wallet backup version does not match account custody data");
    return payload;
  } catch (error) {
    if (error instanceof Error && error.message === "invalid password") {
      throw error;
    }
    throw new Error("invalid wallet backup");
  }
}

export async function encryptMnemonicWithSessionKey(
  mnemonic: string,
  sessionKey: string
): Promise<string> {
  const normalized = normalizeMnemonicInput(mnemonic);
  if (!normalized) {
    throw new Error("mnemonic must be a valid BIP39 English phrase");
  }
  return encryptTextWithSessionKey(normalized, sessionKey);
}

export async function decryptMnemonicWithSessionKey(
  payload: string,
  sessionKey: string
): Promise<string> {
  const mnemonic = normalizeMnemonicInput(
    await decryptTextWithSessionKey(payload, sessionKey)
  );
  if (!mnemonic) {
    throw new Error("missing mnemonic after decryption");
  }
  return mnemonic;
}

export function truncateAddress(address?: string): string {
  if (!address) {
    return "not available";
  }
  if (address.length <= 12) {
    return address;
  }
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

export function isUnsafeMessageToSign(message: string): boolean {
  if (message.length === 0 || message.length > 10_000) {
    return true;
  }
  try {
    const parsed = JSON.parse(message) as Record<string, unknown>;
    if (typeof parsed !== "object" || parsed == null) {
      return false;
    }
    return ["payload", "metadata", "chain_id", "contract", "function", "kwargs"].some(
      (key) => key in parsed
    );
  } catch {
    return false;
  }
}
