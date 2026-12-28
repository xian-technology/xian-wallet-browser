import { beforeEach, expect, it, vi } from "vitest";

import { loadCurrency, saveCurrency } from "./currency";

const stored = new Map<string, string>();
beforeEach(() => {
  stored.clear();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value)
  });
});

it("shows XIAN until the user asks for a currency", () => {
  expect(loadCurrency()).toEqual({ currency: "USD", shown: false });
});

it("keeps the currency and whether it is shown apart", () => {
  saveCurrency({ currency: "EUR" });
  expect(loadCurrency()).toEqual({ currency: "EUR", shown: false });
  saveCurrency({ shown: true });
  expect(loadCurrency()).toEqual({ currency: "EUR", shown: true });
  saveCurrency({ shown: false });
  expect(loadCurrency()).toEqual({ currency: "EUR", shown: false });
});

it.each(["XAU", "toString", "{"])("ignores a stored currency it does not know: %s", (value) => {
  saveCurrency({ currency: value as never });
  expect(loadCurrency().currency).toBe("USD");
});
