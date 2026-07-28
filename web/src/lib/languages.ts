/**
 * Presentation for the language tags the indexer stores on every chunk (the
 * `name` of a LangSpec, or the bare extension for the plaintext fallback set).
 */

/** Tag → display label, where the stored tag isn't how anyone writes it. */
const LABELS: Record<string, string> = {
  typescript: "TypeScript",
  tsx: "TSX",
  javascript: "JavaScript",
  python: "Python",
  go: "Go",
  rust: "Rust",
  java: "Java",
  kotlin: "Kotlin",
  ruby: "Ruby",
  c: "C",
  cpp: "C++",
  csharp: "C#",
  php: "PHP",
  scala: "Scala",
  swift: "Swift",
  md: "Markdown",
  markdown: "Markdown",
  txt: "Text",
  rst: "reST",
  json: "JSON",
  yaml: "YAML",
  yml: "YAML",
  toml: "TOML",
  sql: "SQL",
  sh: "Shell",
  bash: "Bash",
  html: "HTML",
  css: "CSS",
  scss: "Sass",
};

/**
 * Hue per language, in the same oklch space as the graph accents.
 *
 * Only the hue is fixed here; lightness and chroma come from `.lang-swatch` in
 * index.css so each theme picks a value that stays legible against its own
 * background. Brand colors can't be used directly for that reason — several
 * (Ruby's maroon, JSON's near-black) disappear entirely in dark mode.
 */
const HUES: Record<string, number> = {
  typescript: 255,
  tsx: 275,
  javascript: 95,
  python: 230,
  go: 200,
  rust: 45,
  java: 65,
  kotlin: 300,
  ruby: 20,
  c: 185,
  cpp: 350,
  csharp: 145,
  php: 285,
  scala: 12,
  swift: 35,
  md: 215,
  markdown: 215,
  json: 85,
  yaml: 5,
  yml: 5,
  toml: 55,
  sql: 75,
  sh: 135,
  bash: 135,
  html: 40,
  css: 295,
  scss: 330,
};

export function languageLabel(tag: string): string {
  return LABELS[tag] ?? tag;
}

/**
 * A stable hue for a tag. Unlisted tags (a plaintext extension added to the
 * engine after this map was written) hash to one instead of falling back to a
 * single shared color, so new languages stay distinguishable from each other.
 */
export function languageHue(tag: string): number {
  const known = HUES[tag];
  if (known !== undefined) return known;
  let h = 0;
  for (let i = 0; i < tag.length; i++) h = (h * 31 + tag.charCodeAt(i)) % 360;
  return h;
}
