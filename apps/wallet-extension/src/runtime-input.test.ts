import { describe, expect, it, vi } from "vitest";

import {
  argTypeOf,
  isPositiveRuntimeAmount,
  runtimeNumericText,
  isRecognizedXianRecipient,
  parseArguments,
  parseArgValue,
  parseManualChi,
  parseRuntimeNumberInput
} from "./runtime-input";

describe("runtime input parsing", () => {
  it.each(["", "0", "-1", "5e4", "50000.1", "9007199254740993"])(
    "rejects a chi limit that is not a positive safe integer: %j",
    (input) => expect(parseManualChi(input)).toBeNull()
  );

  it("uses the whole manual chi limit", () => {
    expect(parseManualChi("1")).toBe(1);
    expect(parseManualChi(" 050000 ")).toBe(50000);
  });

  it("keeps integer amounts as JSON integers", () => {
    expect(parseRuntimeNumberInput("42")).toBe(42);
    expect(parseRuntimeNumberInput("9007199254740993")).toEqual({ __big_int__: "9007199254740993" });
  });

  it("encodes decimal amounts as runtime fixed values", () => {
    expect(parseRuntimeNumberInput("12.5")).toEqual({ __fixed__: "12.5" });
    expect(parseRuntimeNumberInput(" 12.5 ")).toEqual({ __fixed__: "12.5" });
    expect(isPositiveRuntimeAmount({ __fixed__: "12.5" })).toBe(true);
    expect(isPositiveRuntimeAmount({ __fixed__: "0" })).toBe(false);
  });

  // The wallet shows a balance of a thousand as "1,000", so that must not be read as 1.
  it.each(["1,000", " 12,345 ", "0,125", "1,5"])("refuses the comma in %j", (text) => {
    expect(parseRuntimeNumberInput(text)).toBeNull();
    expect(() => parseArgValue(text, "decimal")).toThrow("Use a point for decimals, like 1.5, and no commas.");
  });

  it("encodes typed decimal arguments as runtime fixed values", () => {
    expect(parseArgValue("0.0001", "decimal")).toEqual({ __fixed__: "0.0001" });
    expect(parseArgValue("5", "decimal")).toEqual({ __fixed__: "5" });
    expect(() => parseArgValue("5oops", "decimal")).toThrow();
  });

  // 02:30 on 29 March 2026 does not exist in Berlin: a detour through local time moves it.
  it.each([
    ["2026-03-29T02:30", [2026, 3, 29, 2, 30, 0]],
    ["2026-12-31T23:59:58", [2026, 12, 31, 23, 59, 58]]
  ])("sends the datetime %s exactly as entered", (text, parts) => {
    vi.stubEnv("TZ", "Europe/Berlin");
    try {
      expect(new Date("2026-03-29T02:30").getHours()).toBe(3);
      expect(parseArgValue(text, "datetime")).toEqual({ __time__: parts });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each([["90061", [1, 3661]], ["-1", [-1, 86_399]], ["-86400", [-1, 0]]])(
    "encodes a timedelta of %s seconds", (text, parts) => {
      const value = parseArgValue(text, "timedelta") as { __delta__: [number, number] };
      expect(value).toEqual({ __delta__: parts });
      expect(value.__delta__[0] * 86_400 + value.__delta__[1]).toBe(Number(text));
    });

  it.each([["", "datetime"], ["tomorrow", "datetime"], ["", "timedelta"], ["1.5", "timedelta"], ["10abc", "timedelta"], ["9007199254740993", "timedelta"]] as const)(
    "refuses %j as a %s instead of sending something else", (text, type) => {
      expect(() => parseArgValue(text, type)).toThrow(/^Enter /);
    });

  it("names the argument that is wrong and says what to enter", () => {
    expect(parseArguments([{ name: "to", type: "str", value: "bob" }, { name: "", type: "int", value: "x" }])).toEqual({ to: "bob" });
    expect(() => parseArguments([{ name: "amount", type: "decimal", value: "" }])).toThrow("amount: Enter a number.");
    expect(() => parseArguments([{ name: "data", type: "dict", value: "{oops" }])).toThrow(/^data: Enter JSON/);
    expect(Object.hasOwn(parseArguments([{ name: "__proto__", type: "dict", value: "{}" }]), "__proto__")).toBe(true);
  });

  it("preserves nested contract numbers before JSON can round them", () => {
    const nested = parseArgValue('[1.000000000000000000000000000001,9007199254740993,"1.23"]', "list");
    expect(nested).toEqual([{ __fixed__: "1.000000000000000000000000000001" }, { __big_int__: "9007199254740993" }, "1.23"]);
  });

  it("reads the type of an argument from the contract's own annotation", () => {
    expect(["str", "int", "decimal", "bool", "Any"].map(argTypeOf)).toEqual(["str", "int", "decimal", "bool", "Any"]);
    expect(["datetime.datetime", "datetime.timedelta"].map(argTypeOf)).toEqual(["datetime", "timedelta"]);
    expect(["list", "list[str]", "list[dict[str, int]]"].map(argTypeOf)).toEqual(["list", "list", "list"]);
    expect(["dict", "dict[str, int]", "dict[str, list[int]]"].map(argTypeOf)).toEqual(["dict", "dict", "dict"]);
    expect(argTypeOf("something new")).toBe("str");
  });

  it("recognizes normal Xian recipients without requiring extra confirmation", () => {
    expect(isRecognizedXianRecipient("ab".repeat(32))).toBe(true);
    expect(isRecognizedXianRecipient("currency")).toBe(true);
    expect(isRecognizedXianRecipient("con_bridge_1")).toBe(true);
    expect(isRecognizedXianRecipient("con_Bridge_1")).toBe(false);
    expect(isRecognizedXianRecipient("qwe")).toBe(false);
    expect(isRecognizedXianRecipient("external:abc123")).toBe(false);
    expect(isRecognizedXianRecipient("0xabc123")).toBe(false);
  });
});

describe("runtimeNumericText", () => {
  it.each([
    [12, "12"],
    [{ __big_int__: "9007199254740993" }, "9007199254740993"],
    [{ __fixed__: "0.000000000000000000000000000001" }, "0.000000000000000000000000000001"]
  ] as const)("spells %j as %s", (value, text) => {
    expect(runtimeNumericText(value)).toBe(text);
  });
});
