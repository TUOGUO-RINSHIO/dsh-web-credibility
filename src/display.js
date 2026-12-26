export function safeText(s) {
  // Page strings are untrusted citations. Do not allow Markdown, control
  // characters or multi-line impersonation of the plugin's headings.
  return String(s).replace(/[\p{Cc}\p{Cf}]/gu,' ').replace(/\s+/gu,' ')
    .replace(/&/gu,'&amp;').replace(/[<>]/gu, c => c === '<' ? '&lt;' : '&gt;')
    .replace(/[\\`*_{}\[\]()<>#!|~]/gu,'\\$&')
}
