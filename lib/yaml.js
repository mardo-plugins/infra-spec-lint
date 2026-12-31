// A small data-only YAML reader. It keeps scalars as strings ("on" stays "on")
// and records physical source lines for both block and flow collections.
const mapping = () => Object.create(null);
export const isMap = v => v !== null && typeof v === "object" && !Array.isArray(v);
export const asMap = v => isMap(v) ? v : mapping();
const locations = new WeakMap();
export const lineOf = (item, key, fallback = 1) => locations.get(item)?.get(String(key)) || fallback;

function locate(obj, key, line) {
  if (!locations.has(obj)) locations.set(obj, new Map());
  locations.get(obj).set(String(key), line);
}

// Ignore delimiters inside strings and nested flow collections. A colon
// inside a registry name, URL or published port is part of a scalar.
function scan(s, delimiter, flow = false, start = 0) {
  let quote = "", nesting = 0;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === "\\" && quote === '"') i++;
      else if (c === quote) {
        if (quote === "'" && s[i + 1] === "'") i++;
        else quote = "";
      }
    } else if ((c === "'" || c === '"') && (i===start || /[\s:[,{]/.test(s[i - 1]))) quote = c;
    else if (c === "#" && delimiter === "#" && (!i || /\s/.test(s[i - 1]))) return i;
    else if (c === "[" || c === "{") nesting++;
    else if (c === "]" || c === "}") nesting--;
    else if (!nesting && c === delimiter && (c !== ":" || flow || !s[i + 1] || /\s/.test(s[i + 1]))) return i;
  }
  return delimiter === "" ? nesting : -1;
}

function scalar(text) {
  if (text.startsWith('"') && text.endsWith('"')) {
    try { return JSON.parse(text); } catch { return text.slice(1, -1); }
  }
  return text.startsWith("'") && text.endsWith("'") ? text.slice(1, -1).replace(/''/g, "'") : text;
}

function tokenize(source, startLine, problem) {
  const input = source.replace(/^\uFEFF/, "").split(/\r?\n/);
  const tokens = [];
  let blockIndent = -1;
  function strip(s) {
    const at = scan(s, "#");
    return (at < 0 ? s : s.slice(0, at)).trim();
  }
  for (let i = 0; i < input.length; i++) {
    const raw = input[i], line = i + startLine;
    let indent = raw.length - raw.trimStart().length;
    if (indent > blockIndent && blockIndent >= 0) continue;
    if (!raw.trim()) continue;
    blockIndent = -1;
    let body = strip(raw);
    if (!body || /^(?:---|\.\.\.)$/.test(body)) continue;
    if (/^ *\t/.test(raw)) problem("Use spaces for YAML indentation", line);
    if (/^-\s+/.test(body) && scan(body, ":") >= 0) {
      const prefix = body.match(/^-\s+/)[0];
      tokens.push({ indent, line, body: "-" });
      body = body.slice(prefix.length);
      indent += prefix.length;
    }
    if (/(?:^|:\s+|^-\s+)[|>][+\-0-9]*$/.test(body)) blockIndent = indent;
    else if (/^(?:.*?:\s*|-\s+)?[[{]/.test(body)) {
      let open = scan(body, "");
      while (open > 0 && i + 1 < input.length) {
        const chunk = strip(input[++i]);
        open += scan(chunk, "");
        body += " " + chunk;
      }
      if (open !== 0) problem("Unbalanced YAML flow collection", line);
    }
    tokens.push({ indent, body, line });
  }
  return tokens;
}

export function readYAML(source, startLine = 1) {
  const errors = [], anchors = new Map();
  const problem = (message, line) => errors.push({ code: "yaml", message, line, severity: "error", node: null });
  const tokens = tokenize(source, startLine, problem);
  let pos = 0;
  function put(obj, key, value, line) {
    if (key === "<<") {
      for (const base of Array.isArray(value) ? value : [value]) {
        for (const [k, v] of Object.entries(asMap(base))) if (!(k in obj)) obj[k] = v;
      }
      return;
    }
    if (locations.get(obj)?.has(key)) problem(`Duplicate key “${key}”`, line);
    obj[key] = value;
    locate(obj, key, line);
  }
  function inline(text, line, depth) {
    if (depth > 80) { problem("YAML nesting exceeds 80 levels", line); return ""; }
    if (text.startsWith("*")) {
      if (!anchors.has(text.slice(1))) problem(`Unknown anchor ${text}`, line);
      return anchors.get(text.slice(1)) ?? "";
    }
    const array = text.startsWith("[");
    if (!array && !text.startsWith("{")) return scalar(text);
    if (!text.endsWith(array ? "]" : "}")) {
      problem("Unclosed YAML flow collection", line);
      return "";
    }
    const result = array ? [] : mapping();
    const body = text.slice(1, -1).trim();
    let start = 0;
    while (start < body.length) {
      const end = scan(body, ",", false, start);
      const part = body.slice(start, end < 0 ? body.length : end).trim();
      start = end < 0 ? body.length : end + 1;
      if (!part) { problem("Empty YAML flow entry", line); continue; }
      if (array) put(result, String(result.length), inline(part, line, depth + 1), line);
      else {
        const split = scan(part, ":", true);
        if (split < 0) problem("Expected a mapping in braces", line);
        else put(result, scalar(part.slice(0, split).trim()), inline(part.slice(split + 1).trim(), line, depth + 1), line);
      }
    }
    return result;
  }
  const isList = t => /^-(?:\s|$)/.test(t.body);
  function block(indent, depth) {
    if (depth > 80) {
      problem("YAML nesting exceeds 80 levels", tokens[pos].line);
      while (pos < tokens.length && tokens[pos].indent >= indent) pos++;
      return "";
    }
    const array = isList(tokens[pos]);
    const result = array ? [] : mapping();
    while (pos < tokens.length && tokens[pos].indent >= indent) {
      const t = tokens[pos];
      if (t.indent === indent && isList(t) !== array) break;
      pos++;
      if (t.indent !== indent) { problem("Unexpected indentation", t.line); continue; }
      const split = array ? 0 : scan(t.body, ":");
      if (split < 0) { problem("Expected a YAML key and colon", t.line); continue; }
      const key = array ? String(result.length) : scalar(t.body.slice(0, split).trim());
      let value = t.body.slice(split + 1).trim();
      const anchor = /^&([^\s]+)(?:\s+|$)/.exec(value);
      if (anchor) value = value.slice(anchor[0].length);
      const child = tokens[pos];
      if (!value && child && (child.indent > indent || (!array && child.indent === indent && isList(child)))) {
        value = block(child.indent, depth + 1);
      } else value = inline(value, t.line, depth + 1);
      if (anchor) anchors.set(anchor[1], value);
      put(result, key, value, t.line);
    }
    return result;
  }
  let data = mapping();
  if (tokens.length === 1 && tokens[0].body.startsWith("{")) {
    data = inline(tokens[0].body, tokens[0].line, 0);
  } else if (tokens.length) {
    data = block(tokens[0].indent, 0);
    if (pos < tokens.length) problem("Unexpected sequence or mapping", tokens[pos].line);
  }
  return { data: asMap(data), errors };
}
