import {markdownFences} from "./fences.js";
import { harden, lintKubernetes } from "./policy.js";
import { readYAML } from "./yaml.js";
import { lintDockerfile } from "./docker.js";
import { lintCompose, lintWorkflow } from "./services.js";

function analyzeYAML(text, line, path, strict, lang) {
  const parsed = readYAML(text, line);
  if (("apiVersion" in parsed.data || "kind" in parsed.data && ("spec" in parsed.data || "metadata" in parsed.data)) || ["k8s","kubernetes"].includes(lang))
    return lintKubernetes(parsed,line);
  const extra = r => strict ? harden(r,parsed.data,line) : r;
  if ("jobs" in parsed.data || ["github-actions","workflow"].includes(lang) || /(?:^|\/)\.github\/workflows\//i.test(path))
    return extra(lintWorkflow(text, line, parsed));
  if ("services" in parsed.data || ["compose","docker-compose"].includes(lang) || /(?:^|\/)(?:docker-)?compose(?:\.[^/]+)?\.ya?ml$/i.test(path)) {
    const report=lintCompose(text,line,parsed);
    for (const issue of report.diagnostics) if(issue.fieldLine) issue.line=issue.fieldLine;
    return extra(report);
  }
  return null;
}

export function analyzeDocument(text, path, options) {
  const steps = analyzeSteps(text,path,options);
  let step;
  do { step=steps.next(); } while (!step.done);
  return step.value;
}

export function* analyzeSteps(text, path = "", {hardening = false} = {}) {
  const reports = [];
  const lines = text.replace(/^\uFEFF/,"").split(/\r?\n/);
  const add = (report, startLine, endLine) => {
    if (report) reports.push({ ...report, startLine, endLine });
  };
  function* spec(from,to,lang,filename,endLine) {
    if(lang==="docker"||lang==="dockerfile"){
      const report=lintDockerfile(lines.slice(from,to).join("\n"),from+1);
      add(hardening?harden(report,null,from+1):report,from+1,endLine);
      return;
    }
    // Only column-zero delimiters split a YAML stream. Associate each
    // opening marker with its own document while preserving physical lines.
    let first=from, marker=from, hasContent=false;
    for(let i=from;i<=to;i++) {
      const row=lines[i];
      if(i!==to && !/^(?:---|\.\.\.)(?:[ \t]+(?:#.*)?)?$/.test(row)) {
        if (row.trim() && !row.trimStart().startsWith("#")) hasContent=true;
        continue;
      }
      if(hasContent || (first===from && i===to && filename && /(?:compose|workflows)/i.test(filename))) {
        const body=lines.slice(first,i).join("\n");
        const report=analyzeYAML(body, first+1, filename, hardening, lang);
        add(report,marker+1,i===to?endLine:i+Number(row.startsWith("...")));
        yield;
      }
      first=i+1;
      marker=i===to || row.startsWith("---")?i:first;
      hasContent=false;
    }
  }
  if (/\.md(?:own)?$|\.markdown$/i.test(path) || (!path && /^\uFEFF? {0,3}(?:`{3,}|~{3,})/m.test(text))) {
    for (const {lang, from:start, to:i} of markdownFences(text)) {
      if (!["dockerfile", "docker", "yaml", "yml", "compose", "docker-compose", "workflow", "github-actions", "k8s", "kubernetes"].includes(lang)) continue;
      yield* spec(start,i,lang,"",Math.min(i+1,lines.length));
    }
  } else {
    const docker = /(?:^|\/)Dockerfile(?:\.[^/]+)?$|\.dockerfile$/i.test(path) || (!path && /^\uFEFF?FROM\s+/im.test(text));
    yield* spec(0,lines.length,docker?"dockerfile":"yaml",path,lines.length);
  }
  return reports;
}
