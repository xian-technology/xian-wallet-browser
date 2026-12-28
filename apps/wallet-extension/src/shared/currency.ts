import { FIAT_CURRENCIES, type FiatCurrency } from "@xian-tech/client";

const CURRENCY_KEY = "xian-currency";
const SHOWN_KEY = "xian-currency-shown";

export interface CurrencyPreference {
  currency: FiatCurrency;
  /** Whether Home shows the balance in it. Until then nobody is asked for a price. */
  shown: boolean;
}

/** Display-only like the theme, and kept in the same place. */
export function loadCurrency(): CurrencyPreference {
  const stored = localStorage.getItem(CURRENCY_KEY);
  const currency = (Object.keys(FIAT_CURRENCIES) as FiatCurrency[]).find((code) => code === stored) ?? "USD";
  return { currency, shown: localStorage.getItem(SHOWN_KEY) === "true" };
}

export function saveCurrency({ currency, shown }: Partial<CurrencyPreference>): void {
  if (currency !== undefined) localStorage.setItem(CURRENCY_KEY, currency);
  if (shown !== undefined) localStorage.setItem(SHOWN_KEY, String(shown));
}
