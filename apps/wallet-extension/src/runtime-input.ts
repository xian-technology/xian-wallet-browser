import { fixed, NO_COMMAS, parseContractJson } from "@xian-tech/client";

export type RuntimeFixed = { __fixed__: string };
type RuntimeBigInt = { __big_int__: string };
export type RuntimeNumeric = number | RuntimeBigInt | RuntimeFixed;
export type RuntimeArgType =
  | "str"
  | "int"
  | "decimal"
  | "bool"
  | "dict"
  | "list"
  | "datetime"
  | "timedelta"
  | "Any";

/** The contract's annotations that a call form has its own input for. */
const ARG_TYPES = new Map<string, RuntimeArgType>([
  ["int", "int"],
  ["decimal", "decimal"],
  ["bool", "bool"],
  ["dict", "dict"],
  ["list", "list"],
  ["datetime.datetime", "datetime"],
  ["datetime.timedelta", "timedelta"],
  ["Any", "Any"]
]);

/** A contract may also say what a list or dict holds: `list[str]` is entered like `list`. */
export function argTypeOf(annotation: string): RuntimeArgType {
  return ARG_TYPES.get(annotation.split("[", 1)[0]!) ?? "str";
}

const INTEGER_PATTERN = /^-?\d+$/;
const DATETIME_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;
const XIAN_ADDRESS_PATTERN = /^[0-9a-fA-F]{64}$/;
const XIAN_CONTRACT_NAME_PATTERN = /^(?:currency|con_[a-z0-9_]+)$/;

function parseFixedInput(value: string): RuntimeFixed | null {
  try {
    return fixed(value.trim());
  } catch {
    return null;
  }
}

export function isRecognizedXianRecipient(value: string): boolean {
  return (
    XIAN_ADDRESS_PATTERN.test(value) || XIAN_CONTRACT_NAME_PATTERN.test(value)
  );
}

export function parseIntegerInput(value: string): number | RuntimeBigInt | null {
  const trimmed = value.trim();
  if (!INTEGER_PATTERN.test(trimmed)) {
    return null;
  }
  const parsed = BigInt(trimmed);
  if (parsed <= -(1n << 512n) || parsed >= (1n << 512n)) return null;
  const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);
  const minSafe = BigInt(Number.MIN_SAFE_INTEGER);
  return parsed >= minSafe && parsed <= maxSafe ? Number(parsed) : { __big_int__: parsed.toString() };
}

/** Manual fee limits cross the extension boundary as JavaScript numbers. */
export function parseManualChi(value: string): number | null {
  const parsed = parseIntegerInput(value);
  return typeof parsed === "number" && parsed > 0 ? parsed : null;
}

export function parseRuntimeNumberInput(value: string): RuntimeNumeric | null {
  const trimmed = value.trim();
  if (INTEGER_PATTERN.test(trimmed)) {
    return parseIntegerInput(trimmed);
  }
  return parseFixedInput(trimmed);
}

export function isPositiveRuntimeAmount(value: RuntimeNumeric): boolean {
  if (typeof value === "number") {
    return value > 0;
  }
  if ("__big_int__" in value) return !value.__big_int__.startsWith("-");
  return value.__fixed__ !== "0" && !value.__fixed__.startsWith("-");
}

/** The decimal spelling of a parsed runtime number. */
export function runtimeNumericText(value: RuntimeNumeric): string {
  if (typeof value === "number") {
    return String(value);
  }
  return "__big_int__" in value ? value.__big_int__ : value.__fixed__;
}

/** Read as entered: contract time is UTC, with no time zone to convert from. */
function parseDatetimeInput(value: string): { __time__: number[] } {
  const parts = DATETIME_PATTERN.exec(value.trim());
  if (!parts) throw new Error("Enter a date and time.");
  return { __time__: parts.slice(1).map((part) => Number(part ?? 0)) };
}

function parseTimedeltaInput(value: string): { __delta__: [number, number] } {
  const seconds = parseIntegerInput(value);
  if (typeof seconds !== "number") throw new Error("Enter a whole number of seconds.");
  const days = Math.floor(seconds / 86_400);
  return { __delta__: [days, seconds - days * 86_400] };
}

function parseDecimalInput(value: string): RuntimeFixed {
  const parsed = parseFixedInput(value);
  if (parsed == null) throw new Error(value.includes(",") ? NO_COMMAS : "Enter a number.");
  return parsed;
}

function parseJsonInput(value: string): ReturnType<typeof parseContractJson> {
  try {
    return parseContractJson(value);
  } catch {
    throw new Error('Enter JSON, like {"key": 1} or [1, 2].');
  }
}

/** A call's arguments. Names are the contract's data, so also `__proto__` is one. */
export function parseArguments(args: Array<{ name: string; type: RuntimeArgType; value: string }>): Record<string, unknown> {
  const kwargs = Object.create(null) as Record<string, unknown>;
  for (const { name, type, value } of args) {
    if (!name) continue;
    try {
      kwargs[name] = parseArgValue(value, type);
    } catch (error) {
      throw new Error(`${name}: ${error instanceof Error ? error.message : `Enter a ${type}.`}`);
    }
  }
  return kwargs;
}

export function parseArgValue(val: string, type: RuntimeArgType): unknown {
  switch (type) {
    case "str":
    case "Any":
      return val;
    case "int": {
      const integer = parseIntegerInput(val);
      if (integer == null) throw new Error("Enter an integer within the 512-bit limit.");
      return integer;
    }
    case "decimal":
      return parseDecimalInput(val);
    case "bool":
      return val.toLowerCase() === "true" || val === "1";
    case "dict":
    case "list":
      return parseJsonInput(val);
    case "datetime":
      return parseDatetimeInput(val);
    case "timedelta":
      return parseTimedeltaInput(val);
  }
}
