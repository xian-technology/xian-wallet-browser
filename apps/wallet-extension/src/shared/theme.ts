export const THEMES = ["system", "light", "dark"] as const;
export type Theme = (typeof THEMES)[number];

export const THEME_KEY = "xian-theme";

/**
 * The theme is display-only, so it lives in localStorage: every extension page
 * reads it before its first paint, which chrome.storage (async) cannot offer.
 */
export function loadTheme(): Theme {
  const stored = localStorage.getItem(THEME_KEY);
  return THEMES.find((theme) => theme === stored) ?? "system";
}

/** Without a data-theme attribute the page follows the system. */
export function applyTheme(): void {
  const theme = loadTheme();
  const { dataset } = document.documentElement;
  if (theme === "system") {
    delete dataset.theme;
  } else {
    dataset.theme = theme;
  }
}

export function saveTheme(theme: Theme): void {
  localStorage.setItem(THEME_KEY, theme);
  applyTheme();
}
