// Infra Spec Lint · All document reads and analysis happen on explicit commands.
import { analyzeSteps } from "./lib/analyze.js";
import { renderSVG } from "./lib/svg.js";
import { xml } from "./lib/xml.js";

export function onLoad({ mardo, doc, settings }) {
  let scene = [], ticket = 0, version = -1;
  let origin, work, alarmId=0;
  function live() {
    const meta=info();
    return meta && !meta.capped && meta.focused !== false && meta.window === origin?.window &&
      meta.path === origin?.path && version === doc.version;
  }
  const info = () => mardo.editorInfo({ editor: doc.id });
  function clear() {
    ticket++;
    work=null;
    scene = [];
  }
  function modal(window, message) {
    scene = [{ id: "infra-" + ticket, kind: "text", at: { window, place: "modal" }, text: message }];
  }
  async function command({ command, window, editor }) {
    const current = info();
    if (editor && editor !== doc.id) return;
    clear();
    if (!current || current.capped || current.focused === false || current.window !== window) return;
    origin = {window, path:current.path};
    const turn = ticket;
    version = doc.version;
    try {
      if(doc.length>524288) return modal(window,"Open a smaller runbook (up to 512 Ki UTF-16 units).");
      const steps = analyzeSteps(doc.readText({ all: true }), current.path || "",
        {hardening:settings?.hardening !== undefined && settings.hardening !== false});
      const caret=command==="issues"?null:Math.min(...doc.selection());
      work={command,window,turn,caret,steps};
      return advance();
    } catch(error) { modal(window,"Infra inspection failed. " + error.message); }
  }
  async function advance() {
    const {command,window,turn,caret,steps}=work;
    try {
      if (!live() || caret!==null && caret!==Math.min(...doc.selection())) return clear();
      const start=Date.now();
      let step, count=0;
      while (!(step=steps.next()).done) {
        count++;
        if (count>=32 || count%8===0 && Date.now()-start>=8) {
          work.id="infra-work-"+(++alarmId);
          scene=[{id:work.id,kind:"alarm",at:{scope:"session"},time:Date.now()+1}];
          return;
        }
      }
      const reports=step.value;
      work=null;
      scene=[];
      if (!reports.length) return modal(window, "Open a Dockerfile, Compose file, Kubernetes manifest, workflow or a runbook with supported fences.");
      if (command === "issues") {
        const all=[];
        let total=0;
        for(const r of reports) {
          total+=r.diagnostics.length;
          for(const d of r.diagnostics) {
            if(all.length>=1000) break;
            all.push({title:"L"+d.line+"  ·  "+d.message,detail:r.kind+"  /  "+d.code,data:{line:d.line}});
          }
        }
        if (!all.length) return modal(window, "No findings across " + reports.length + " specs.");
        scene = [{ id: "findings-" + turn, kind: "picker", at: { window }, mode: "filter", choices: all,
          placeholder: total > 1000 ? `First 1,000 of ${total} findings` : "Filter findings and jump to a line" }];
        return;
      }
      const cursor = doc.lineAt({ offset: caret }).line + 1;
      const graph = reports.find(r => r.startLine <= cursor && cursor <= r.endLine) || reports[0];
      const svg = renderSVG(graph, settings?.theme);
      if (command === "copy") {
        const ok = await mardo.clipboard({ mode: "write", text: svg });
        if (ticket === turn && live())
          modal(window, ok ? "SVG copied." : "Could not copy SVG.");
        return;
      }
      const notes = graph.diagnostics.slice(0, 3).map(d => `<div style="margin-top:6px">L${d.line} &#160; ${xml(d.message)}</div>`).join("");
      scene = [{ id: "infra-" + ticket, kind: "html", at: { window, place: "modal" },
        html: `<section style="font:13px -apple-system,sans-serif;color:var(--mardo-text);padding:12px">
          ${svg.replace("<svg ", '<svg style="display:block;width:100%;height:auto;max-height:62vh" ')}
          ${notes}<div style="margin-top:10px;color:var(--mardo-muted)">${reports.length > 1 ? "Spec at line " + graph.startLine + " · " : ""}Use Jump to finding for details or Copy topology as SVG for full size.</div></section>` }];
    } catch (error) {
      if (turn === ticket && live()) modal(window, "Infra inspection failed. " + error.message);
    }
  }
  function pick({ id, data, cancelled }) {
    if (scene[0]?.kind !== "picker" || scene[0].id !== id) return;
    clear();
    if (!cancelled && data && live()) {
      const { range } = doc.lineAt({ line: data.line - 1 });
      doc.select({ range, align: "center" });
    }
  }
  return {
    on: { command, pick, dismiss({ id }) { if (id === scene[0]?.id) clear(); },
      alarm({id}) { if (work && work.id===id) return advance(); },
      settings:clear,
      editorChanged() { if (!live()) clear(); },
      pause() { if (version !== doc.version) clear(); } },
    onRender() { return scene; },
    onUnload: clear
  };
}
