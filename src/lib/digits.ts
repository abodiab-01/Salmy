const ARABIC_INDIC_OFFSET = 0x0660;
const EASTERN_ARABIC_INDIC_OFFSET = 0x06f0;

/**
 * Converts any Arabic-Indic (٠-٩) or Eastern Arabic-Indic (۰-۹) digits to English ASCII digits (0-9).
 */
export function toEnglishDigits(value: string): string {
  return value
    .replace(/[\u0660-\u0669]/g, (ch) => String(ch.charCodeAt(0) - ARABIC_INDIC_OFFSET))
    .replace(/[\u06F0-\u06F9]/g, (ch) => String(ch.charCodeAt(0) - EASTERN_ARABIC_INDIC_OFFSET));
}
