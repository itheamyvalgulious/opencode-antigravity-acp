"use strict";Object.defineProperties(exports,{__esModule:{value:!0},[Symbol.toStringTag]:{value:"Module"}});const t=require("solid-js/web"),i=require("solid-js"),I=require("@opencode/plugin/gui"),Ze=require("@opencode/plugin/rpc"),ze={type:"object",properties:{sessionID:{type:"string"}},required:["sessionID"],additionalProperties:!1},B={type:"object",properties:{sessionID:{type:"string"},mode:{type:"string",enum:["auto","accept-edits","default","plan"]},codeModeEnabled:{type:"boolean"},account:{type:"string"},availableAccounts:{type:"array",items:{type:"string"}},agent:{anyOf:[{type:"string"},{type:"null"}]},availableAgents:{type:"array",items:{type:"string"}},starting:{type:"boolean"},acpSessionId:{anyOf:[{type:"string"},{type:"null"}]},connected:{type:"boolean"},busy:{type:"boolean"},modelCount:{type:"number"},relayedToolCount:{type:"number"},lastError:{anyOf:[{type:"string"},{type:"null"}]},cooldownUntil:{anyOf:[{type:"number"},{type:"null"}]}},required:["sessionID","mode","codeModeEnabled","account","availableAccounts","agent","availableAgents","starting","acpSessionId","connected","busy","modelCount","relayedToolCount","lastError","cooldownUntil"],additionalProperties:!1},De=Ze.Rpc.define({id:"antigravity-acp",methods:{getState:{input:ze,output:B},setMode:{input:{type:"object",properties:{sessionID:{type:"string"},mode:{type:"string",enum:["auto","accept-edits","default","plan"]}},required:["sessionID","mode"],additionalProperties:!1},output:B},setCodeMode:{input:{type:"object",properties:{sessionID:{type:"string"},codeModeEnabled:{type:"boolean"}},required:["sessionID","codeModeEnabled"],additionalProperties:!1},output:B},setAccount:{input:{type:"object",properties:{sessionID:{type:"string"},account:{type:"string"}},required:["account"],additionalProperties:!1},output:B},setAgent:{input:{type:"object",properties:{sessionID:{type:"string"},agent:{type:"string"}},required:["agent"],additionalProperties:!1},output:B},resetSession:{input:ze,output:B},warmSession:{input:{type:"object",properties:{sessionID:{type:"string"}},additionalProperties:!1},output:B},reloadModels:{input:{type:"object",properties:{},additionalProperties:!1},output:{type:"object",properties:{modelCount:{type:"number"}},required:["modelCount"],additionalProperties:!1}}},events:{}});var et=t.template("<div class=agy-sec><div class=agy-sec-head><span class=agy-sec-title>Account (agym)</span><span class=agy-sec-badge></span></div><div role=group class=agy-bridge-seg>"),tt=t.template("<div class=agy-sec><div class=agy-sec-head><span class=agy-sec-title>Agent</span><span class=agy-sec-badge></span></div><div role=group class=agy-bridge-seg><button type=button class=agy-bridge-btn><span>none"),at=t.template("<div class=agy-pop><div class=agy-status><div class=agy-status-main><span class=agy-dot aria-hidden=true></span><span class=agy-status-text></span></div><div class=agy-meta-chips><span class=agy-chip></span></div></div><div class=agy-sec><div class=agy-sec-head><span class=agy-sec-title>Approval mode</span></div><div role=group class=agy-mode-grid></div><p class=agy-hint></p></div><div class=agy-sec><div class=agy-sec-head><span class=agy-sec-title>ACP mode</span><span class=agy-sec-badge></span></div><div role=group class=agy-bridge-seg><button type=button class=agy-bridge-btn><span>Pure ACP</span></button><button type=button class=agy-bridge-btn><span>+ Code Mode</span></button></div><p class=agy-hint></p></div><div class=agy-actions>"),nt=t.template("<div role=alert class=agy-alert><span class=agy-alert-icon aria-hidden=true></span><span class=agy-alert-body>"),rt=t.template("<span class=agy-check-icon aria-hidden=true>"),it=t.template("<button type=button class=agy-seg-btn><span>"),je=t.template("<button type=button class=agy-bridge-btn><span>");const ot="antigravity-acp",qe=1e4,D={auto:"Auto","accept-edits":"Accept edits",default:"Ask",plan:"Plan"},pe=[{id:"auto",label:"Auto",detail:"Skips all permission prompts (--dangerously-skip-permissions)."},{id:"accept-edits",label:"Accept edits",detail:"Approves file edits; prompts before shell commands."},{id:"default",label:"Ask",detail:"Prompts before file edits and shell commands."},{id:"plan",label:"Plan",detail:"Creates a plan before executing changes."}];function J(n){if(n instanceof Error)return n.message;if(typeof n=="string")return n;try{const x=JSON.stringify(n);return x===void 0?String(n):x}catch{return String(n)}}const st=`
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
`,lt=I.Plugin.define({setup(n){n.add(I.Style,st);const x=()=>n.client.rpc(De),ne=new Map,ee=new Set,K=new Set,V=new Map,O=new Set,Q=new Map,W=new Map,te=new Map,ae=new Map,X=new Map,E=e=>{const r=(te.get(e)??0)+1;return te.set(e,r),r},L=e=>{let r=ne.get(e);return r||(r=i.createSignal(void 0),ne.set(e,r)),r},S=e=>({...e?{location:{directory:e}}:{},signal:n.signal}),z=(e,r,s)=>{if(s!==void 0){const v=ae.get(e)??0;if(s<v)return;ae.set(e,s)}else ae.set(e,te.get(e)??0);const[g,f]=L(e),d=i.untrack(g);ee.add(e),V.delete(e),f(r),d?.starting&&!r.starting&&!r.connected&&O.delete(e),r.starting||W.delete(e),r.starting&&!n.signal.aborted&&i.untrack(()=>re(e,void 0))},Y=(e,r,s=!1)=>{if(!e||n.signal.aborted)return Promise.resolve();if(!s){if(ee.has(e)||K.has(e))return Promise.resolve();const d=V.get(e);if(d!==void 0&&Date.now()-d<qe)return Promise.resolve()}const g=E(e);K.add(e);const f=x().getState({sessionID:e},S(r)).then(d=>{n.signal.aborted||z(e,d,g)}).catch(()=>{V.set(e,Date.now())}).finally(()=>{K.delete(e)});return X.set(e,f),f.finally(()=>{X.get(e)===f&&X.delete(e)}),f},Oe=(e,r)=>{if(!e||ee.has(e)||K.has(e))return;const s=V.get(e);s!==void 0&&Date.now()-s<qe||queueMicrotask(()=>{i.untrack(()=>Y(e,r,!1))})},Re=(e,r)=>{if(!e||n.signal.aborted)return;if(O.has(e)){const g=i.untrack(()=>L(e)[0]());if(g?.connected||g?.starting)return;O.delete(e)}O.add(e);const s=E(e);x().warmSession({sessionID:e},S(r)).then(g=>{n.signal.aborted||(!g.starting&&!g.connected&&O.delete(e),z(e,g,s))}).catch(()=>{O.delete(e)})},re=(e,r)=>{if(!e||n.signal.aborted||Q.has(e))return;const s=W.get(e)??0;W.set(e,s+1);const g=Math.min(1500*Math.pow(2,s),12e3);Q.set(e,setTimeout(()=>{if(Q.delete(e),n.signal.aborted)return;if(!i.untrack(()=>L(e)[0]())?.starting){W.delete(e);return}const d=()=>Y(e,r,!0),v=X.get(e);(v?v.then(d,d):d()).finally(()=>{if(n.signal.aborted)return;i.untrack(()=>L(e)[0]())?.starting&&i.untrack(()=>re(e,r))})},g))};function Te(e){const r=i.createUniqueId(),[s,g]=i.createSignal(null),[f,d]=i.createSignal(!1),[v,R]=i.createSignal(null),[C,j]=i.createSignal(null),[be,fe]=i.createSignal(!1),[Fe,P]=i.createSignal(null),[Ue,ve]=i.createSignal(Date.now()),T=()=>e.session.id,N=()=>e.session.directory,p=()=>L(T())[0]();i.createEffect(()=>{const a=T(),o=N();i.untrack(()=>Y(a,o,!0))}),i.createEffect(()=>{const a=p()?.cooldownUntil;if(!a||a<=Date.now())return;ve(Date.now());const o=setInterval(()=>{const u=Date.now();ve(u),u>=a&&clearInterval(o)},1e3);i.onCleanup(()=>clearInterval(o))});const oe=()=>p()?.mode??"auto",H=()=>p()?.codeModeEnabled??!0,Be=()=>pe.find(a=>a.id===oe())??pe[0],se=()=>{const a=p()?.cooldownUntil;if(!a)return 0;const o=a-Ue();return o>0?Math.ceil(o/1e3):0},Le=()=>{const a=p();return a?.busy||a?.starting?"busy":se()>0?"cooldown":a?.lastError?"error":a?.connected?"connected":"idle"},Ne=()=>{const a=p();if(a?.busy)return"Running";if(a?.starting)return"Starting...";const o=se();return o>0?`Cooldown · ${o}s`:a?.lastError?"Error":a?.connected?"Connected":"Standby"},He=()=>{const a=Fe();if(a)return{tone:"danger",text:a};const o=se(),u=p();if(o>0)return{tone:"warning",text:`Circuit breaker paused requests for ${o}s after upstream API error${u?.lastError?`: ${u.lastError}`:"."}`};if(u?.lastError)return{tone:"danger",text:u.lastError}},ye=()=>{const a=p();return a?a.codeModeEnabled?a.relayedToolCount>0?`Code Mode (${a.relayedToolCount})`:"Code Mode":"Pure ACP":"Code Mode"},Ge=async a=>{if(s()!==null||oe()===a)return;const o=T(),u=N();P(null),g(a);const M=E(o);try{const b=await x().setMode({sessionID:o,mode:a},S(u));z(o,b,M)}catch(b){P(J(b))}finally{g(null)}},me=async a=>{if(f()||H()===a)return;const o=T(),u=N();P(null),d(!0);const M=E(o);try{const b=await x().setCodeMode({sessionID:o,codeModeEnabled:a},S(u));z(o,b,M),n.toast.show({title:"ACP mode updated",description:a?"Code Mode MCP attached (single 'oc' server, switching reconnects with a plain-text handoff of conversation context)":"Pure ACP — 100% native agy acp, zero bridged MCPs (switching reconnects with a plain-text handoff of conversation context)",variant:"success"})}catch(b){P(J(b))}finally{d(!1)}},Ie=async a=>{if(v()||p()?.account===a)return;const o=T(),u=N();P(null),R(a);const M=E(o);try{const b=await x().setAccount({sessionID:o,account:a},S(u));z(o,b,M),n.toast.show({title:"Antigravity account switched",description:`Now using ${b.account}`,variant:"success"})}catch(b){P(J(b))}finally{R(null)}},he=async a=>{if(C()||(p()?.agent??"none")===a)return;const o=T(),u=N();P(null),j(a);const M=E(o);try{const b=await x().setAgent({sessionID:o,agent:a},S(u));z(o,b,M),n.toast.show({title:"Antigravity agent switched",description:b.agent?`Now using ${b.agent}`:"Using agy's default (no --agent flag)",variant:"success"})}catch(b){P(J(b))}finally{j(null)}},Je=async()=>{if(be())return;const a=T(),o=N();P(null),fe(!0);try{const u=await x().reloadModels({},S(o));Y(a,o,!0),n.toast.show({title:"Antigravity models refreshed",description:`${u.modelCount} models available`,variant:"success"})}catch(u){P(J(u))}finally{fe(!1)}},we=`${r}-mode`,xe=`${r}-mode-hint`,Ce=`${r}-bridge`,le=`${r}-bridge-hint`;return(()=>{var a=at(),o=a.firstChild,u=o.firstChild,M=u.firstChild,b=M.nextSibling,Ke=u.nextSibling,Ve=Ke.firstChild,de=o.nextSibling,Ae=de.firstChild,Qe=Ae.firstChild,ce=Ae.nextSibling,Se=ce.nextSibling,$e=de.nextSibling,ke=$e.firstChild,Pe=ke.firstChild,We=Pe.nextSibling,ge=ke.nextSibling,F=ge.firstChild,Xe=F.firstChild,G=F.nextSibling,Ye=G.firstChild,Me=ge.nextSibling,ue=$e.nextSibling;return t.insert(b,Ne),t.insert(Ve,ye),t.insert(a,t.createComponent(i.Show,{get when(){return He()},children:l=>(()=>{var y=nt(),$=y.firstChild,m=$.nextSibling;return t.insert($,t.createComponent(n.ui.Icon,{get name(){return l().tone==="warning"?"warning":"circle-exclamation"},size:"small"})),t.insert(m,()=>l().text),t.effect(h=>{var c=l().tone,_=l().text;return c!==h.e&&t.setAttribute(y,"data-tone",h.e=c),_!==h.t&&t.setAttribute(y,"title",h.t=_),h},{e:void 0,t:void 0}),y})()}),de),t.setAttribute(Qe,"id",we),t.setAttribute(ce,"aria-labelledby",we),t.insert(ce,t.createComponent(i.For,{each:pe,children:l=>{const y=()=>oe()===l.id,$=()=>s()===l.id;return(()=>{var m=it(),h=m.firstChild;return m.$$click=()=>{Ge(l.id)},t.setAttribute(m,"aria-describedby",xe),t.insert(h,()=>l.label),t.insert(m,t.createComponent(i.Show,{get when(){return!$()},get fallback(){return t.createComponent(n.ui.Loader,{size:"small"})},get children(){return t.createComponent(i.Show,{get when(){return y()},get children(){var c=rt();return t.insert(c,t.createComponent(n.ui.Icon,{name:"check-small",size:"small"})),c}})}}),null),t.effect(c=>{var _=y(),w=s()!==null;return _!==c.e&&t.setAttribute(m,"aria-pressed",c.e=_),w!==c.t&&(m.disabled=c.t=w),c},{e:void 0,t:void 0}),m})()}})),t.setAttribute(Se,"id",xe),t.insert(Se,()=>Be().detail),t.setAttribute(Pe,"id",Ce),t.insert(We,ye),t.setAttribute(ge,"aria-labelledby",Ce),F.$$click=()=>{me(!1)},t.setAttribute(F,"aria-describedby",le),t.insert(F,t.createComponent(i.Show,{get when(){return t.memo(()=>!!f())()&&H()},get children(){return t.createComponent(n.ui.Loader,{size:"small"})}}),Xe),G.$$click=()=>{me(!0)},t.setAttribute(G,"aria-describedby",le),t.insert(G,t.createComponent(i.Show,{get when(){return t.memo(()=>!!f())()&&!H()},get children(){return t.createComponent(n.ui.Loader,{size:"small"})}}),Ye),t.setAttribute(Me,"id",le),t.insert(Me,()=>H()?"Code Mode default: attaches only the single 'oc' Code Mode MCP server (zero prompt injection; switching reconnects with a plain-text handoff of conversation context).":"Pure ACP opt-out: mcpServers [], zero bridged MCPs, 100% native agy acp (switching reconnects with a plain-text handoff of conversation context)."),t.insert(a,t.createComponent(i.Show,{get when(){return(p()?.availableAccounts?.length??0)>1},get children(){var l=et(),y=l.firstChild,$=y.firstChild,m=$.nextSibling,h=y.nextSibling;return t.insert(m,()=>p()?.account??"ithea"),t.insert(h,t.createComponent(i.For,{get each(){return p()?.availableAccounts??[]},children:c=>{const _=()=>p()?.account===c,w=()=>v()===c;return(()=>{var k=je(),U=k.firstChild;return k.$$click=()=>{Ie(c)},t.insert(k,t.createComponent(i.Show,{get when(){return w()},get children(){return t.createComponent(n.ui.Loader,{size:"small"})}}),U),t.insert(U,c),t.effect(A=>{var Z=_(),q=!!v();return Z!==A.e&&t.setAttribute(k,"aria-pressed",A.e=Z),q!==A.t&&(k.disabled=A.t=q),A},{e:void 0,t:void 0}),k})()}})),l}}),ue),t.insert(a,t.createComponent(i.Show,{get when(){return(p()?.availableAgents?.length??0)>0},get children(){var l=tt(),y=l.firstChild,$=y.firstChild,m=$.nextSibling,h=y.nextSibling,c=h.firstChild,_=c.firstChild;return t.insert(m,()=>p()?.agent??"none"),c.$$click=()=>{he("none")},t.insert(c,t.createComponent(i.Show,{get when(){return C()==="none"},get children(){return t.createComponent(n.ui.Loader,{size:"small"})}}),_),t.insert(h,t.createComponent(i.For,{get each(){return p()?.availableAgents??[]},children:w=>{const k=()=>p()?.agent===w,U=()=>C()===w;return(()=>{var A=je(),Z=A.firstChild;return A.$$click=()=>{he(w)},t.insert(A,t.createComponent(i.Show,{get when(){return U()},get children(){return t.createComponent(n.ui.Loader,{size:"small"})}}),Z),t.insert(Z,w),t.effect(q=>{var _e=k(),Ee=!!C();return _e!==q.e&&t.setAttribute(A,"aria-pressed",q.e=_e),Ee!==q.t&&(A.disabled=q.t=Ee),q},{e:void 0,t:void 0}),A})()}}),null),t.effect(w=>{var k=!p()?.agent,U=!!C();return k!==w.e&&t.setAttribute(c,"aria-pressed",w.e=k),U!==w.t&&(c.disabled=w.t=U),w},{e:void 0,t:void 0}),l}}),ue),t.insert(ue,t.createComponent(n.ui.Button,{size:"small",variant:"neutral",icon:"refresh",get busy(){return be()},class:"agy-action-btn",onClick:()=>{Je()},get children(){return`Models (${p()?.modelCount??9})`}})),t.effect(l=>{var y=Le(),$=!H(),m=f(),h=H(),c=f();return y!==l.e&&t.setAttribute(M,"data-state",l.e=y),$!==l.t&&t.setAttribute(F,"aria-pressed",l.t=$),m!==l.a&&(F.disabled=l.a=m),h!==l.o&&t.setAttribute(G,"aria-pressed",l.o=h),c!==l.i&&(G.disabled=l.i=c),l},{e:void 0,t:void 0,a:void 0,o:void 0,i:void 0}),a})()}n.add(I.ComposerPill,{id:"controls",order:-10,show(e){if(e.screen.composer.model()?.providerID!==ot)return;const s=e.session.id,g=e.session.directory,[f]=i.untrack(()=>L(s));Oe(s,g),i.untrack(()=>Re(s,g));const d=f(),v=d?.mode??"auto",R=!!(d?.cooldownUntil&&d.cooldownUntil>Date.now());d?.starting&&i.untrack(()=>re(s,g));let C=`ACP · ${D[v]}`,j;return d?.busy?(C=`ACP · ${D[v]} · Running`,j="success"):d?.starting?C=`ACP · ${D[v]} · Starting...`:R?(C="ACP · Cooldown",j="warning"):d?.lastError?(C=`ACP · ${D[v]} · Error`,j="danger"):d?.connected&&(C=`ACP · ${D[v]} · Connected`,j="success"),{icon:"brain",label:C,title:"Antigravity ACP",tone:j}},menu:e=>Te(e)});const ie=()=>{const e=n.sessions.current();if(!e)return;const r=e.directory??e.location?.directory;return{sessionID:e.id,directory:r}};return n.add(I.Command,()=>({id:"reset",title:"Antigravity ACP: Reset Session",section:"session",slash:{name:"agy-reset"},run:async()=>{const e=ie();if(!e)return;const r=E(e.sessionID),s=await x().resetSession({sessionID:e.sessionID},S(e.directory));z(e.sessionID,s,r),n.toast.show({title:"Antigravity ACP session reset",variant:"success"})}})),n.add(I.Command,()=>({id:"reload",title:"Antigravity ACP: Reload Models",section:"model",slash:{name:"agy-reload"},run:async()=>{const e=ie(),r=await x().reloadModels({},S(e?.directory));e&&Y(e.sessionID,e.directory,!0),n.toast.show({title:"Antigravity models refreshed",description:`${r.modelCount} models available`,variant:"success"})}})),n.add(I.Command,()=>({id:"agent",title:"Antigravity ACP: Switch Agent",section:"model",slash:{name:"agy-agent",arguments:!0},run:async e=>{const r=ie();if(!r)return;const s=(e??"").trim();try{if(!s){const d=await x().getState({sessionID:r.sessionID},S(r.directory)),v=d.agent??"none (no --agent flag)",R=[...d.availableAgents??[],"none"].join(", ");n.toast.show({title:`Antigravity agent: ${v}`,description:`Available: ${R}. Use /agy-agent <name|none>.`});return}const g=E(r.sessionID),f=await x().setAgent({sessionID:r.sessionID,agent:s},S(r.directory));z(r.sessionID,f,g),n.toast.show({title:"Antigravity agent switched",description:f.agent?`Now using ${f.agent}`:"Using agy's default (no --agent flag)",variant:"success"})}catch(g){n.toast.show({title:"Antigravity agent switch failed",description:J(g),variant:"error"})}}})),()=>{ne.clear(),ee.clear(),K.clear(),V.clear(),O.clear(),te.clear(),ae.clear(),X.clear();for(const e of Q.values())clearTimeout(e);Q.clear(),W.clear()}}});t.delegateEvents(["click"]);exports.default=lt;
