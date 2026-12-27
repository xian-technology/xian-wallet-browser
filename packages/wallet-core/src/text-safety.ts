// Characters that render as nothing or reorder surrounding text, so a reviewer
// could read something other than the bytes being signed. Tab, newline and
// carriage return stay as ordinary layout, U+FE0E/U+FE0F as emoji style.
// Ranges, not \p{...}: Hermes does not know Default_Ignorable_Code_Point.
const HIDDEN_CHARACTER =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u2028-\u202E\u2060-\u206F\u2800\u3164\uFE00-\uFE0D\uFEFF\uFFA0\uFFF0-\uFFFB\u{1BCA0}-\u{1BCA3}\u{1D173}-\u{1D17A}\u{E0000}-\u{E0FFF}]/gu;

// Called only with a HIDDEN_CHARACTER match, which is never empty.
function codePointLabel(character: string): string {
  const codePoint = character.codePointAt(0)!;
  return `[U+${codePoint.toString(16).toUpperCase().padStart(4, "0")}]`;
}

// A blank this long can push what follows out of the visible part.
const LONG_BLANK = 40;
const MANY_LINES = 5;

function markLongBlank(blank: string): string {
  const long = blank.length >= LONG_BLANK || blank.split("\n").length > MANY_LINES;
  return long ? ` [${blank.length} blank characters] ` : blank;
}

/** Replace hidden characters with visible [U+XXXX] markers, and long blanks with their length. */
export function revealHiddenCharacters(text: string): string {
  return text.replace(HIDDEN_CHARACTER, codePointLabel).replace(/\s{5,}/g, markLongBlank);
}

export const HIDDEN_CHARACTERS_WARNING =
  "This request contains invisible or text-direction characters or a long blank. They are shown as markers in [brackets].";
