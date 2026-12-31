import {buildGraph, finding} from "./graph.js";
import {lineOf, asMap} from "./yaml.js";

const list = a => Array.isArray(a) ? a : [];
const nameOf = s => typeof s === "string" ? s : "";
const sensitive = /(?:^|[_-])(?:pass(?:word|wd)?|secret|token|api[_-]?key|private[_-]?key|access[_-]?key)$/i;
const literal = s => !!nameOf(s) && !/^(?:\$|\{\{|<|\*|ENC\[)/.test(s);
const credentials = "Move the literal credential to a secret reference. Rotate it if committed.";
const floating = s => nameOf(s) && !/[@$]/.test(s) && (!s.split("/").pop().includes(":") || /:latest$/i.test(s));
const pin = "Pin the image to a reviewed version or digest.";

function env(values, line, emit) {
  if (!values || typeof values!=="object") return;
  for (const [k,v] of Object.entries(values)) {
    const at = lineOf(values, k, line);
    let key=k, value=v;
    if (Array.isArray(values)) {
      if (typeof v === "string") [key,value]=v.split("=",2);
      else {key=asMap(v).name;value=asMap(v).value;}
    }
    if(sensitive.test(nameOf(key)) && literal(value))
      emit("plaintext-credential", credentials, lineOf(v,"value",at));
  }
}

export function harden(report, data, line) {
  const add=(code,msg,at,id)=>report.diagnostics.push(finding(code,msg,at,id));
  if (report.kind==="dockerfile") {
    const last=report.nodes.at(-1);
    const stageIds = new Map(report.nodes.map(n=>[n.line,n.id]));
    let stage=null;
    for (const ins of report.instructions) {
      if(ins.op==="FROM")stage=stageIds.get(ins.line);
      if (!["ENV","ARG"].includes(ins.op)) continue;
      const pairs=ins.value.match(/(?:^|\s)[^\s=]+=(?:"[^"]*"|'[^']*'|[^\s]*)/g) || [ins.value.replace(/\s+/,"=")];
      for(const pair of pairs) {
        const [key,val]=pair.trimStart().split("=",2);
        if(sensitive.test(key) && literal(val?.replace(/^["']|["']$/g,"")))
          add("plaintext-credential","Use a BuildKit secret mount instead of a literal ENV or ARG.",ins.line,stage);
      }
    }
    if (last && !last.healthy) add("missing-healthcheck","Add HEALTHCHECK CMD with a service-specific check in the final stage.",last.healthLine||last.line,last.id);
  } else {
    if(report.kind==="workflow" && data.permissions==="write-all")
      add("write-all","Use read-all or grant only required job permissions.",lineOf(data,"permissions",line));
    env(data.env,line,add);
    for(const n of report.nodes) {
      const emit=(code,msg,at)=>add(code,msg,at,n.id);
      if(report.kind==="workflow"){
        const job=asMap(data.jobs[n.id]);
        if(job.permissions==="write-all")emit("write-all","Limit job permissions to required scopes.",lineOf(job,"permissions",n.line));
        env(job.env,n.line,emit);
        for(const step of list(job.steps)){
          env(asMap(step).env,n.line,emit);
          env(asMap(step).with,n.line,emit);
        }
        continue;
      }
      const service=asMap(data.services[n.id]);
      if(floating(service.image)) emit("latest-image",pin,lineOf(service,"image",n.line));
      if(/^(root|0+)(:|$)/i.test(nameOf(service.user))) emit("root-user","Set user to a non-root UID and GID.",lineOf(service,"user",n.line));
      if (!service.healthcheck?.test || service.healthcheck.disable==="true" || service.healthcheck.test?.[0]==="NONE")
        emit("missing-healthcheck","Add healthcheck.test and choose an interval and timeout.",lineOf(service,"healthcheck",n.line));
      env(service.environment,n.line,emit);
      list(service.ports).forEach((p,i)=>{
        if (/^(?:(?:0\.0\.0\.0|\[::\]):)?\d+(?:-\d+)?:/.test(nameOf(p)) ||
            (asMap(p).published && !p.published.includes?.("$") && (!p.host_ip || ["0.0.0.0","::"].includes(p.host_ip))))
          emit("published-port","Bind the host port to 127.0.0.1 or remove the public mapping.",lineOf(p,"published",lineOf(service.ports,i,n.line)));
      });
    }
  }
  report.diagnostics.sort((a,b)=>a.line-b.line);
  return report;
}

const replacements = {
  Deployment:"apps/v1",DaemonSet:"apps/v1",ReplicaSet:"apps/v1",StatefulSet:"apps/v1",
  Ingress:"networking.k8s.io/v1",CronJob:"batch/v1",PodDisruptionBudget:"policy/v1"
};
export function lintKubernetes({data,errors}, startLine) {
  const nodes=[], diagnostics=[...errors];
  function resource(obj, index) {
    const kind=nameOf(obj.kind), version=nameOf(obj.apiVersion);
    const at=lineOf(obj,"kind",startLine), label=nameOf(obj.metadata?.name)||kind||"Resource";
    const root="resource-"+index;
    const add=(code,msg,line,id=root)=>diagnostics.push(finding(code,msg,line,id));
    nodes.push({id:root,label,detail:kind+" · "+version,line:at,needs:[]});
    if (!kind || !version) add("missing-kind","Declare both apiVersion and kind.",at);
    if (Object.hasOwn(replacements,kind) && /^(?:apps|extensions|networking\.k8s\.io|batch|policy)\/v1beta[12]$/.test(version))
      add("deprecated-api","Migrate "+kind+" to "+replacements[kind]+" and verify required fields.",lineOf(obj,"apiVersion",at));
    if(kind==="Secret") for(const key of Object.keys(asMap(obj.stringData)))
      if(literal(obj.stringData[key]))add("plaintext-credential",credentials,lineOf(obj.stringData,key,at));
    if(kind==="ConfigMap")env(obj.data,at,add);
    if(!/^(?:Pod|Deployment|DaemonSet|StatefulSet|ReplicaSet|Job|CronJob|ReplicationController)$/.test(kind))return;
    const spec=kind==="Pod"?obj.spec:kind==="CronJob"?obj.spec?.jobTemplate?.spec?.template?.spec:obj.spec?.template?.spec;
    if(!list(spec?.containers).length)add("missing-containers","Add a nonempty containers list to the Pod spec.",lineOf(spec,"containers",at));
    for(const field of ["initContainers","containers"])list(spec?.[field]).forEach((raw,i)=>{
      const c=asMap(raw), id=root+"-"+field+i;
      const line=lineOf(c,"name",lineOf(spec[field],i,at));
      nodes.push({id,label:nameOf(c.name)||field+" "+(i+1),detail:nameOf(c.image)||"No image",line,needs:[root]});
      const emit=(code,msg,l)=>add(code,msg,l,id);
      if(!nameOf(c.image)) emit("missing-image","Specify a container image.",line);
      if(floating(c.image))emit("latest-image",pin,lineOf(c,"image",line));
      const pod=asMap(spec.securityContext), local=asMap(c.securityContext);
      const context=key=>key in local?local:pod;
      const uid=context("runAsUser"), nonroot=context("runAsNonRoot");
      if(/^0+$/.test(nameOf(uid.runAsUser))||nonroot.runAsNonRoot==="false"){
        const key=/^0+$/.test(nameOf(uid.runAsUser))?"runAsUser":"runAsNonRoot";
        emit("root-user","Set runAsNonRoot to true and choose a nonzero runAsUser.",lineOf(context(key),key,line));
      } else if(nonroot.runAsNonRoot!=="true" && !/^[1-9]\d*$/.test(nameOf(uid.runAsUser)))
        emit("non-root-unset","Set securityContext.runAsNonRoot to true or specify a nonzero UID.",line);
      for(const group of ["requests","limits"]){
        const values=asMap(c.resources?.[group]);
        const absent=["cpu","memory"].filter(k=>!values[k] || /^0+(?:\.0+)?[a-z]*$/i.test(nameOf(values[k])));
        if(absent.length)emit("missing-"+group,"Set resources."+group+" for "+absent.join(" and ")+".",
          lineOf(c.resources,group,lineOf(c,"resources",line)));
      }
      if(field==="containers" && !/^(?:Cron)?Job$/.test(kind) && !["httpGet","exec","tcpSocket","grpc"].some(k=>c.readinessProbe?.[k]))
        emit("missing-readiness","Add readinessProbe with httpGet, tcpSocket, grpc or exec.",lineOf(c,"readinessProbe",line));
      env(c.env,line,emit);
      list(c.ports).forEach(port=>{
        if(Number(nameOf(asMap(port).hostPort))>0)emit("host-port","Replace hostPort with a Service and containerPort.",lineOf(port,"hostPort",line));
      });
    });
  }
  if(data.kind==="List") {
    if (!Array.isArray(data.items)) diagnostics.push(finding("missing-items","Declare an items list.",lineOf(data,"kind",startLine)));
    list(data.items).forEach((item,i)=>resource(asMap(item),i));
  } else resource(data,0);
  return buildGraph("kubernetes",nodes,diagnostics);
}
