import { encodeRuntime } from "@xian-tech/client";
import type { XianProviderRequest } from "@xian-tech/provider";

/** Several times the largest contract deployment the chain accepts. */
const MAX_REQUEST_CHARACTERS = 1024 * 1024;

/** How long an answer waits for the page that asked; pages poll twice a second. */
export const UNCOLLECTED_ANSWER_TTL_MS = 10 * 60 * 1000;

function plainEntries(value: object): [string, unknown][] {
  return Object.entries(value)
    .filter(([, entry]) => entry !== undefined)
    .map(([key, entry]) => [key, plainValue(entry)]);
}

function plainValue(value: unknown): unknown {
  if (value instanceof Uint8Array) {
    return JSON.parse(encodeRuntime(value));
  }
  if (Array.isArray(value) && Object.keys(value).length === value.length) {
    return value.map(plainValue);
  }
  if (Object.prototype.toString.call(value) === "[object Object]") {
    return Object.fromEntries(plainEntries(value as object));
  }
  if (typeof value === "object" && value !== null) {
    throw new TypeError("provider request contains an unsupported value");
  }
  return value;
}

/**
 * The request as the plain values that survive the wallet's storage. Pages send
 * structured clones, which also carry dates, maps, typed arrays and arrays with
 * named properties; the rule check, the review and the signature must all read
 * the same data.
 */
export function plainProviderRequest(request: XianProviderRequest): XianProviderRequest {
  const plain = plainValue(request) as XianProviderRequest;
  const text = JSON.stringify(plain, (_key, value: unknown) =>
    typeof value === "bigint" ? value.toString() : value);
  if (text.length > MAX_REQUEST_CHARACTERS) {
    throw new RangeError("provider request is too large");
  }
  return plain;
}
