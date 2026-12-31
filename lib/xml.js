const escapes = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };

export function xml(value) {
  // Iterate code points to preserve valid surrogate pairs and remove lone halves.
  return String(value).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/gu, "\uFFFD")
    .replace(/[&<>"']/g, ch => escapes[ch]);
}

export function clip(value, units) {
  let text = "", width = 0;
  for (const ch of String(value).replace(/\s+/g, " ")) {
    width += ch.codePointAt(0) > 255 ? 2 : 1;
    if (width > units) return xml(text) + "…";
    text += ch;
  }
  return xml(text);
}
