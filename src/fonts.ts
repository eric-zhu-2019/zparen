// Font choices for the editor and the interface. A web view cannot list the
// installed fonts, so common families are offered when this Mac has them, and
// any other family can be typed in. Fonts with ligatures come with their Nerd
// Font builds, which install under other family names.

export const CODE_FONTS = [
  "SF Mono",
  "Menlo",
  "Monaco",
  "Courier New",
  "PT Mono",
  "Andale Mono",
  "JetBrains Mono",
  "JetBrainsMono Nerd Font",
  "JetBrainsMono Nerd Font Mono",
  "Fira Code",
  "FiraCode Nerd Font",
  "FiraCode Nerd Font Mono",
  "Fira Mono",
  "Source Code Pro",
  "IBM Plex Mono",
  "Cascadia Code",
  "CaskaydiaCove Nerd Font",
  "CaskaydiaCove Nerd Font Mono",
  "Hack",
  "Iosevka",
  "Iosevka Term",
  "Iosevka Nerd Font",
  "IosevkaTerm Nerd Font",
  "Inconsolata",
  "Ubuntu Mono",
  "Roboto Mono",
  "Victor Mono",
  "VictorMono Nerd Font",
  "VictorMono Nerd Font Mono",
  "Geist Mono",
  "Commit Mono",
  "Monaspace Neon",
  "Monaspace Argon",
  "MonaspiceNe Nerd Font",
  "Maple Mono",
  "Maple Mono NF",
  "Lilex",
  "Lilex Nerd Font",
  "0xProto",
  "0xProto Nerd Font",
  "Berkeley Mono",
  "Input Mono",
  "Operator Mono",
  "Hasklig",
  "Hasklug Nerd Font",
  "Hasklug Nerd Font Mono",
  "DejaVu Sans Mono",
];

export const UI_FONTS = [
  "Helvetica Neue",
  "Helvetica",
  "Avenir Next",
  "Avenir",
  "Lucida Grande",
  "Gill Sans",
  "Futura",
  "Optima",
  "Verdana",
  "Inter",
  "IBM Plex Sans",
  "Source Sans 3",
  "Roboto",
  "Open Sans",
  "Geist",
  "Noto Sans",
];

/**
 * Whether `family` is installed: text set in it measures differently from the
 * fallbacks. It measures page text, because WebKit's canvas sees only the fonts
 * macOS ships, not ones installed in ~/Library/Fonts.
 */
export function installed(family: string): boolean {
  const probe = document.createElement("span");
  probe.style.cssText = "position:absolute;visibility:hidden;white-space:pre";
  probe.textContent = "mmmmmmmmmmlli10OO@#";
  document.body.append(probe);
  const width = (font: string) => {
    probe.style.font = font;
    return probe.getBoundingClientRect().width;
  };
  try {
    return ["monospace", "serif", "sans-serif"].some((generic) => width(`72px ${quote(family)}, ${generic}`) !== width(`72px ${generic}`));
  } finally {
    probe.remove();
  }
}

const quote = (family: string) => `"${family.replace(/["\\]/g, "")}"`;

/** A CSS font stack with `family` first, or null to keep the default. */
export function fontStack(family: string, fallback: "monospace" | "sans-serif"): string | null {
  const name = family.trim();
  if (!name) return null;
  return fallback === "monospace" ? `${quote(name)}, "SF Mono", ui-monospace, Menlo, monospace` : `${quote(name)}, -apple-system, BlinkMacSystemFont, sans-serif`;
}
