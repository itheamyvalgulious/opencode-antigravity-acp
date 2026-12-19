"use strict";Object.defineProperties(exports,{__esModule:{value:!0},[Symbol.toStringTag]:{value:"Module"}});const t=require("solid-js/web"),i=require("solid-js"),J=require("@opencode/plugin/gui"),ze={type:"object",properties:{sessionID:{type:"string"}},required:["sessionID"],additionalProperties:!1},L={type:"object",properties:{sessionID:{type:"string"},mode:{type:"string",enum:["auto","accept-edits","default","plan"]},codeModeEnabled:{type:"boolean"},account:{type:"string"},availableAccounts:{type:"array",items:{type:"string"}},agent:{anyOf:[{type:"string"},{type:"null"}]},availableAgents:{type:"array",items:{type:"string"}},starting:{type:"boolean"},acpSessionId:{anyOf:[{type:"string"},{type:"null"}]},connected:{type:"boolean"},busy:{type:"boolean"},modelCount:{type:"number"},relayedToolCount:{type:"number"},lastError:{anyOf:[{type:"string"},{type:"null"}]},cooldownUntil:{anyOf:[{type:"number"},{type:"null"}]}},required:["sessionID","mode","codeModeEnabled","account","availableAccounts","agent","availableAgents","starting","acpSessionId","connected","busy","modelCount","relayedToolCount","lastError","cooldownUntil"],additionalProperties:!1},Ze={id:"antigravity-acp",methods:{getState:{input:ze,output:L},setMode:{input:{type:"object",properties:{sessionID:{type:"string"},mode:{type:"string",enum:["auto","accept-edits","default","plan"]}},required:["sessionID","mode"],additionalProperties:!1},output:L},setCodeMode:{input:{type:"object",properties:{sessionID:{type:"string"},codeModeEnabled:{type:"boolean"}},required:["sessionID","codeModeEnabled"],additionalProperties:!1},output:L},setAccount:{input:{type:"object",properties:{sessionID:{type:"string"},account:{type:"string"}},required:["account"],additionalProperties:!1},output:L},setAgent:{input:{type:"object",properties:{sessionID:{type:"string"},agent:{type:"string"}},required:["agent"],additionalProperties:!1},output:L},listAgents:{input:{type:"object",properties:{sessionID:{type:"string"}},additionalProperties:!1},output:{type:"object",properties:{agents:{type:"array",items:{type:"string"}},defaultAgent:{anyOf:[{type:"string"},{type:"null"}]}},required:["agents","defaultAgent"],additionalProperties:!1}},resetSession:{input:ze,output:L},warmSession:{input:{type:"object",properties:{sessionID:{type:"string"}},additionalProperties:!1},output:L},reloadModels:{input:{type:"object",properties:{},additionalProperties:!1},output:{type:"object",properties:{modelCount:{type:"number"}},required:["modelCount"],additionalProperties:!1}}},events:{updated:{schema:{type:"object",properties:{sessionID:{type:"string"},agent:{anyOf:[{type:"string"},{type:"null"}]},mode:{type:"string",enum:["auto","accept-edits","default","plan"]},connected:{type:"boolean"},busy:{type:"boolean"}},required:["sessionID"],additionalProperties:!1}}}};var De=t.template("<div class=agy-sec><div class=agy-sec-head><span class=agy-sec-title>Account (agym)</span><span class=agy-sec-badge></span></div><div role=group class=agy-bridge-seg>"),et=t.template("<div class=agy-sec><div class=agy-sec-head><span class=agy-sec-title>Agent</span><span class=agy-sec-badge></span></div><div role=group class=agy-bridge-seg><button type=button class=agy-bridge-btn><span>none"),tt=t.template("<div class=agy-pop><div class=agy-status><div class=agy-status-main><span class=agy-dot aria-hidden=true></span><span class=agy-status-text></span></div><div class=agy-meta-chips><span class=agy-chip></span></div></div><div class=agy-sec><div class=agy-sec-head><span class=agy-sec-title>Approval mode</span></div><div role=group class=agy-mode-grid></div><p class=agy-hint></p></div><div class=agy-sec><div class=agy-sec-head><span class=agy-sec-title>ACP mode</span><span class=agy-sec-badge></span></div><div role=group class=agy-bridge-seg><button type=button class=agy-bridge-btn><span>Pure ACP</span></button><button type=button class=agy-bridge-btn><span>+ Code Mode</span></button></div><p class=agy-hint></p></div><div class=agy-actions>"),at=t.template("<div role=alert class=agy-alert><span class=agy-alert-icon aria-hidden=true></span><span class=agy-alert-body>"),nt=t.template("<span class=agy-check-icon aria-hidden=true>"),rt=t.template("<button type=button class=agy-seg-btn><span>"),je=t.template("<button type=button class=agy-bridge-btn><span>");const it="antigravity-acp",qe=1e4,ee={auto:"Auto","accept-edits":"Accept edits",default:"Ask",plan:"Plan"},be=[{id:"auto",label:"Auto",detail:"Skips all permission prompts (--dangerously-skip-permissions)."},{id:"accept-edits",label:"Accept edits",detail:"Approves file edits; prompts before shell commands."},{id:"default",label:"Ask",detail:"Prompts before file edits and shell commands."},{id:"plan",label:"Plan",detail:"Creates a plan before executing changes."}];function K(n){if(n instanceof Error)return n.message;if(typeof n=="string")return n;try{const x=JSON.stringify(n);return x===void 0?String(n):x}catch{return String(n)}}const st=`
.agy-pop {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 2px 4px 4px;
  box-sizing: border-box;
  color: var(--v2-text-text-base, #fafafa);
  font-family: var(--v2-font-family-sans, ui-sans-serif, system-ui, -apple-system, sans-serif);
  font-size: 13px;
  line-height: 18px;
  letter-spacing: -0.04px;
  font-variant-numeric: tabular-nums;
}

.agy-status {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 9px;
  border-radius: 7px;
  background: var(--v2-background-bg-base, #161616);
  border: 0.5px solid var(--v2-border-border-muted, rgba(255, 255, 255, 0.08));
}

.agy-status-main {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.agy-dot {
  width: 7px;
  height: 7px;
  flex-shrink: 0;
  border-radius: 999px;
  background: var(--v2-text-text-faint, #777777);
}
.agy-dot[data-state="connected"] { background: var(--v2-state-fg-success, #4ade80); }
.agy-dot[data-state="busy"] {
  background: var(--v2-state-fg-info, #60a5fa);
  animation: agy-pulse 1.5s ease-in-out infinite;
}
.agy-dot[data-state="cooldown"] { background: var(--v2-state-fg-warning, #f59e0b); }
.agy-dot[data-state="error"] { background: var(--v2-state-fg-danger, #f87171); }

@keyframes agy-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.42; }
}
:root[data-motion="reduce"] .agy-dot[data-state="busy"] { animation: none; }
@media (prefers-reduced-motion: reduce) {
  .agy-dot[data-state="busy"] { animation: none; }
}

.agy-status-text {
  font-size: 12.5px;
  font-weight: 530;
  color: var(--v2-text-text-base, #fafafa);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.agy-meta-chips {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.agy-chip {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 5px;
  background: var(--v2-background-bg-layer-02, #2e2e2e);
  color: var(--v2-text-text-muted, #aeaeae);
  font-size: 11px;
  font-weight: 500;
  line-height: 16px;
  white-space: nowrap;
}

.agy-alert {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  padding: 7px 9px;
  border-radius: 7px;
  font-size: 12px;
  line-height: 16px;
  word-break: break-word;
  border: 0.5px solid var(--v2-state-border-danger, rgba(248, 113, 113, 0.3));
  background: var(--v2-state-bg-danger, rgba(127, 29, 29, 0.35));
  color: var(--v2-state-fg-danger, #fca5a5);
}
.agy-alert[data-tone="warning"] {
  border-color: var(--v2-state-border-warning, rgba(245, 158, 11, 0.35));
  background: var(--v2-state-bg-warning, rgba(120, 53, 15, 0.35));
  color: var(--v2-state-fg-warning, #fcd34d);
}
.agy-alert-icon {
  flex-shrink: 0;
  margin-top: 1px;
}
.agy-alert-body {
  min-width: 0;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.agy-sec {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.agy-sec-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.agy-sec-title {
  font-size: 11px;
  font-weight: 530;
  line-height: 15px;
  color: var(--v2-text-text-faint, #888888);
  user-select: none;
}

.agy-sec-badge {
  font-size: 11px;
  font-weight: 500;
  line-height: 15px;
  color: var(--v2-text-text-muted, #aeaeae);
}

.agy-mode-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 5px;
}

.agy-seg-btn {
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-block-size: 30px;
  padding: 5px 9px;
  border-radius: 6px;
  border: 0.5px solid var(--v2-border-border-muted, rgba(255, 255, 255, 0.08));
  background: var(--v2-background-bg-base, #161616);
  color: var(--v2-text-text-muted, #aeaeae);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 480;
  line-height: 16px;
  text-align: left;
  cursor: pointer;
  transition: background-color 100ms ease, border-color 100ms ease, color 100ms ease;
}
.agy-seg-btn:hover:not(:disabled, [aria-pressed="true"]) {
  background: var(--v2-overlay-simple-overlay-hover, rgba(255, 255, 255, 0.06));
  color: var(--v2-text-text-base, #fafafa);
}
.agy-seg-btn[aria-pressed="true"] {
  background: var(--v2-background-bg-layer-02, #2e2e2e);
  border-color: var(--v2-border-border-strong, rgba(255, 255, 255, 0.2));
  color: var(--v2-text-text-base, #fafafa);
  font-weight: 540;
}
.agy-seg-btn[aria-pressed="true"] .agy-check-icon {
  color: var(--v2-state-fg-success, #4ade80);
}
.agy-seg-btn:focus-visible {
  outline: 2px solid var(--v2-border-border-focus, #3b82f6);
  outline-offset: 1px;
}
.agy-seg-btn:disabled {
  opacity: 0.6;
  cursor: default;
}

.agy-bridge-seg {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 3px;
  padding: 3px;
  border-radius: 7px;
  background: var(--v2-background-bg-base, #161616);
  border: 0.5px solid var(--v2-border-border-muted, rgba(255, 255, 255, 0.08));
}

.agy-bridge-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-block-size: 28px;
  padding: 4px 8px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--v2-text-text-muted, #aeaeae);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 500;
  line-height: 16px;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 100ms ease, color 100ms ease;
}
.agy-bridge-btn:hover:not(:disabled, [aria-pressed="true"]) {
  background: var(--v2-overlay-simple-overlay-hover, rgba(255, 255, 255, 0.06));
  color: var(--v2-text-text-base, #fafafa);
}
.agy-bridge-btn[aria-pressed="true"] {
  background: var(--v2-background-bg-layer-02, #2e2e2e);
  color: var(--v2-text-text-base, #fafafa);
  box-shadow: var(--v2-elevation-elements, inset 0 0 0 0.5px rgba(255, 255, 255, 0.14));
  font-weight: 540;
}
.agy-bridge-btn:focus-visible {
  outline: 2px solid var(--v2-border-border-focus, #3b82f6);
  outline-offset: 1px;
}
.agy-bridge-btn:disabled {
  opacity: 0.6;
  cursor: default;
}

.agy-hint {
  margin: 0;
  font-size: 11.5px;
  line-height: 15px;
  color: var(--v2-text-text-muted, #9a9a9a);
}

.agy-actions {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 6px;
  padding-top: 8px;
  border-top: 0.5px solid var(--v2-border-border-muted, rgba(255, 255, 255, 0.08));
}

.agy-action-btn {
  width: 100%;
  min-width: 0;
  justify-content: center;
}
`,ot=J.Plugin.define({setup(n){n.add(J.Style,st);const x=()=>n.client.rpc(Ze),re=new Map,te=new Set,V=new Set,Q=new Map,R=new Set,W=new Map,X=new Map,ae=new Map,ne=new Map,Y=new Map,z=e=>{const r=(ae.get(e)??0)+1;return ae.set(e,r),r},N=e=>{let r=re.get(e);return r||(r=i.createSignal(void 0),re.set(e,r)),r},S=e=>({...e?{location:{directory:e}}:{},signal:n.signal}),j=(e,r,o)=>{if(o!==void 0){const y=ne.get(e)??0;if(o<y)return;ne.set(e,o)}else ne.set(e,ae.get(e)??0);const[g,f]=N(e),l=i.untrack(g);te.add(e),Q.delete(e),f(r),l?.starting&&!r.starting&&!r.connected&&R.delete(e),r.starting||X.delete(e),r.starting&&!n.signal.aborted&&i.untrack(()=>ie(e,void 0))},Z=(e,r,o=!1)=>{if(!e||n.signal.aborted)return Promise.resolve();if(!o){if(te.has(e)||V.has(e))return Promise.resolve();const l=Q.get(e);if(l!==void 0&&Date.now()-l<qe)return Promise.resolve()}const g=z(e);V.add(e);const f=x().getState({sessionID:e},S(r)).then(l=>{n.signal.aborted||j(e,l,g)}).catch(()=>{Q.set(e,Date.now())}).finally(()=>{V.delete(e)});return Y.set(e,f),f.finally(()=>{Y.get(e)===f&&Y.delete(e)}),f},Oe=(e,r)=>{if(!e||te.has(e)||V.has(e))return;const o=Q.get(e);o!==void 0&&Date.now()-o<qe||queueMicrotask(()=>{i.untrack(()=>Z(e,r,!1))})},Re=(e,r)=>{if(!e||n.signal.aborted)return;if(R.has(e)){const g=i.untrack(()=>N(e)[0]());if(g?.connected||g?.starting)return;R.delete(e)}R.add(e);const o=z(e);x().warmSession({sessionID:e},S(r)).then(g=>{n.signal.aborted||(!g.starting&&!g.connected&&R.delete(e),j(e,g,o))}).catch(()=>{R.delete(e)})},ie=(e,r)=>{if(!e||n.signal.aborted||W.has(e))return;const o=X.get(e)??0;X.set(e,o+1);const g=Math.min(1500*Math.pow(2,o),12e3);W.set(e,setTimeout(()=>{if(W.delete(e),n.signal.aborted)return;if(!i.untrack(()=>N(e)[0]())?.starting){X.delete(e);return}const l=()=>Z(e,r,!0),y=Y.get(e);(y?y.then(l,l):l()).finally(()=>{if(n.signal.aborted)return;i.untrack(()=>N(e)[0]())?.starting&&i.untrack(()=>ie(e,r))})},g))};function Te(e){const r=i.createUniqueId(),[o,g]=i.createSignal(null),[f,l]=i.createSignal(!1),[y,T]=i.createSignal(null),[C,_]=i.createSignal(null),[q,fe]=i.createSignal(!1),[Fe,P]=i.createSignal(null),[Ue,ye]=i.createSignal(Date.now()),F=()=>e.session.id,I=()=>e.session.directory,p=()=>N(F())[0]();i.createEffect(()=>{const a=F(),s=I();i.untrack(()=>Z(a,s,!0))}),i.createEffect(()=>{const a=p()?.cooldownUntil;if(!a||a<=Date.now())return;ye(Date.now());const s=setInterval(()=>{const u=Date.now();ye(u),u>=a&&clearInterval(s)},1e3);i.onCleanup(()=>clearInterval(s))});const oe=()=>p()?.mode??"auto",H=()=>p()?.codeModeEnabled??!0,Be=()=>be.find(a=>a.id===oe())??be[0],le=()=>{const a=p()?.cooldownUntil;if(!a)return 0;const s=a-Ue();return s>0?Math.ceil(s/1e3):0},Le=()=>{const a=p();return a?.busy||a?.starting?"busy":le()>0?"cooldown":a?.lastError?"error":a?.connected?"connected":"idle"},Ne=()=>{const a=p();if(a?.busy)return"Running";if(a?.starting)return"Starting...";const s=le();return s>0?`Cooldown · ${s}s`:a?.lastError?"Error":a?.connected?"Connected":"Standby"},Ie=()=>{const a=Fe();if(a)return{tone:"danger",text:a};const s=le(),u=p();if(s>0)return{tone:"warning",text:`Circuit breaker paused requests for ${s}s after upstream API error${u?.lastError?`: ${u.lastError}`:"."}`};if(u?.lastError)return{tone:"danger",text:u.lastError}},ve=()=>{const a=p();return a?a.codeModeEnabled?a.relayedToolCount>0?`Code Mode (${a.relayedToolCount})`:"Code Mode":"Pure ACP":"Code Mode"},He=async a=>{if(o()!==null||oe()===a)return;const s=F(),u=I();P(null),g(a);const M=z(s);try{const b=await x().setMode({sessionID:s,mode:a},S(u));j(s,b,M)}catch(b){P(K(b))}finally{g(null)}},me=async a=>{if(f()||H()===a)return;const s=F(),u=I();P(null),l(!0);const M=z(s);try{const b=await x().setCodeMode({sessionID:s,codeModeEnabled:a},S(u));j(s,b,M),n.toast.show({title:"ACP mode updated",description:a?"Code Mode MCP attached (single 'oc' server, switching reconnects with a plain-text handoff of conversation context)":"Pure ACP — 100% native agy acp, zero bridged MCPs (switching reconnects with a plain-text handoff of conversation context)",variant:"success"})}catch(b){P(K(b))}finally{l(!1)}},Ge=async a=>{if(y()||p()?.account===a)return;const s=F(),u=I();P(null),T(a);const M=z(s);try{const b=await x().setAccount({sessionID:s,account:a},S(u));j(s,b,M),n.toast.show({title:"Antigravity account switched",description:`Now using ${b.account}`,variant:"success"})}catch(b){P(K(b))}finally{T(null)}},he=async a=>{if(C()||(p()?.agent??"none")===a)return;const s=F(),u=I();P(null),_(a);const M=z(s);try{const b=await x().setAgent({sessionID:s,agent:a},S(u));j(s,b,M),n.toast.show({title:"Antigravity agent switched",description:b.agent?`Now using ${b.agent}`:"Using agy's default (no --agent flag)",variant:"success"})}catch(b){P(K(b))}finally{_(null)}},Je=async()=>{if(q())return;const a=F(),s=I();P(null),fe(!0);try{const u=await x().reloadModels({},S(s));Z(a,s,!0),n.toast.show({title:"Antigravity models refreshed",description:`${u.modelCount} models available`,variant:"success"})}catch(u){P(K(u))}finally{fe(!1)}},we=`${r}-mode`,xe=`${r}-mode-hint`,Ce=`${r}-bridge`,de=`${r}-bridge-hint`;return(()=>{var a=tt(),s=a.firstChild,u=s.firstChild,M=u.firstChild,b=M.nextSibling,Ke=u.nextSibling,Ve=Ke.firstChild,ce=s.nextSibling,Ae=ce.firstChild,Qe=Ae.firstChild,ge=Ae.nextSibling,Se=ge.nextSibling,$e=ce.nextSibling,ke=$e.firstChild,Pe=ke.firstChild,We=Pe.nextSibling,ue=ke.nextSibling,U=ue.firstChild,Xe=U.firstChild,G=U.nextSibling,Ye=G.firstChild,Me=ue.nextSibling,pe=$e.nextSibling;return t.insert(b,Ne),t.insert(Ve,ve),t.insert(a,t.createComponent(i.Show,{get when(){return Ie()},children:d=>(()=>{var v=at(),$=v.firstChild,m=$.nextSibling;return t.insert($,t.createComponent(n.ui.Icon,{get name(){return d().tone==="warning"?"warning":"circle-exclamation"},size:"small"})),t.insert(m,()=>d().text),t.effect(h=>{var c=d().tone,E=d().text;return c!==h.e&&t.setAttribute(v,"data-tone",h.e=c),E!==h.t&&t.setAttribute(v,"title",h.t=E),h},{e:void 0,t:void 0}),v})()}),ce),t.setAttribute(Qe,"id",we),t.setAttribute(ge,"aria-labelledby",we),t.insert(ge,t.createComponent(i.For,{each:be,children:d=>{const v=()=>oe()===d.id,$=()=>o()===d.id;return(()=>{var m=rt(),h=m.firstChild;return m.$$click=()=>{He(d.id)},t.setAttribute(m,"aria-describedby",xe),t.insert(h,()=>d.label),t.insert(m,t.createComponent(i.Show,{get when(){return!$()},get fallback(){return t.createComponent(n.ui.Loader,{size:"small"})},get children(){return t.createComponent(i.Show,{get when(){return v()},get children(){var c=nt();return t.insert(c,t.createComponent(n.ui.Icon,{name:"check-small",size:"small"})),c}})}}),null),t.effect(c=>{var E=v(),w=o()!==null;return E!==c.e&&t.setAttribute(m,"aria-pressed",c.e=E),w!==c.t&&(m.disabled=c.t=w),c},{e:void 0,t:void 0}),m})()}})),t.setAttribute(Se,"id",xe),t.insert(Se,()=>Be().detail),t.setAttribute(Pe,"id",Ce),t.insert(We,ve),t.setAttribute(ue,"aria-labelledby",Ce),U.$$click=()=>{me(!1)},t.setAttribute(U,"aria-describedby",de),t.insert(U,t.createComponent(i.Show,{get when(){return t.memo(()=>!!f())()&&H()},get children(){return t.createComponent(n.ui.Loader,{size:"small"})}}),Xe),G.$$click=()=>{me(!0)},t.setAttribute(G,"aria-describedby",de),t.insert(G,t.createComponent(i.Show,{get when(){return t.memo(()=>!!f())()&&!H()},get children(){return t.createComponent(n.ui.Loader,{size:"small"})}}),Ye),t.setAttribute(Me,"id",de),t.insert(Me,()=>H()?"Code Mode default: attaches only the single 'oc' Code Mode MCP server (zero prompt injection; switching reconnects with a plain-text handoff of conversation context).":"Pure ACP opt-out: mcpServers [], zero bridged MCPs, 100% native agy acp (switching reconnects with a plain-text handoff of conversation context)."),t.insert(a,t.createComponent(i.Show,{get when(){return(p()?.availableAccounts?.length??0)>1},get children(){var d=De(),v=d.firstChild,$=v.firstChild,m=$.nextSibling,h=v.nextSibling;return t.insert(m,()=>p()?.account??"ithea"),t.insert(h,t.createComponent(i.For,{get each(){return p()?.availableAccounts??[]},children:c=>{const E=()=>p()?.account===c,w=()=>y()===c;return(()=>{var k=je(),B=k.firstChild;return k.$$click=()=>{Ge(c)},t.insert(k,t.createComponent(i.Show,{get when(){return w()},get children(){return t.createComponent(n.ui.Loader,{size:"small"})}}),B),t.insert(B,c),t.effect(A=>{var D=E(),O=!!y();return D!==A.e&&t.setAttribute(k,"aria-pressed",A.e=D),O!==A.t&&(k.disabled=A.t=O),A},{e:void 0,t:void 0}),k})()}})),d}}),pe),t.insert(a,t.createComponent(i.Show,{get when(){return(p()?.availableAgents?.length??0)>0},get children(){var d=et(),v=d.firstChild,$=v.firstChild,m=$.nextSibling,h=v.nextSibling,c=h.firstChild,E=c.firstChild;return t.insert(m,()=>p()?.agent??"none"),c.$$click=()=>{he("none")},t.insert(c,t.createComponent(i.Show,{get when(){return C()==="none"},get children(){return t.createComponent(n.ui.Loader,{size:"small"})}}),E),t.insert(h,t.createComponent(i.For,{get each(){return p()?.availableAgents??[]},children:w=>{const k=()=>p()?.agent===w,B=()=>C()===w;return(()=>{var A=je(),D=A.firstChild;return A.$$click=()=>{he(w)},t.insert(A,t.createComponent(i.Show,{get when(){return B()},get children(){return t.createComponent(n.ui.Loader,{size:"small"})}}),D),t.insert(D,w),t.effect(O=>{var _e=k(),Ee=!!C();return _e!==O.e&&t.setAttribute(A,"aria-pressed",O.e=_e),Ee!==O.t&&(A.disabled=O.t=Ee),O},{e:void 0,t:void 0}),A})()}}),null),t.effect(w=>{var k=!p()?.agent,B=!!C();return k!==w.e&&t.setAttribute(c,"aria-pressed",w.e=k),B!==w.t&&(c.disabled=w.t=B),w},{e:void 0,t:void 0}),d}}),pe),t.insert(pe,t.createComponent(n.ui.Button,{size:"small",variant:"neutral",icon:"refresh",get busy(){return q()},class:"agy-action-btn",onClick:()=>{Je()},get children(){return`Models (${p()?.modelCount??9})`}})),t.effect(d=>{var v=Le(),$=!H(),m=f(),h=H(),c=f();return v!==d.e&&t.setAttribute(M,"data-state",d.e=v),$!==d.t&&t.setAttribute(U,"aria-pressed",d.t=$),m!==d.a&&(U.disabled=d.a=m),h!==d.o&&t.setAttribute(G,"aria-pressed",d.o=h),c!==d.i&&(G.disabled=d.i=c),d},{e:void 0,t:void 0,a:void 0,o:void 0,i:void 0}),a})()}n.add(J.ComposerPill,{id:"controls",order:-10,show(e){if(e.screen.composer.model()?.providerID!==it)return;const o=e.session.id,g=e.session.directory,[f]=i.untrack(()=>N(o));Oe(o,g),i.untrack(()=>Re(o,g));const l=f(),y=l?.mode??"auto",T=!!(l?.cooldownUntil&&l.cooldownUntil>Date.now());l?.starting&&i.untrack(()=>ie(o,g));const C=l?`ACP · ${l.agent??"none"}`:"ACP";let _=`${C} · ${ee[y]}`,q;return l?.busy?(_=`${C} · ${ee[y]} · Running`,q="success"):l?.starting?_=`${C} · ${ee[y]} · Starting...`:T?(_=`${C} · Cooldown`,q="warning"):l?.lastError?(_=`${C} · ${ee[y]} · Error`,q="danger"):l?.connected&&(_=`${C} · ${ee[y]} · Connected`,q="success"),{icon:"brain",label:_,title:"Antigravity ACP",tone:q}},menu:e=>Te(e)});const se=()=>{const e=n.sessions.current();if(!e)return;const r=e.directory??e.location?.directory;return{sessionID:e.id,directory:r}};return n.add(J.Command,()=>({id:"reset",title:"Antigravity ACP: Reset Session",section:"session",slash:{name:"agy-reset"},run:async()=>{const e=se();if(!e)return;const r=z(e.sessionID),o=await x().resetSession({sessionID:e.sessionID},S(e.directory));j(e.sessionID,o,r),n.toast.show({title:"Antigravity ACP session reset",variant:"success"})}})),n.add(J.Command,()=>({id:"reload",title:"Antigravity ACP: Reload Models",section:"model",slash:{name:"agy-reload"},run:async()=>{const e=se(),r=await x().reloadModels({},S(e?.directory));e&&Z(e.sessionID,e.directory,!0),n.toast.show({title:"Antigravity models refreshed",description:`${r.modelCount} models available`,variant:"success"})}})),n.add(J.Command,()=>({id:"agent",title:"Antigravity ACP: Switch Agent",section:"model",slash:{name:"agy-agent",arguments:!0},run:async e=>{const r=se();if(!r)return;const o=(e??"").trim();try{if(!o){const l=await x().getState({sessionID:r.sessionID},S(r.directory)),y=l.agent??"none (no --agent flag)",T=[...l.availableAgents??[],"none"].join(", ");n.toast.show({title:`Antigravity agent: ${y}`,description:`Available: ${T}. Use /agy-agent <name|none>.`});return}const g=z(r.sessionID),f=await x().setAgent({sessionID:r.sessionID,agent:o},S(r.directory));j(r.sessionID,f,g),n.toast.show({title:"Antigravity agent switched",description:f.agent?`Now using ${f.agent}`:"Using agy's default (no --agent flag)",variant:"success"})}catch(g){n.toast.show({title:"Antigravity agent switch failed",description:K(g),variant:"error"})}}})),()=>{re.clear(),te.clear(),V.clear(),Q.clear(),R.clear(),ae.clear(),ne.clear(),Y.clear();for(const e of W.values())clearTimeout(e);W.clear(),X.clear()}}});t.delegateEvents(["click"]);exports.default=ot;
