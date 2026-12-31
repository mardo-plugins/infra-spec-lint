import { buildGraph, finding } from "./graph.js";
import { readYAML, lineOf, isMap, asMap } from "./yaml.js";

const str = v => typeof v === "string" ? v : "";
const list = v => Array.isArray(v) ? v : v ? [v] : [];
const keys = v => isMap(v) ? Object.keys(v) : list(v).filter(item => str(item));
const dynamic = s => s.includes("$");

function nodeFor(group, id, property, startLine) {
  const item = asMap(group[id]);
  const line = lineOf(group, id, startLine);
  const refs = item[property];
  const needs = keys(refs);
  const refLines = new Map();
  for (const [i, name] of needs.entries())
    refLines.set(name, lineOf(refs, isMap(refs) ? name : i, lineOf(item, property, line)));
  return { id, label: id, needs, line, refLines };
}

function publishedPort(raw) {
  let ip = "", port, protocol;
  if (isMap(raw)) {
    port = str(raw.published);
    ip = str(raw.host_ip);
    protocol = str(raw.protocol);
  } else {
    const m = /^(?:(.+):)?(\d+(?:-\d+)?):\d+(?:-\d+)?(?:\/(\w+))?$/.exec(str(raw));
    if (!m) return null; // A container-only port requests an ephemeral binding.
    [, ip = "", port, protocol] = m;
  }
  if (!/^\d+(?:-\d+)?$/.test(port)) return null;
  const [lo, hi = lo] = port.split("-").map(Number);
  if (!lo || hi < lo || hi > 65535 || dynamic(ip)) return null;
  ip = ip.replace(/^\[|\]$/g, "");
  if (ip === "0.0.0.0" || ip === "::") ip = "";
  return { ip, lo, hi, protocol: (protocol || "tcp").toLowerCase() };
}

// Sweep published intervals. Keep address-specific and wildcard listeners
// separate so disjoint ranges and unrelated IPs never scan earlier services.
function portCollisions(ports,diagnostics) {
  const events=[], active=new Map(), pairs=[];
  for (const p of ports) {
    events.push({p,at:p.lo,start:true},{p,at:p.hi+1,start:false});
  }
  events.sort((a,b)=>a.at-b.at || Number(a.start)-Number(b.start));
  function toggle(map,p,start) {
    if (!map.has(p.id)) map.set(p.id,new Set());
    const entries=map.get(p.id);
    if (start) entries.add(p);
    else if (entries.delete(p) && !entries.size) map.delete(p.id);
  }
  scan: for(const {p,start} of events) {
    if (!active.has(p.protocol)) active.set(p.protocol,new Map([[null,new Map()],["",new Map()]]));
    const groups=active.get(p.protocol);
    if (!groups.has(p.ip)) groups.set(p.ip,new Map());
    const all=groups.get(null), local=groups.get(p.ip);
    if (start) for (const prior of p.ip ? [local,groups.get("")] : [all]) {
      for (const [id,bindings] of prior) {
        if (id===p.id) continue;
        for (const other of bindings) {
          if (pairs.length>=4096) {
            diagnostics.push(finding("collision-limit","Showing 4,096 port collisions. Narrow the Compose file for more.",p.line,p.id));
            break scan;
          }
          pairs.push(p.order>other.order?[p,other]:[other,p]);
        }
      }
    }
    toggle(all,p,start);
    toggle(local,p,start);
  }
  pairs.sort(([a,b],[c,d])=>a.order-c.order || b.order-d.order);
  for(const [p,other] of pairs) {
    const issue=finding("port-collision",other.id+" and "+p.id+" both publish "+Math.max(p.lo,other.lo)+"/"+p.protocol+
      " (line "+other.fieldLine+"). Change a host port or binding.",p.line,p.id,"error");
    issue.fieldLine=p.fieldLine;
    issue.related=other.id;
    diagnostics.push(issue);
  }
}

function namedVolume(value) {
  if (isMap(value)) return value.type === "volume" ? str(value.source) : "";
  const v = str(value);
  // v:/app:ro is a named volume. C:/src:/app is a Windows bind mount.
  if (!v.includes(":") || /^[a-z]:(?:\\|\/[^:]*:(?:[a-z]:)?[\\/])/i.test(v)) return "";
  const src = v.split(":")[0];
  return /^[a-z0-9_][\w.-]*$/i.test(src) ? src : "";
}

export function lintCompose(source, startLine = 1, parsed = readYAML(source, startLine)) {
  const { data, errors } = parsed;
  const services = asMap(data.services), networks = asMap(data.networks), volumes = asMap(data.volumes);
  const diagnostics = [...errors], nodes = [], ports = [];
  for (const id of Object.keys(services)) {
    const service = asMap(services[id]);
    const n = nodeFor(services, id, "depends_on", startLine);
    n.detail = str(service.image) || (service.build ? "Local build" : "Service");
    nodes.push(n);
    function requireService(ref, line) {
      if (ref && !dynamic(ref)) {
        n.needs.push(ref);
        n.refLines.set(ref, line);
      }
    }
    for (const attr of ["network_mode", "ipc", "pid"]) {
      const value = str(service[attr]);
      if (value.startsWith("service:")) requireService(value.slice(8), lineOf(service, attr, n.line));
    }
    for (const attr of ["links", "volumes_from"]) {
      for (const link of list(service[attr])) {
        if (!str(link).startsWith("container:")) requireService(str(link).split(":")[0], lineOf(service, attr, n.line));
      }
    }
    for (const [i, name] of keys(service.networks).entries()) {
      if (name !== "default" && !(name in networks) && !dynamic(name))
        diagnostics.push(finding("undefined-network", `Network “${name}” is not declared`,
          lineOf(service.networks, isMap(service.networks) ? name : i, n.line), id, "error"));
    }
    for (const [i, mount] of list(service.volumes).entries()) {
      const name = namedVolume(mount);
      if (name && !(name in volumes) && !dynamic(name))
        diagnostics.push(finding("undefined-volume", `Volume “${name}” is not declared`,
          lineOf(service.volumes, i, n.line), id, "error"));
    }
    for (const [i, raw] of list(service.ports).entries()) {
      const p = publishedPort(raw);
      if (!p) continue;
      p.line = lineOf(service.ports, i, n.line);
      // Keep the item's source span for graph consumers. Editor jumps can land
      // directly on the editable value in expanded Compose port objects.
      p.fieldLine = lineOf(raw, "published", p.line);
      p.id = id;
      p.order=ports.length;
      ports.push(p);
    }
  }
  portCollisions(ports,diagnostics);
  if (!nodes.length) diagnostics.push(finding("no-services", "Expected a services mapping", startLine, null, "error"));
  const graph = buildGraph("compose", nodes, diagnostics);
  return { ...graph, startupOrder: graph.order };
}

// One dependency vertex per job. Never evaluate expressions or print matrix values.
function matrixDetail(job, node, diagnostics) {
  const strategy=asMap(job.strategy);
  if (!Object.hasOwn(strategy,"matrix")) return "";
  const matrix=strategy.matrix, at=lineOf(strategy,"matrix",node.line);
  const expr=value=>typeof value==="string" && value.includes("${{");
  const issue=(code,msg,line=at)=>diagnostics.push(finding(code,msg,line,node.id,"error"));
  if (expr(matrix)) return "Dynamic matrix";
  if (!isMap(matrix)) {
    issue("invalid-matrix","Expected a matrix mapping or an expression.");
    return "Invalid matrix";
  }
  const axes=[], rules={include:[],exclude:[]};
  let count=1, unknown=false;
  for (const [key,values] of Object.entries(matrix)) {
    const line=lineOf(matrix,key,at);
    if (expr(values)) { unknown=true; continue; }
    if (!Array.isArray(values) || !values.length) {
      issue("invalid-matrix","Use a nonempty array or an expression for this matrix field.",line);
      unknown=true;
    } else if (Object.hasOwn(rules,key)) {
      values.forEach((v,i)=>{
        if (!isMap(v)) {
          issue("invalid-matrix","Each matrix include or exclude entry must be a mapping.",lineOf(values,i,line));
          unknown=true;
        } else {
          const pairs=Object.entries(v);
          if (pairs.some(([,value])=>expr(value) || typeof value!=="string")) unknown=true;
          rules[key].push(pairs);
        }
      });
    } else {
      if (values.some(expr)) unknown=true;
      axes.push([key,values]);
      count*=values.length;
    }
  }
  if (unknown) return "Dynamic matrix";
  if (!axes.length) count=rules.include.length;
  else if (rules.include.length || rules.exclude.length) {
    const cost=axes.length+[...rules.include,...rules.exclude].reduce((n,r)=>n+r.length+1,0);
    if (count*cost>65536 || axes.some(([,values])=>values.some(isMap))) {
      if (!rules.exclude.length && count>256) issue("matrix-limit","Split the matrix into jobs of at most 256 combinations.");
      return "Matrix · expanded at runtime";
    }
    // Include may overlay an original combination, never another added row.
    const matched=new Set(), row=new Map();
    let kept=0;
    for(let i=0;i<count;i++) {
      let index=i;
      for(const [key,values] of axes) {
        row.set(key,values[index%values.length]);
        index=Math.floor(index/values.length);
      }
      if(rules.exclude.some(rule=>rule.every(([k,v])=>row.get(k)===v))) continue;
      kept++;
      for(const rule of rules.include)
        if(!matched.has(rule) && rule.every(([k,v])=>!row.has(k) || row.get(k)===v)) matched.add(rule);
    }
    count=kept+rules.include.length-matched.size;
  }
  if (!count) issue("empty-matrix","No job combinations remain. Check the axes and exclusions.");
  if (count>256) issue("matrix-limit","Split the matrix into jobs of at most 256 combinations.");
  return "Matrix × "+(Number.isSafeInteger(count)?count:"256+");
}

function declaresPermissions(value) {
  return isMap(value) || value === "read-all" || value === "write-all";
}

export function lintWorkflow(source, startLine = 1, parsed = readYAML(source, startLine)) {
  const { data, errors } = parsed;
  const jobs = asMap(data.jobs), diagnostics = [...errors], nodes = [];
  const unrestricted = [];
  for (const id of Object.keys(jobs)) {
    const job = asMap(jobs[id]);
    const n = nodeFor(jobs, id, "needs", startLine);
    const matrix=matrixDetail(job,n,diagnostics);
    const runner=str(job["runs-on"]) || list(job["runs-on"]).map(str).filter(Boolean).join(", ");
    n.detail = [matrix, str(job.name) || runner || str(job.uses) || "Job"].filter(Boolean).join(" · ");
    nodes.push(n);
    if (!declaresPermissions(data.permissions) && !declaresPermissions(job.permissions)) unrestricted.push(n);
    for (const step of [job, ...list(job.steps)]) {
      const action = str(asMap(step).uses);
      if (action && !/^(?:\.\/|docker:\/\/)/i.test(action) && !/@[a-f0-9]{40}$/i.test(action))
        diagnostics.push(finding("floating-action", `Pin ${action} to an immutable commit`,
          lineOf(step, "uses", n.line), id));
    }
  }
  if (!nodes.length) diagnostics.push(finding("no-jobs", "Expected a jobs mapping", startLine, null, "error"));
  if (unrestricted.length && unrestricted.length === nodes.length) {
    diagnostics.push(finding("missing-permissions", "Declare workflow or job permissions explicitly",
      lineOf(data, "jobs", startLine)));
  } else {
    for (const n of unrestricted)
      diagnostics.push(finding("missing-permissions", `Declare permissions for ${n.id}`, n.line, n.id));
  }
  return buildGraph("workflow", nodes, diagnostics);
}
