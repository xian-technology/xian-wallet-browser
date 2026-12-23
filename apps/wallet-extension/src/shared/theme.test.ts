import { beforeEach, describe, expect, it, vi } from "vitest";

import { applyTheme, loadTheme, saveTheme } from "./theme";

const stored = new Map<string, string>();
const dataset: Record<string, string> = {};

beforeEach(() => {
  stored.clear();
  delete dataset.theme;
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key)
  });
  vi.stubGlobal("document", { documentElement: { dataset } });
});

describe("theme preference", () => {
  it("follows the system until the user picks a theme", () => {
    applyTheme();
    expect(loadTheme()).toBe("system");
    expect(dataset.theme).toBeUndefined();
  });

  it.each(["light", "dark"] as const)("applies %s at once and on the next page", (theme) => {
    saveTheme(theme);
    expect(dataset.theme).toBe(theme);
    delete dataset.theme;
    applyTheme();
    expect(dataset.theme).toBe(theme);
  });

  it("returns to the system theme", () => {
    saveTheme("dark");
    saveTheme("system");
    expect(loadTheme()).toBe("system");
    expect(dataset.theme).toBeUndefined();
  });

  it("ignores a stored value it does not know", () => {
    stored.set("xian-theme", "neon");
    applyTheme();
    expect(loadTheme()).toBe("system");
    expect(dataset.theme).toBeUndefined();
  });
});
