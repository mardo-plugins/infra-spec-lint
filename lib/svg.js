import { xml, clip } from "./xml.js";

const W = 224, H = 68, ROW = 92;
const counted = (value, noun) => value + " " + noun + (value === 1 ? "" : "s");
const titles = { kubernetes: "Kubernetes", workflow: "Workflow", dockerfile: "Build stages", compose: "Service topology" };
const themes = {
  light: { bg: "#f3f6fa", card: "#ffffff", ink: "#14223d", muted: "#506280", line: "#d4dfeb", edge: "#8495b1",
    ok: "#087561", okTint: "#ddf6ee", warn: "#a35300", warnTint: "#fff1d2", err: "#b72642", errTint: "#ffe6eb", accent: "#4d5bd4" },
  dark: { bg: "#101827", card: "#1c2940", ink: "#f3f7ff", muted: "#adbed6", line: "#354967", edge: "#7892b5",
    ok: "#6fe2c3", okTint: "#163e3a", warn: "#ffcc72", warnTint: "#473524", err: "#ff9da7", errTint: "#502939", accent: "#a9abff" }
};

// Adjacent columns share only their empty gutter. All longer edges take
// dedicated tracks above the cards. Return edges stay in the final gutter.
export function layoutGraph(graph) {
  const columns = graph.layers.map(ids => ids.slice());
  if (graph.blocked.length) columns.push(graph.blocked.slice());
  const column = new Map(), slots = new Map(), boxes = new Map(), byId = new Map(graph.nodes.map(n => [n.id, n]));
  let rows = 1;
  columns.forEach((ids, col) => {
    rows = Math.max(rows, ids.length);
    const center = id => {
      const parents = byId.get(id).needs.filter(p => slots.has(p));
      return parents.reduce((sum, p) => sum + slots.get(p), 0) / (parents.length || 1);
    };
    const centers = new Map(ids.map(id=>[id,center(id)]));
    ids.sort((a, b) => centers.get(a) - centers.get(b));
    ids.forEach((id, i) => { column.set(id, col); slots.set(id, (i + 0.5) / ids.length); });
  });
  const tracks = columns.map(() => 0);
  let overhead = 0;
  const paths = graph.edges.map(edge => {
    const a = column.get(edge.from), b = column.get(edge.to);
    if (a === b) return { ...edge, loop: ++tracks[a] };
    if (b === a + 1) return { ...edge };
    return { ...edge, out: ++tracks[a], into: ++tracks[b - 1], lane: ++overhead };
  });
  const top = 122 + overhead * 9, starts = [];
  let x = 26;
  columns.forEach((ids, col) => {
    starts.push(x);
    ids.forEach((id, i) => boxes.set(id, { x, y: top + ROW * (i + (rows - ids.length) / 2), w: W, h: H, col }));
    x += W + 76 + 9 * tracks[col];
  });
  for (const p of paths) {
    const a = boxes.get(p.from), b = boxes.get(p.to);
    const left = a.x + W, right = b.x - 6, y = a.y + H / 2, end = b.y + H / 2;
    if (p.loop) {
      const side = left + 18 + p.loop * 9;
      p.d = `M${left} ${y - 11} H${side} V${end + 11} H${left + 6}`;
      p.arrow = `M${left} ${end + 11} l7 -4 v8 Z`;
    } else {
      if (p.lane) {
        const sx = left + 18 + p.out * 9, tx = starts[b.col - 1] + W + 18 + p.into * 9;
        const track = 106 + p.lane * 9;
        p.d = `M${left} ${y} H${sx} V${track} H${tx} V${end} H${right}`;
      } else {
        const mid = (left + right) / 2;
        p.d = `M${left} ${y} C${mid} ${y} ${mid} ${end} ${right} ${end}`;
      }
      p.arrow = `M${b.x} ${end} l-7 -4 v8 Z`;
    }
  }
  return { boxes, paths, starts, width: Math.max(546, x - 24), height: top + ROW * rows + 26 };
}

export function renderSVG(graph, theme = "light") {
  const t = theme === "dark" ? themes.dark : themes.light;
  const { boxes, paths, starts, width, height } = layoutGraph(graph);
  const issues = new Map(), critical = new Set(graph.criticalLayers.flat());
  const cyclic = new Set(graph.cycles.flat());
  for (const issue of graph.diagnostics) {
    for (const id of [issue.node, issue.related]) {
      if (id == null) continue;
      if (!issues.has(id)) issues.set(id, []);
      issues.get(id).push(issue);
    }
  }
  const title = titles[graph.kind], count = graph.diagnostics.length;
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" version="1.1" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" font-family="Helvetica Neue,Arial,sans-serif">`,
    `<title>${title} · ${counted(graph.nodes.length, "node")} · ${counted(count, "finding")}</title>`,
    `<rect width="${width}" height="${height}" rx="16" fill="${t.bg}"/>`,
    `<text x="26" y="37" fill="${t.ink}" font-weight="700" font-size="22">${title}</text>`,
    `<text x="26" y="60" fill="${t.muted}" font-size="13">${counted(graph.nodes.length, "node")}  ·  ${counted(graph.layers.length, "layer")}  ·  ${graph.blocked.length} blocked</text>`,
    `<rect x="${width - 164}" y="22" width="138" height="32" rx="16" fill="${count ? t.warnTint : t.okTint}"/>`,
    `<text x="${width - 95}" y="43" font-weight="600" text-anchor="middle" font-size="13" fill="${count ? t.warn : t.ok}">${count ? count + (count === 1 ? " finding" : " findings") : "All clear"}</text>`,
    `<path d="M26 76 H${width - 26}" stroke="${t.line}"/>`
  ];
  starts.forEach((x, i) => {
    const blocked = i === graph.layers.length;
    const stage = graph.kind === "compose" ? "START" : graph.kind === "workflow" ? "WAVE" : "LAYER";
    parts.push(`<text x="${x}" y="99" font-weight="700" font-size="11" letter-spacing="1.5" fill="${blocked ? t.err : t.muted}">${blocked ? "BLOCKED" : stage + " " + String(i + 1).padStart(2, "0")}</text>`);
  });
  for (const p of paths) {
    const color = p.loop ? t.err : (!p.lane && critical.has(p.from) && critical.has(p.to) ? t.accent : t.edge);
    parts.push(`<g><title>${xml(p.from)} → ${xml(p.to)}</title><path d="${p.d}" stroke="${t.bg}" stroke-width="5" fill="none"/><path d="${p.d}" stroke="${color}" stroke-width="1.8" stroke-linejoin="round" fill="none"/><path d="${p.arrow}" fill="${color}"/></g>`);
  }
  for (const node of graph.nodes) {
    const { id, label, detail } = node, { x, y, col } = boxes.get(id);
    const findings = issues.get(id) || [], blocked = col === graph.layers.length;
    const status = blocked || findings.some(d => d.severity === "error") ? "err" : findings.length ? "warn" : "ok";
    const badge = cyclic.has(id) ? "CYCLE" : findings.length ? "! " + Math.min(999, findings.length) : blocked ? "WAIT" : "OK";
    parts.push(`<g transform="translate(${x} ${y})"><title>${xml([id, detail, ...findings.map(f => f.message)].join(" · "))}</title>`,
      `<rect width="${W}" height="${H}" rx="11" fill="${t.card}" stroke="${t.line}"/>`,
      `<rect x="0" y="15" width="4" height="38" rx="2" fill="${critical.has(id) ? t.accent : t[status]}"/>`,
      `<text x="15" y="27" font-family="Menlo,monospace" font-weight="600" font-size="14" fill="${t.ink}">${clip(label, 15)}</text>`,
      `<text x="15" y="49" font-family="Menlo,monospace" font-size="12" fill="${t.muted}">${clip(detail, 25)}</text>`,
      `<rect x="159" y="11" width="54" height="22" rx="11" fill="${t[status + "Tint"]}"/>`,
      `<text x="186" y="26" font-weight="700" text-anchor="middle" font-size="11" fill="${t[status]}">${badge}</text></g>`);
  }
  parts.push(`<text x="26" y="${height - 17}" fill="${t.muted}" font-size="12">Violet marks the longest runnable paths  ·  One step per node</text></svg>`);
  return parts.join("");
}
