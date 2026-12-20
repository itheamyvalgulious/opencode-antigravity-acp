"use strict";Object.defineProperties(exports,{__esModule:{value:!0},[Symbol.toStringTag]:{value:"Module"}});const t=require("solid-js/web"),i=require("solid-js"),H=require("@opencode/plugin/gui"),Ze={type:"object",properties:{id:{type:"string"},window:{type:"string"},remainingFraction:{type:"number"},resetTime:{anyOf:[{type:"string"},{type:"null"}]},disabled:{type:"boolean"}},required:["id","window","remainingFraction","resetTime","disabled"],additionalProperties:!1},De={type:"object",properties:{name:{type:"string"},buckets:{type:"array",items:Ze}},required:["name","buckets"],additionalProperties:!1},et={type:"object",properties:{fetchedAt:{type:"number"},groups:{type:"array",items:De}},required:["fetchedAt","groups"],additionalProperties:!1},je={type:"object",properties:{sessionID:{type:"string"}},required:["sessionID"],additionalProperties:!1},B={type:"object",properties:{sessionID:{type:"string"},mode:{type:"string",enum:["auto","accept-edits","default","plan"]},codeModeEnabled:{type:"boolean"},account:{type:"string"},availableAccounts:{type:"array",items:{type:"string"}},agent:{anyOf:[{type:"string"},{type:"null"}]},availableAgents:{type:"array",items:{type:"string"}},starting:{type:"boolean"},acpSessionId:{anyOf:[{type:"string"},{type:"null"}]},connected:{type:"boolean"},busy:{type:"boolean"},modelCount:{type:"number"},relayedToolCount:{type:"number"},lastError:{anyOf:[{type:"string"},{type:"null"}]},cooldownUntil:{anyOf:[{type:"number"},{type:"null"}]}},required:["sessionID","mode","codeModeEnabled","account","availableAccounts","agent","availableAgents","starting","acpSessionId","connected","busy","modelCount","relayedToolCount","lastError","cooldownUntil"],additionalProperties:!1},tt={id:"antigravity-acp",methods:{getState:{input:je,output:B},setMode:{input:{type:"object",properties:{sessionID:{type:"string"},mode:{type:"string",enum:["auto","accept-edits","default","plan"]}},required:["sessionID","mode"],additionalProperties:!1},output:B},setCodeMode:{input:{type:"object",properties:{sessionID:{type:"string"},codeModeEnabled:{type:"boolean"}},required:["sessionID","codeModeEnabled"],additionalProperties:!1},output:B},setAccount:{input:{type:"object",properties:{sessionID:{type:"string"},account:{type:"string"}},required:["account"],additionalProperties:!1},output:B},setAgent:{input:{type:"object",properties:{sessionID:{type:"string"},agent:{type:"string"}},required:["agent"],additionalProperties:!1},output:B},listAgents:{input:{type:"object",properties:{sessionID:{type:"string"}},additionalProperties:!1},output:{type:"object",properties:{agents:{type:"array",items:{type:"string"}},defaultAgent:{anyOf:[{type:"string"},{type:"null"}]}},required:["agents","defaultAgent"],additionalProperties:!1}},resetSession:{input:je,output:B},warmSession:{input:{type:"object",properties:{sessionID:{type:"string"}},additionalProperties:!1},output:B},reloadModels:{input:{type:"object",properties:{},additionalProperties:!1},output:{type:"object",properties:{modelCount:{type:"number"}},required:["modelCount"],additionalProperties:!1}},getUsage:{input:{type:"object",properties:{force:{type:"boolean"}},additionalProperties:!1},output:et}},events:{updated:{schema:{type:"object",properties:{sessionID:{type:"string"},agent:{anyOf:[{type:"string"},{type:"null"}]},mode:{type:"string",enum:["auto","accept-edits","default","plan"]},connected:{type:"boolean"},busy:{type:"boolean"}},required:["sessionID"],additionalProperties:!1}}}};var at=t.template("<div class=agy-sec><div class=agy-sec-head><span class=agy-sec-title>Account (agym)</span><span class=agy-sec-badge></span></div><div role=group class=agy-bridge-seg>"),nt=t.template("<div class=agy-sec><div class=agy-sec-head><span class=agy-sec-title>Agent</span><span class=agy-sec-badge></span></div><div role=group class=agy-bridge-seg><button type=button class=agy-bridge-btn><span>none"),rt=t.template("<div class=agy-pop><div class=agy-status><div class=agy-status-main><span class=agy-dot aria-hidden=true></span><span class=agy-status-text></span></div><div class=agy-meta-chips><span class=agy-chip></span></div></div><div class=agy-sec><div class=agy-sec-head><span class=agy-sec-title>Approval mode</span></div><div role=group class=agy-mode-grid></div><p class=agy-hint></p></div><div class=agy-sec><div class=agy-sec-head><span class=agy-sec-title>ACP mode</span><span class=agy-sec-badge></span></div><div role=group class=agy-bridge-seg><button type=button class=agy-bridge-btn><span>Pure ACP</span></button><button type=button class=agy-bridge-btn><span>+ Code Mode</span></button></div><p class=agy-hint></p></div><div class=agy-actions>"),it=t.template("<div role=alert class=agy-alert><span class=agy-alert-icon aria-hidden=true></span><span class=agy-alert-body>"),st=t.template("<span class=agy-check-icon aria-hidden=true>"),ot=t.template("<button type=button class=agy-seg-btn><span>"),ze=t.template("<button type=button class=agy-bridge-btn><span>");const lt="antigravity-acp",qe=1e4,ee={auto:"Auto","accept-edits":"Accept edits",default:"Ask",plan:"Plan"},be=[{id:"auto",label:"Auto",detail:"Skips all permission prompts (--dangerously-skip-permissions)."},{id:"accept-edits",label:"Accept edits",detail:"Approves file edits; prompts before shell commands."},{id:"default",label:"Ask",detail:"Prompts before file edits and shell commands."},{id:"plan",label:"Plan",detail:"Creates a plan before executing changes."}];function J(r){if(r instanceof Error)return r.message;if(typeof r=="string")return r;try{const h=JSON.stringify(r);return h===void 0?String(r):h}catch{return String(r)}}const dt=`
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
`,ct=H.Plugin.define({setup(r){r.add(H.Style,dt);const h=()=>r.client.rpc(tt),re=new Map,te=new Set,K=new Set,V=new Map,T=new Set,Q=new Map,W=new Map,ae=new Map,ne=new Map,X=new Map,j=e=>{const n=(ae.get(e)??0)+1;return ae.set(e,n),n},L=e=>{let n=re.get(e);return n||(n=i.createSignal(void 0),re.set(e,n)),n},A=e=>({...e?{location:{directory:e}}:{},signal:r.signal}),z=(e,n,l)=>{if(l!==void 0){const y=ne.get(e)??0;if(l<y)return;ne.set(e,l)}else ne.set(e,ae.get(e)??0);const[g,p]=L(e),o=i.untrack(g);te.add(e),V.delete(e),p(n),o?.starting&&!n.starting&&!n.connected&&T.delete(e),n.starting||W.delete(e),n.starting&&!r.signal.aborted&&i.untrack(()=>ie(e,void 0))},Y=(e,n,l=!1)=>{if(!e||r.signal.aborted)return Promise.resolve();if(!l){if(te.has(e)||K.has(e))return Promise.resolve();const o=V.get(e);if(o!==void 0&&Date.now()-o<qe)return Promise.resolve()}const g=j(e);K.add(e);const p=h().getState({sessionID:e},A(n)).then(o=>{r.signal.aborted||z(e,o,g)}).catch(()=>{V.set(e,Date.now())}).finally(()=>{K.delete(e)});return X.set(e,p),p.finally(()=>{X.get(e)===p&&X.delete(e)}),p},Oe=(e,n)=>{if(!e||te.has(e)||K.has(e))return;const l=V.get(e);l!==void 0&&Date.now()-l<qe||queueMicrotask(()=>{i.untrack(()=>Y(e,n,!1))})},Te=(e,n)=>{if(!e||r.signal.aborted)return;if(T.has(e)){const g=i.untrack(()=>L(e)[0]());if(g?.connected||g?.starting)return;T.delete(e)}T.add(e);const l=j(e);h().warmSession({sessionID:e},A(n)).then(g=>{r.signal.aborted||(!g.starting&&!g.connected&&T.delete(e),z(e,g,l))}).catch(()=>{T.delete(e)})},ie=(e,n)=>{if(!e||r.signal.aborted||Q.has(e))return;const l=W.get(e)??0;W.set(e,l+1);const g=Math.min(1500*Math.pow(2,l),12e3);Q.set(e,setTimeout(()=>{if(Q.delete(e),r.signal.aborted)return;if(!i.untrack(()=>L(e)[0]())?.starting){W.delete(e);return}const o=()=>Y(e,n,!0),y=X.get(e);(y?y.then(o,o):o()).finally(()=>{if(r.signal.aborted)return;i.untrack(()=>L(e)[0]())?.starting&&i.untrack(()=>ie(e,n))})},g))};function Re(e){const n=i.createUniqueId(),[l,g]=i.createSignal(null),[p,o]=i.createSignal(!1),[y,Z]=i.createSignal(null),[C,_]=i.createSignal(null),[q,fe]=i.createSignal(!1),[Fe,P]=i.createSignal(null),[Ue,ye]=i.createSignal(Date.now()),R=()=>e.session.id,N=()=>e.session.directory,b=()=>L(R())[0]();i.createEffect(()=>{const a=R(),s=N();i.untrack(()=>Y(a,s,!0))}),i.createEffect(()=>{const a=b()?.cooldownUntil;if(!a||a<=Date.now())return;ye(Date.now());const s=setInterval(()=>{const u=Date.now();ye(u),u>=a&&clearInterval(s)},1e3);i.onCleanup(()=>clearInterval(s))});const oe=()=>b()?.mode??"auto",I=()=>b()?.codeModeEnabled??!0,Be=()=>be.find(a=>a.id===oe())??be[0],le=()=>{const a=b()?.cooldownUntil;if(!a)return 0;const s=a-Ue();return s>0?Math.ceil(s/1e3):0},Le=()=>{const a=b();return a?.busy||a?.starting?"busy":le()>0?"cooldown":a?.lastError?"error":a?.connected?"connected":"idle"},Ne=()=>{const a=b();if(a?.busy)return"Running";if(a?.starting)return"Starting...";const s=le();return s>0?`Cooldown · ${s}s`:a?.lastError?"Error":a?.connected?"Connected":"Standby"},Ie=()=>{const a=Fe();if(a)return{tone:"danger",text:a};const s=le(),u=b();if(s>0)return{tone:"warning",text:`Circuit breaker paused requests for ${s}s after upstream API error${u?.lastError?`: ${u.lastError}`:"."}`};if(u?.lastError)return{tone:"danger",text:u.lastError}},ve=()=>{const a=b();return a?a.codeModeEnabled?a.relayedToolCount>0?`Code Mode (${a.relayedToolCount})`:"Code Mode":"Pure ACP":"Code Mode"},Ge=async a=>{if(l()!==null||oe()===a)return;const s=R(),u=N();P(null),g(a);const M=j(s);try{const f=await h().setMode({sessionID:s,mode:a},A(u));z(s,f,M)}catch(f){P(J(f))}finally{g(null)}},me=async a=>{if(p()||I()===a)return;const s=R(),u=N();P(null),o(!0);const M=j(s);try{const f=await h().setCodeMode({sessionID:s,codeModeEnabled:a},A(u));z(s,f,M),r.toast.show({title:"ACP mode updated",description:a?"Code Mode MCP attached (single 'oc' server, switching reconnects with a plain-text handoff of conversation context)":"Pure ACP — 100% native agy acp, zero bridged MCPs (switching reconnects with a plain-text handoff of conversation context)",variant:"success"})}catch(f){P(J(f))}finally{o(!1)}},He=async a=>{if(y()||b()?.account===a)return;const s=R(),u=N();P(null),Z(a);const M=j(s);try{const f=await h().setAccount({sessionID:s,account:a},A(u));z(s,f,M),r.toast.show({title:"Antigravity account switched",description:`Now using ${f.account}`,variant:"success"})}catch(f){P(J(f))}finally{Z(null)}},he=async a=>{if(C()||(b()?.agent??"none")===a)return;const s=R(),u=N();P(null),_(a);const M=j(s);try{const f=await h().setAgent({sessionID:s,agent:a},A(u));z(s,f,M),r.toast.show({title:"Antigravity agent switched",description:f.agent?`Now using ${f.agent}`:"Using agy's default (no --agent flag)",variant:"success"})}catch(f){P(J(f))}finally{_(null)}},Je=async()=>{if(q())return;const a=R(),s=N();P(null),fe(!0);try{const u=await h().reloadModels({},A(s));Y(a,s,!0),r.toast.show({title:"Antigravity models refreshed",description:`${u.modelCount} models available`,variant:"success"})}catch(u){P(J(u))}finally{fe(!1)}},we=`${n}-mode`,xe=`${n}-mode-hint`,Ce=`${n}-bridge`,de=`${n}-bridge-hint`;return(()=>{var a=rt(),s=a.firstChild,u=s.firstChild,M=u.firstChild,f=M.nextSibling,Ke=u.nextSibling,Ve=Ke.firstChild,ce=s.nextSibling,Ae=ce.firstChild,Qe=Ae.firstChild,ge=Ae.nextSibling,Se=ge.nextSibling,$e=ce.nextSibling,ke=$e.firstChild,Pe=ke.firstChild,We=Pe.nextSibling,ue=ke.nextSibling,F=ue.firstChild,Xe=F.firstChild,G=F.nextSibling,Ye=G.firstChild,Me=ue.nextSibling,pe=$e.nextSibling;return t.insert(f,Ne),t.insert(Ve,ve),t.insert(a,t.createComponent(i.Show,{get when(){return Ie()},children:d=>(()=>{var v=it(),$=v.firstChild,m=$.nextSibling;return t.insert($,t.createComponent(r.ui.Icon,{get name(){return d().tone==="warning"?"warning":"circle-exclamation"},size:"small"})),t.insert(m,()=>d().text),t.effect(w=>{var c=d().tone,E=d().text;return c!==w.e&&t.setAttribute(v,"data-tone",w.e=c),E!==w.t&&t.setAttribute(v,"title",w.t=E),w},{e:void 0,t:void 0}),v})()}),ce),t.setAttribute(Qe,"id",we),t.setAttribute(ge,"aria-labelledby",we),t.insert(ge,t.createComponent(i.For,{each:be,children:d=>{const v=()=>oe()===d.id,$=()=>l()===d.id;return(()=>{var m=ot(),w=m.firstChild;return m.$$click=()=>{Ge(d.id)},t.setAttribute(m,"aria-describedby",xe),t.insert(w,()=>d.label),t.insert(m,t.createComponent(i.Show,{get when(){return!$()},get fallback(){return t.createComponent(r.ui.Loader,{size:"small"})},get children(){return t.createComponent(i.Show,{get when(){return v()},get children(){var c=st();return t.insert(c,t.createComponent(r.ui.Icon,{name:"check-small",size:"small"})),c}})}}),null),t.effect(c=>{var E=v(),x=l()!==null;return E!==c.e&&t.setAttribute(m,"aria-pressed",c.e=E),x!==c.t&&(m.disabled=c.t=x),c},{e:void 0,t:void 0}),m})()}})),t.setAttribute(Se,"id",xe),t.insert(Se,()=>Be().detail),t.setAttribute(Pe,"id",Ce),t.insert(We,ve),t.setAttribute(ue,"aria-labelledby",Ce),F.$$click=()=>{me(!1)},t.setAttribute(F,"aria-describedby",de),t.insert(F,t.createComponent(i.Show,{get when(){return t.memo(()=>!!p())()&&I()},get children(){return t.createComponent(r.ui.Loader,{size:"small"})}}),Xe),G.$$click=()=>{me(!0)},t.setAttribute(G,"aria-describedby",de),t.insert(G,t.createComponent(i.Show,{get when(){return t.memo(()=>!!p())()&&!I()},get children(){return t.createComponent(r.ui.Loader,{size:"small"})}}),Ye),t.setAttribute(Me,"id",de),t.insert(Me,()=>I()?"Code Mode default: attaches only the single 'oc' Code Mode MCP server (zero prompt injection; switching reconnects with a plain-text handoff of conversation context).":"Pure ACP opt-out: mcpServers [], zero bridged MCPs, 100% native agy acp (switching reconnects with a plain-text handoff of conversation context)."),t.insert(a,t.createComponent(i.Show,{get when(){return(b()?.availableAccounts?.length??0)>1},get children(){var d=at(),v=d.firstChild,$=v.firstChild,m=$.nextSibling,w=v.nextSibling;return t.insert(m,()=>b()?.account??"ithea"),t.insert(w,t.createComponent(i.For,{get each(){return b()?.availableAccounts??[]},children:c=>{const E=()=>b()?.account===c,x=()=>y()===c;return(()=>{var k=ze(),U=k.firstChild;return k.$$click=()=>{He(c)},t.insert(k,t.createComponent(i.Show,{get when(){return x()},get children(){return t.createComponent(r.ui.Loader,{size:"small"})}}),U),t.insert(U,c),t.effect(S=>{var D=E(),O=!!y();return D!==S.e&&t.setAttribute(k,"aria-pressed",S.e=D),O!==S.t&&(k.disabled=S.t=O),S},{e:void 0,t:void 0}),k})()}})),d}}),pe),t.insert(a,t.createComponent(i.Show,{get when(){return(b()?.availableAgents?.length??0)>0},get children(){var d=nt(),v=d.firstChild,$=v.firstChild,m=$.nextSibling,w=v.nextSibling,c=w.firstChild,E=c.firstChild;return t.insert(m,()=>b()?.agent??"none"),c.$$click=()=>{he("none")},t.insert(c,t.createComponent(i.Show,{get when(){return C()==="none"},get children(){return t.createComponent(r.ui.Loader,{size:"small"})}}),E),t.insert(w,t.createComponent(i.For,{get each(){return b()?.availableAgents??[]},children:x=>{const k=()=>b()?.agent===x,U=()=>C()===x;return(()=>{var S=ze(),D=S.firstChild;return S.$$click=()=>{he(x)},t.insert(S,t.createComponent(i.Show,{get when(){return U()},get children(){return t.createComponent(r.ui.Loader,{size:"small"})}}),D),t.insert(D,x),t.effect(O=>{var _e=k(),Ee=!!C();return _e!==O.e&&t.setAttribute(S,"aria-pressed",O.e=_e),Ee!==O.t&&(S.disabled=O.t=Ee),O},{e:void 0,t:void 0}),S})()}}),null),t.effect(x=>{var k=!b()?.agent,U=!!C();return k!==x.e&&t.setAttribute(c,"aria-pressed",x.e=k),U!==x.t&&(c.disabled=x.t=U),x},{e:void 0,t:void 0}),d}}),pe),t.insert(pe,t.createComponent(r.ui.Button,{size:"small",variant:"neutral",icon:"refresh",get busy(){return q()},class:"agy-action-btn",onClick:()=>{Je()},get children(){return`Models (${b()?.modelCount??9})`}})),t.effect(d=>{var v=Le(),$=!I(),m=p(),w=I(),c=p();return v!==d.e&&t.setAttribute(M,"data-state",d.e=v),$!==d.t&&t.setAttribute(F,"aria-pressed",d.t=$),m!==d.a&&(F.disabled=d.a=m),w!==d.o&&t.setAttribute(G,"aria-pressed",d.o=w),c!==d.i&&(G.disabled=d.i=c),d},{e:void 0,t:void 0,a:void 0,o:void 0,i:void 0}),a})()}r.add(H.ComposerPill,{id:"controls",order:-10,show(e){if(e.screen.composer.model()?.providerID!==lt)return;const l=e.session.id,g=e.session.directory,[p]=i.untrack(()=>L(l));Oe(l,g),i.untrack(()=>Te(l,g));const o=p(),y=o?.mode??"auto",Z=!!(o?.cooldownUntil&&o.cooldownUntil>Date.now());o?.starting&&i.untrack(()=>ie(l,g));const C=o?`ACP · ${o.agent??"none"}`:"ACP";let _=`${C} · ${ee[y]}`,q;return o?.busy?(_=`${C} · ${ee[y]} · Running`,q="success"):o?.starting?_=`${C} · ${ee[y]} · Starting...`:Z?(_=`${C} · Cooldown`,q="warning"):o?.lastError?(_=`${C} · ${ee[y]} · Error`,q="danger"):o?.connected&&(_=`${C} · ${ee[y]} · Connected`,q="success"),{icon:"brain",label:_,title:"Antigravity ACP",tone:q}},menu:e=>Re(e)});const se=()=>{const e=r.sessions.current();if(!e)return;const n=e.directory??e.location?.directory;return{sessionID:e.id,directory:n}};return r.add(H.Command,()=>({id:"reset",title:"Antigravity ACP: Reset Session",section:"session",slash:{name:"agy-reset"},run:async()=>{const e=se();if(!e)return;const n=j(e.sessionID),l=await h().resetSession({sessionID:e.sessionID},A(e.directory));z(e.sessionID,l,n),r.toast.show({title:"Antigravity ACP session reset",variant:"success"})}})),r.add(H.Command,()=>({id:"reload",title:"Antigravity ACP: Reload Models",section:"model",slash:{name:"agy-reload"},run:async()=>{const e=se(),n=await h().reloadModels({},A(e?.directory));e&&Y(e.sessionID,e.directory,!0),r.toast.show({title:"Antigravity models refreshed",description:`${n.modelCount} models available`,variant:"success"})}})),r.add(H.Command,()=>({id:"agent",title:"Antigravity ACP: Switch Agent",section:"model",slash:{name:"agy-agent",arguments:!0},run:async e=>{const n=se(),l=(e??"").trim();try{if(!l){const p=await h().getState({sessionID:n?.sessionID??""},A(n?.directory)),o=p.agent??"none (no --agent flag)",y=[...p.availableAgents??[],"none"].join(", ");r.toast.show({title:n?`Antigravity agent: ${o}`:`Antigravity ACP default agent: ${o}`,description:n?`Available: ${y}. Use /agy-agent <name|none>.`:`Default for new conversations: ${o}. Available: ${y}.`});return}if(n){const p=j(n.sessionID),o=await h().setAgent({sessionID:n.sessionID,agent:l},A(n.directory));z(n.sessionID,o,p),r.toast.show({title:"Antigravity agent switched",description:o.agent?`Now using ${o.agent}`:"Using agy's default (no --agent flag)",variant:"success"});return}const g=await h().setAgent({agent:l},A());r.toast.show({title:"Antigravity default agent set",description:g.agent?`New conversations now use ${g.agent}`:"New conversations now use agy's default (no --agent flag)",variant:"success"})}catch(g){r.toast.show({title:"Antigravity agent switch failed",description:J(g),variant:"error"})}}})),()=>{re.clear(),te.clear(),K.clear(),V.clear(),T.clear(),ae.clear(),ne.clear(),X.clear();for(const e of Q.values())clearTimeout(e);Q.clear(),W.clear()}}});t.delegateEvents(["click"]);exports.default=ct;
