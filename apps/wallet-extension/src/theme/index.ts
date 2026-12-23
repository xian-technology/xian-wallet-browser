import { applyTheme, THEME_KEY } from "../shared/theme";

// Loaded as a blocking script in every page's head, before anything is painted.
applyTheme();
window.addEventListener("storage", (event) => {
  if (event.key === THEME_KEY) {
    applyTheme();
  }
});
