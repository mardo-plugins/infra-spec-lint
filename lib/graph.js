// Edges point from prerequisite to consumer. Keep blocked descendants distinct
// from the strongly connected components that actually contain cycles.
export function finding(code, message, line, node = null, severity = "warning") {
  return { code, message, line, node, severity };
}

// Iterative Kosaraju traversal also works for very deep, incomplete graphs.
function components(ids, forward, reverse) {
  const seen = new Set(), finish = [], cycles = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    const stack = [[id, 0]];
    seen.add(id);
    while (stack.length) {
      const frame = stack[stack.length - 1];
      const next = forward.get(frame[0]);
      if (frame[1] === next.length) {
        finish.push(stack.pop()[0]);
        continue;
      }
      const child = next[frame[1]++];
      if (!seen.has(child)) {
        seen.add(child);
        stack.push([child, 0]);
      }
    }
  }
  seen.clear();
  while (finish.length) {
    const root = finish.pop();
    if (seen.has(root)) continue;
    const group = [], stack = [root];
    seen.add(root);
    while (stack.length) {
      const id = stack.pop();
      group.push(id);
      for (const parent of reverse.get(id)) {
        if (!seen.has(parent)) {
          seen.add(parent);
          stack.push(parent);
        }
      }
    }
    if (group.length > 1 || forward.get(root).includes(root)) cycles.push(group);
  }
  return cycles;
}

export function buildGraph(kind, nodes, diagnostics = []) {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const forward = new Map(), reverse = new Map(), counts = new Map();
  const edges = [], layers = [], level = new Map();
  for (const { id } of nodes) {
    forward.set(id, []);
    reverse.set(id, []);
  }
  for (const n of nodes) {
    n.needs = [...new Set(n.needs)];
    // An invalid COPY cannot be satisfied by a later stage of the same name.
    counts.set(n.id, n.needs.length + (n.unresolved ? 1 : 0));
    for (const dep of n.needs) {
      if (!byId.has(dep)) {
        const noun = kind === "workflow" ? "job" : kind === "compose" ? "service" : "stage";
        diagnostics.push(finding("undefined-" + noun, `Unknown ${noun} “${dep}” required by ${n.id}`,
          n.refLines?.get(dep) || n.line, n.id, "error"));
        continue;
      }
      forward.get(dep).push(n.id);
      reverse.get(n.id).push(dep);
      edges.push({ from: dep, to: n.id });
    }
  }
  let ready = nodes.filter(n => !counts.get(n.id)).map(n => n.id);
  while (ready.length) {
    const next = [];
    for (const id of ready) {
      level.set(id, layers.length);
      for (const to of forward.get(id)) {
        counts.set(to, counts.get(to) - 1);
        if (!counts.get(to)) next.push(to);
      }
    }
    layers.push(ready);
    ready = next;
  }
  const blocked = nodes.filter(n => !level.has(n.id)).map(n => n.id);
  const cycles = blocked.length ? components(byId.keys(), forward, reverse) : [];
  for (const group of cycles) {
    const first = byId.get(group[0]);
    diagnostics.push(finding("cycle", `Dependency cycle involving ${group.join(", ")}`,
      first.line, first.id, "error"));
  }

  // Each job costs one step. Walk backward along all longest paths, including ties.
  const critical = new Set(layers[layers.length - 1] || []);
  const criticalLayers = Array(layers.length);
  for (let i = layers.length - 1; i >= 0; i--) {
    criticalLayers[i] = layers[i].filter(id => critical.has(id));
    for (const id of criticalLayers[i]) {
      for (const dep of reverse.get(id)) if (level.get(dep) === i - 1) critical.add(dep);
    }
  }
  const criticalPath = [];
  if (layers.length) {
    let id = criticalLayers[layers.length - 1][0];
    while (id !== undefined) {
      criticalPath.push(id);
      id = reverse.get(id).find(p => level.get(p) === level.get(id) - 1);
    }
    criticalPath.reverse();
  }
  diagnostics.sort((a, b) => a.line - b.line);
  return { kind, nodes, edges, layers, order: layers.flat(), blocked, cycles,
    criticalLayers, criticalPath, diagnostics };
}
