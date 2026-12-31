import { buildGraph, finding } from "./graph.js";

function logicalLines(source, startLine) {
  const lines = source.replace(/^\uFEFF/, "").split(/\r?\n/);
  const result = [];
  let escape = "\\";
  for (let i = 0; i < lines.length; i++) {
    let text = lines[i].trim();
    const line = startLine + i;
    if (!text || text.startsWith("#")) {
      const directive = /^#\s*escape\s*=\s*([\\`])\s*$/i.exec(text);
      if (!result.length && directive) escape = directive[1];
      continue;
    }
    while (text.endsWith(escape) && i + 1 < lines.length) {
      let end = text.length;
      while (text[end - 1] === escape) end--;
      if ((text.length - end) % 2 === 0) break;
      text = text.slice(0, -1);
      // Only whole comment lines disappear. Indentation can separate a flag
      // from its next argument, and inline hashes belong to the instruction.
      while (++i < lines.length) {
        const next = lines[i].trimEnd();
        if (!next || next.trimStart().startsWith("#")) continue;
        text += next;
        break;
      }
    }
    // A continued line can be empty while the author is still typing.
    const parts = /^(\S+)([\s\S]*)$/.exec(text.trimStart());
    if (!parts) continue;
    const op = parts[1].toUpperCase();
    const value = parts[2].trim();
    // Heredoc contents are shell/file data, even if they resemble instructions.
    if (["RUN", "COPY", "ADD"].includes(op)) {
      const markers = /(?:^|\s)<<(-?)['"]?([A-Za-z_]\w*)['"]?/g;
      let match;
      while ((match = markers.exec(value))) {
        while (++i < lines.length) {
          if ((match[1] ? lines[i].replace(/^\t+/, "") : lines[i]) === match[2]) break;
        }
      }
    }
    result.push({ op, value, line });
  }
  return result;
}

function words(value) {
  return (value.match(/(?:[^\s"']+|"(?:[^"\\]|\\.)*"|'[^']*'|["'])+/g) || [])
    .map(w => w.replace(/^(--[\w-]+=)?(["'])(.*)\2$/, (_, flag, quote, body) =>
      (flag || "") + (quote === '"' ? body.replace(/\\(["\\])/g, "$1") : body)));
}

function localSource(value) {
  const bare = value.replace(/^(?:--\S+\s+)+/, "");
  let items = words(bare);
  if (bare.startsWith("[")) {
    try { items = JSON.parse(bare); } catch { return false; }
  }
  return Array.isArray(items) && items.slice(0, -1).some(s =>
    !/^(?:https?:|git:|git@|ssh:|<<)/i.test(s) && !/\.(?:tar(?:\.(?:gz|xz|bz2|zst))?|tgz|tbz2|txz)$/i.test(s));
}

function expand(value, args) {
  return value.replace(/\$\{(\w+)\}|\$(\w+)/g, (whole, a, b) => args.get(a || b) || whole);
}

export function lintDockerfile(source, startLine = 1) {
  const instructions = logicalLines(source, startLine);
  const nodes = [], diagnostics = [], stages = new Map();
  const globals = new Map(), stageArgs = new Map();
  let current, args = globals;
  function report(code, message, line, severity) {
    diagnostics.push(finding(code, message, line, current?.id, severity));
  }
  function dependency(id, line) {
    current.needs.push(id);
    current.refLines.set(id, line);
  }
  for (const ins of instructions) {
    const { op, value, line } = ins;
    if (op === "ARG") {
      const pair = /^(\w+)(?:=(.*))?$/.exec(value);
      if (pair && pair[2] !== undefined) args.set(pair[1], expand(pair[2], args));
      else if (pair && !args.has(value) && globals.has(value)) args.set(value, globals.get(value));
    }
    if (op === "FROM") {
      const parts = words(value).filter(s => !s.startsWith("--"));
      const base = expand(parts[0] || "", globals);
      const alias = /^as$/i.test(parts[1]) ? parts[2] : "";
      const prior = stages.get(base.toLowerCase());
      const index = nodes.length;
      const repeated = alias && stages.has(alias.toLowerCase());
      const id = alias && !repeated ? alias : String(index);
      current = { id, index, base, alias: alias || "", label: alias || `Stage ${index}`,
        detail: base, line, needs: [], refLines: new Map(), instructions: [],
        healthy: prior?.healthy || false, user: prior?.user || "", workdir: prior?.workdir || "" };
      if (!base) report("missing-base", "FROM requires a base image", line, "error");
      if (repeated) report("duplicate-stage", `Stage ${alias} is already defined`, line, "error");
      if (prior) dependency(prior.id, line);
      else if (base && !/^scratch$/i.test(base) && !/[@$]/.test(base) &&
          (!base.split("/").pop().includes(":") || /:latest$/i.test(base))) {
        report("latest-base", `Pin ${base} to a version or digest`, line);
      }
      stages.set(id.toLowerCase(), current);
      // FROM sees global ARGs. Stage-local values follow base inheritance,
      // while unrelated stages must redeclare global arguments to use them.
      args = new Map(stageArgs.get(prior));
      stageArgs.set(current, args);
      nodes.push(current);
    }
    if (!current) {
      if (op !== "ARG") report("before-from", `${op} appears before FROM`, line, "error");
      continue;
    }
    current.instructions.push(ins);
    if (op === "HEALTHCHECK") {
      current.healthy = /(?:^|\s)CMD\s+\S/i.test(value);
      current.healthLine = line;
    }
    if (op === "USER") {
      current.user = words(expand(value, args))[0] || "";
      current.userLine = line;
    }
    if (op === "WORKDIR") {
      current.workdir = expand(value, args);
      if (!/^(?:\/|[a-z]:[\\/]|[$])/i.test(current.workdir))
        report("relative-workdir", "Use an absolute WORKDIR", line);
    }
    if (op === "ADD" && localSource(value))
      report("local-add", "Use COPY for local files that need no extraction", line);
    if (op === "CMD" || op === "ENTRYPOINT") {
      if (op in current) report("duplicate-" + op.toLowerCase(), `Only the last ${op} takes effect`, line);
      current[op] = value;
    }
    if (op === "COPY") {
      const flags = words(value);
      for (let i = 0; i < flags.length && flags[i].startsWith("--"); i++) {
        const ref = /^--from=(.*)$/i.exec(flags[i]);
        if (!ref) continue;
        const name = expand(ref[1], args);
        const target = /^\d+$/.test(name) ? nodes[Number(name)] : stages.get(name.toLowerCase());
        if (target && target !== current) dependency(target.id, line);
        else if (!/[/:@$]/.test(name)) {
          // An unqualified image and an unknown stage are syntactically identical.
          current.unresolved = true;
          report("undefined-stage", `No prior stage “${name}”. Qualify external images with a tag or registry.`, line, "error");
        }
      }
    }
  }
  if (!current) report("missing-from", "No FROM instruction", startLine, "error");
  else if (!current.user || /^(?:root|0+)(?:[:\s]|$)/i.test(current.user))
    report("root-user", "Set a non-root USER for the final stage", current.userLine || current.line);
  return { ...buildGraph("dockerfile", nodes, diagnostics), instructions };
}
