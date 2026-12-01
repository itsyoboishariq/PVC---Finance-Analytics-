/* Strategy Studio: live levers, an inspectable decision flow and traceable evidence. */
const $=id=>document.getElementById(id);
const E=window.Evidence,esc=E.esc;
const NAMES={sales_marketing_ratio:'Sales & marketing',rd_ratio:'R&D'};
const ABBR={sales_marketing_ratio:'SM',rd_ratio:'RD'};
const LEVERS=[{metric:'sales_marketing_ratio',on:'salesOn',target:'salesTarget',range:'salesRange',current:'sales'},
              {metric:'rd_ratio',on:'rdOn',target:'rdTarget',range:'rdRange',current:'rd'}];
const CONTROL_LABELS={log_revenue:'company size',revenue_growth:'current revenue growth',operating_margin:'current operating margin',gross_margin:'gross margin'};
const GROUP_LABEL={increased:'Increased',held:'Held steady',reduced:'Reduced'};
const SAVE_KEY='saas-strategy-flow-v1';
let revision=0,busy=false,last=null,lastRevision=-1,inspected=null,flowKey=null,frame=0,inspTimer=0,inspToken=0;
const pinned=new Set();let onPinsChanged=()=>{};
const peerCache=new Map();let eventsPromise=null;

const fin=v=>typeof v==='number'&&Number.isFinite(v);
const num=id=>{const v=$(id).value;return v===''?NaN:Number(v)};
const pct=v=>fin(v)?((Math.round(v*1000)/10)||0).toFixed(1)+'%':'—';
const money=(v,signed)=>fin(v)?E.money(v,signed):'—';
const r40=v=>fin(v)?((Math.round(v*10)/10)||0).toFixed(1):'—';
const signedPP=v=>fin(v)?(v>0?'+':v<0?'−':'')+Math.abs(v).toFixed(1)+' pp':'—';
const delta=(v,unit='pp')=>{if(!fin(v))return '';const cls=Math.abs(v)<.05?'flat':v>0?'up':'down';return `<span class="delta ${cls}">${v>0?'▲':v<0?'▼':'•'} ${Math.abs(v).toFixed(1)}${unit==='pp'?' pp':''}</span>`};
const targetLabel=o=>o==='growth'?'next-year revenue growth':'next-year operating margin';

/* ---------- Inputs ---------- */
function request(ai=false){
  const decisions=[],proposed={};
  for(const l of LEVERS)if($(l.on).checked){decisions.push(l.metric);proposed[l.metric]=num(l.target)/100}
  return {profile:{revenue:num('revenue')*1e6,revenue_growth:num('growth')/100,operating_margin:num('margin')/100,gross_margin:num('gross')/100,sales_marketing_ratio:num('sales')/100,rd_ratio:num('rd')/100},
          decisions,proposed_ratios:proposed,objective:$('objective').value,event_id:$('context').value,question:$('question').value,use_ai:ai};
}
// Same arithmetic as workspace.projection on the server: revenue and growth held fixed.
function model(){
  const revenue=num('revenue')*1e6,growth=num('growth')/100,margin=num('margin')/100;
  const levers=LEVERS.map(l=>{const current=num(l.current)/100,proposed=num(l.target)/100,d=proposed-current;
    return {...l,on:$(l.on).checked,current,proposed,delta:d,budget:d*revenue,currentDollars:current*revenue,proposedDollars:proposed*revenue}});
  const active=levers.filter(l=>l.on);
  const shift=active.reduce((s,l)=>s+(fin(l.delta)?l.delta:0),0);
  const now=(growth+margin)*100;
  return {revenue,growth,margin,levers,active,shift,budgetTotal:shift*revenue,marginProj:margin-shift,r40:now,r40Proj:now-shift*100};
}

/* ---------- Live impact and lever readouts ---------- */
function buildImpact(){
  $('impact').innerHTML=[['budget','Budget shift per year'],['margin','Operating margin'],['r40','Rule of 40'],['need','Growth needed to hold Rule of 40']]
    .map(([k,l])=>`<div class="stat" id="ev-live-${k}"><span>${l}</span><strong data-v="${k}">—</strong><em data-s="${k}"></em></div>`).join('');
}
function renderImpact(m){
  const set=(k,v,s)=>{$('impact').querySelector(`[data-v="${k}"]`).textContent=v;$('impact').querySelector(`[data-s="${k}"]`).innerHTML=s};
  set('budget',m.active.length?money(m.budgetTotal,true):'$0',m.active.length?m.active.map(l=>`${NAMES[l.metric]} ${money(l.budget,true)}`).join(' · '):'No lever enabled');
  set('margin',pct(m.marginProj),`from ${pct(m.margin)} ${delta(-m.shift*100)}`);
  set('r40',r40(m.r40Proj),`from ${r40(m.r40)} ${delta(m.r40Proj-m.r40,'pts')}`);
  set('need',m.shift>0?'+'+(m.shift*100).toFixed(1)+' pp':'None',m.shift>0?'extra growth to offset the added spend':m.shift<0?`spending falls ${Math.abs(m.shift*100).toFixed(1)} pp of revenue`:'no net change in spending');
}
function renderLevers(m){
  for(const l of m.levers){
    const box=document.querySelector(`.lever[data-metric="${l.metric}"]`);box.classList.toggle('off',!l.on);
    box.querySelector('.lever-out').innerHTML=l.on?`${pct(l.current)} → ${pct(l.proposed)} · <b>${money(l.budget,true)}</b> a year (${signedPP(l.delta*100)})`:'Not included in this plan';
  }
}

/* ---------- Flow diagram (built once per structure, then updated in place) ---------- */
function node(kind,id,extra=''){return `<button type="button" class="node ${kind}" data-node="${id}" aria-pressed="false"><span class="k" data-f="k"></span><span class="t" data-f="t"></span><span class="s" data-f="s"></span>${extra}<span class="hint" data-f="h"></span></button>`}
function buildFlow(m){
  const key=m.active.map(l=>l.metric).join(',');if(key===flowKey)return;flowKey=key;
  const link='<div class="link" aria-hidden="true"></div>';
  $('flow').innerHTML=`<div class="tier">${node('','profile')}</div>${link}<div class="tier">${m.active.length?m.active.map(l=>node('decision','decision:'+l.metric,'<span class="s" data-f="s2"></span>')).join(''):'<div class="node empty">Enable a spending lever on the left.</div>'}</div>${link}<div class="tier">${node('context','context')}</div>${link}<div class="tier">${node('goal','objective')}</div>`;
  if(inspected&&!$('flow').querySelector(`[data-node="${inspected}"]`))closeInspector();
  else if(inspected)$('flow').querySelector(`[data-node="${inspected}"]`).setAttribute('aria-pressed','true');
}
function fill(id,f){const el=$('flow').querySelector(`[data-node="${id}"]`);if(!el)return;for(const [k,v] of Object.entries(f)){const t=el.querySelector(`[data-f="${k}"]`);if(t&&t.textContent!==v)t.textContent=v}}
function updateFlow(m){
  fill('profile',{k:'Starting profile',t:`${money(m.revenue)} revenue · ${pct(m.growth)} growth`,s:`${pct(m.margin)} operating margin · Rule of 40 ${r40(m.r40)}`,h:'Inspect nearest peers →'});
  for(const l of m.active)fill('decision:'+l.metric,{k:'Spending decision',t:NAMES[l.metric],s:`${pct(l.current)} → ${pct(l.proposed)} of revenue`,s2:`${money(l.budget,true)} a year at current revenue`,h:'Inspect peer data and trade-offs →'});
  fill('context',{k:'Research context',t:$('context').selectedOptions[0].text,s:'Match starting profiles → compare actions → next-year outcomes',h:'Inspect the period →'});
  fill('objective',{k:'Your objective',t:$('objective').selectedOptions[0].text,s:`Projected Rule of 40: ${r40(m.r40Proj)} (from ${r40(m.r40)})`,h:'Inspect how it is measured →'});
  $('flowTitle').textContent=$('name').value||'My strategy';
}
function syncRanges(){for(const l of LEVERS){if(document.activeElement===$(l.range))continue;const v=Number($(l.target).value);if(fin(v)){$(l.range).max=String(Math.max(100,Math.ceil(v)));if($(l.range).value!==String(v))$(l.range).value=String(v)}}}
function update(){frame=0;syncRanges();const m=model();renderLevers(m);renderImpact(m);buildFlow(m);updateFlow(m);if(inspected)renderInspector(m)}
const schedule=()=>{if(!frame)frame=requestAnimationFrame(update)};

/* ---------- Peer and event data for the inspector ---------- */
function peerKey(profile){return JSON.stringify(profile)}
function peersFor(profile){
  const key=peerKey(profile);let entry=peerCache.get(key);
  if(!entry){
    entry={data:null,error:null,promise:null};peerCache.set(key,entry);
    if(peerCache.size>20)peerCache.delete(peerCache.keys().next().value);
    entry.promise=fetch('/api/similar-companies',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({profile,limit:8,pool:'research',stage_only:true,one_per_company:true})})
      .then(async r=>{const j=await r.json();if(!r.ok)throw Error(Array.isArray(j.detail)?j.detail.map(x=>x.msg).join('; '):j.detail||'Peer search failed');entry.data=j;return j})
      .catch(e=>{entry.error=e instanceof TypeError?'The local app is not reachable. Start it again, then retry.':e.message;throw e});
  }
  return entry;
}
function events(){return eventsPromise||(eventsPromise=fetch('/api/events').then(r=>r.json()).catch(e=>{eventsPromise=null;throw e}))}
const fresh=()=>last&&lastRevision===revision;

/* ---------- Inspector drawer ---------- */
function openInspector(id){
  inspected=id;
  $('flow').querySelectorAll('.node[aria-pressed]').forEach(n=>n.setAttribute('aria-pressed',String(n.dataset.node===id)));
  const panel=document.getElementById('agentPanel');if(panel&&!panel.hidden){panel.hidden=true;const l=document.getElementById('agentLaunch');if(l)l.hidden=false}
  $('inspector').classList.add('open');renderInspector(model());
}
function closeInspector(){
  const was=inspected;inspected=null;$('inspector').classList.remove('open');
  $('flow').querySelectorAll('.node[aria-pressed]').forEach(n=>n.setAttribute('aria-pressed','false'));
  const n=was&&$('flow').querySelector(`[data-node="${was}"]`);if(n)n.focus({preventScroll:true});
}
function section(title,body){return `<section><h3>${title}</h3>${body}</section>`}
function kv(rows){return `<dl class="kv">${rows.map(([k,v])=>`<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>`}
function peerSection(m,render){
  const profile=request().profile,key=peerKey(profile),entry=peerCache.get(key);
  if(entry&&entry.data)return render(entry.data);
  if(entry&&entry.error)return `<div class="warning">${esc(entry.error)} <button type="button" data-retry-peers>Retry</button></div>`;
  if(Object.values(profile).some(v=>!fin(v)))return '<p class="small">Fill in every starting value to load peers.</p>';
  // Wait until typing pauses before searching, then refresh whatever is open.
  clearTimeout(inspTimer);
  inspTimer=setTimeout(()=>{const e=peersFor(profile);const done=()=>{if(inspected)renderInspector(model())};e.promise.then(done,done)},entry?0:250);
  return '<p class="small">Loading peer data…</p>';
}
function renderInspector(m){
  const id=inspected;if(!id)return;const token=++inspToken;
  const body=$('inspBody'),scroll=body.scrollTop;
  let kind='',title='',html='';
  if(id==='profile'){
    kind='Starting profile';title=`${money(m.revenue)} revenue`;
    html+=section('Your inputs',kv([['Revenue growth',pct(m.growth)],['Operating margin',pct(m.margin)],['Gross margin',pct(num('gross')/100)],['Sales & marketing',pct(num('sales')/100)],['R&D',pct(num('rd')/100)],['Rule of 40 (growth + operating margin)',r40(m.r40)]]));
    html+=section('Nearest financial peers',peerSection(m,d=>!d.items.length?'<p class="small">No eligible peers match these inputs.</p>':
      `<p class="small">${d.total_matches} companies qualify; the closest ${Math.min(6,d.items.length)} are shown, one period each. Expand a peer to see why it matched.</p>`+
      d.items.slice(0,6).map((p,i)=>`<details class="insp-peer"${i===0?' open':''}><summary><b>${esc(p.company_name)}</b> <span class="small">FY ending ${esc(p.period_end)}</span> <span class="badge accent">distance ${p.match.distance.toFixed(2)}</span></summary>${E.matchExplain(p.match)}<p class="small"><a href="/api/periods/${encodeURIComponent(p.row_id)}/sources" target="_blank" rel="noopener">Filing facts for this period ↗</a></p></details>`).join('')+
      (d.warnings||[]).map(w=>`<p class="small">${esc(w)}</p>`).join('')));
  }else if(id.startsWith('decision:')){
    const metric=id.split(':')[1],l=m.levers.find(x=>x.metric===metric),other=m.active.filter(x=>x.metric!==metric);
    kind='Spending decision';title=NAMES[metric];
    html+=section('The lever',kv([['Current share of revenue',pct(l.current)],['Proposed share',pct(l.proposed)],['Change',signedPP(l.delta*100)],['Current budget',money(l.currentDollars)],['Proposed budget',money(l.proposedDollars)],['Budget shift per year',`<b>${money(l.budget,true)}</b>`]])+'<p class="small" style="margin-top:8px">Dollar amounts hold annual revenue at your input.</p>');
    html+=section('Trade-off at fixed revenue',
      `<p>${l.delta>0?`Spending ${(l.delta*100).toFixed(1)} pp more of revenue on ${NAMES[metric].toLowerCase()} lowers operating margin by the same amount unless revenue grows.`:l.delta<0?`Spending ${Math.abs(l.delta*100).toFixed(1)} pp less of revenue on ${NAMES[metric].toLowerCase()} raises operating margin by the same amount if revenue holds.`:'This lever is unchanged, so it does not move the margin.'}</p>`+
      kv([['Operating margin',`${pct(m.margin)} → ${pct(m.marginProj)}`],['Rule of 40',`${r40(m.r40)} → ${r40(m.r40Proj)}`],['Growth needed to hold Rule of 40',m.shift>0?'+'+(m.shift*100).toFixed(1)+' pp':'None']])+
      (other.length?`<p class="small" style="margin-top:8px">Totals include the other enabled lever: ${other.map(o=>`${NAMES[o.metric]} ${signedPP(o.delta*100)}`).join(', ')}.</p>`:''));
    html+=section('Peer data for this lever',peerSection(m,d=>{
      const vals=d.items.map(p=>p[metric]).filter(fin).sort((a,b)=>a-b),med=vals.length?vals[Math.floor((vals.length-1)/2)]/2+vals[Math.ceil((vals.length-1)/2)]/2:null;
      return `<p class="small">${NAMES[metric]} share of revenue among your ${d.items.length} nearest peers (dots), with your current and proposed levels. Peer median ${pct(med)}.</p>`+
        E.strip(d.items.map(p=>({v:p[metric],label:p.company_name+' '+p.period_end.slice(0,4)})),[{v:l.current,label:'Now',kind:'current'},{v:l.proposed,label:'Proposed',kind:'proposed'}],v=>pct(v))+
        `<div style="overflow-x:auto"><table class="gap-table"><thead><tr><th>Peer</th><th>${NAMES[metric]}</th><th>Growth</th><th>Op. margin</th><th>Rule of 40</th></tr></thead><tbody>${d.items.map(p=>`<tr><td>${esc(p.company_name)} <span class="small">${esc(p.period_end.slice(0,4))}</span></td><td>${pct(p[metric])}</td><td>${pct(p.revenue_growth)}</td><td>${pct(p.operating_margin)}</td><td>${fin(p.rule_of_40_operating)?(p.rule_of_40_operating*100).toFixed(1):'—'}</td></tr>`).join('')}</tbody></table></div>`;
    }));
    const dec=fresh()&&last.decisions.find(d=>d.metric===metric);
    html+=section('Historical evidence',dec?decisionEvidence(dec,last,false):`<p class="small">Run the evidence to load the adjusted regression and what similar companies did after changing this lever.</p><button type="button" class="primary" data-run>Run evidence</button>`);
  }else if(id==='context'){
    kind='Research context';title=$('context').selectedOptions[0].text;
    const ev=$('context').value;
    html+=section('What this filters',`<p>Only spending years whose fiscal period overlaps this window are compared. Overlap is calendar context; it does not show that a company was affected by the event.</p>`);
    html+=section('Window and source','<div id="inspEvent"><p class="small">Loading…</p></div>');
    events().then(d=>{if(token!==inspToken)return;const box=document.getElementById('inspEvent');if(!box)return;const e=d.items.find(x=>x.event_id===ev);
      box.innerHTML=e?kv([['Starts',esc(e.start)],['Ends',esc(e.end)]])+`<p class="small" style="margin-top:8px">${esc(e.window_note||'')}</p>${e.source_url?`<p class="small"><a href="${esc(e.source_url)}" target="_blank" rel="noopener noreferrer">Event source ↗</a></p>`:''}`:'<p class="small">All available spending years from 2000 to the snapshot date, with no calendar filter.</p>'}).catch(()=>{});
    if(fresh())html+=section('In your last run',kv(last.decisions.map(d=>[NAMES[d.metric],`${d.strategies.event_overlap_rows} spending years overlap · ${d.strategies.similar_spending_rows} close profiles`])));
  }else if(id==='objective'){
    const o=$('objective').value;kind='Your objective';title=$('objective').selectedOptions[0].text;
    html+=section('How it is measured',`<p>The evidence measures <b>${targetLabel(o)}</b>: the regression outcome and the action-group medians both use it. The Rule of 40 shown in the flow is a mechanical check at fixed revenue, not a forecast.</p>`+kv([['Rule of 40 now',r40(m.r40)],['With your levers',r40(m.r40Proj)]]));
    if(fresh()&&last.flow.objective===o)html+=section('Medians by action in your last run',last.decisions.map(d=>`<p class="small"><b>${NAMES[d.metric]}</b>: ${d.strategies.groups.map(g=>`${GROUP_LABEL[g.group].toLowerCase()} ${g.status==='ok'?pct(g[o==='growth'?'median_growth':'median_margin']):'sparse'}`).join(' · ')}</p>`).join(''));
    else html+=section('Evidence',`<p class="small">Run the evidence to compare outcomes for this objective.</p><button type="button" class="primary" data-run>Run evidence</button>`);
  }
  $('inspKind').textContent=kind;$('inspTitle').textContent=title;
  const open=[...body.querySelectorAll('details')].map(d=>d.open);
  body.innerHTML=html;
  // Keep the reader's place and expanded peers while values update live.
  if(open.length)body.querySelectorAll('details').forEach((d,i)=>{if(i<open.length)d.open=open[i]});
  body.scrollTop=scroll;
}
$('inspClose').onclick=closeInspector;
$('inspBody').addEventListener('click',e=>{if(e.target.closest('[data-run]'))run(false);if(e.target.closest('[data-retry-peers]')){peerCache.delete(peerKey(request().profile));renderInspector(model())}});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&inspected)closeInspector()});
$('flow').addEventListener('click',e=>{const n=e.target.closest('.node[data-node]');if(!n)return;inspected===n.dataset.node?closeInspector():openInspector(n.dataset.node)});

/* ---------- Results ---------- */
function decisionEvidence(d,r,withIds){
  const o=r.flow.objective,key=o==='growth'?'median_growth':'median_margin',a=withIds?ABBR[d.metric]:null;
  const rel=d.relationship;
  let html=`<h3>Historical relationship in the broader sample</h3>`+E.regressionCompare(rel,{idPrefix:a,predictorLabel:NAMES[d.metric].toLowerCase()+' ratio',targetLabel:targetLabel(o),controlLabels:(rel.controls||[]).map(k=>CONTROL_LABELS[k]||k)});
  const groups=d.strategies.groups;
  html+=`<h3>What similar starting profiles did next</h3><p class="small">${esc(d.strategies.event.name)} · ${d.strategies.similar_spending_rows} close profiles (distance ≤ 1). Groups: ratio up more than 2 pp, within ±2 pp, or down more than 2 pp. One closest period per company in each group.</p>`+
    E.forest(groups.map(g=>({label:`${GROUP_LABEL[g.group]} (${g.companies})`,est:g.status==='ok'&&fin(g[key])?g[key]*100:null,ci:g.median_ci95?g.median_ci95[o==='growth'?'growth':'margin'].map(v=>v*100):null,id:a?`${a}-${{increased:'INC',held:'HELD',reduced:'RED'}[g.group]}`:null,note:`Sparse: ${g.companies} companies (5 needed for a median)`})),
      {neutral:true,fmt:v=>v.toFixed(1)+'%',tickFmt:t=>t.toFixed(0)+'%',axisTitle:`Median ${targetLabel(o)} with 95% range · groups are descriptive, not causal`});
  if(withIds)html+=`<details style="margin-top:12px"><summary>Matched company examples and filings</summary>${groups.map(g=>`<p class="small" style="margin:12px 0 4px"><b>${GROUP_LABEL[g.group]}</b> · ${g.rows.length} companies${g.median_ci95?'':' · no interval (10 companies needed)'}</p>${g.rows.length?`<div style="overflow-x:auto"><table class="ex-table"><thead><tr><th>Company</th><th>Start → spend → outcome</th><th>Ratio change</th><th>Outcome</th><th>Filing</th></tr></thead><tbody>${g.rows.slice(0,5).map(v=>`<tr><td>${esc(v.company_name)}</td><td>${esc(v.starting_period_end)} → ${esc(v.spending_period_end)} → ${esc(v.outcome_period_end)}</td><td>${signedPP(v.action_change_pp)}</td><td>${pct(o==='growth'?v.outcome_growth:v.outcome_margin)}</td><td><a href="/api/periods/${encodeURIComponent(v.row_id)}/sources" target="_blank" rel="noopener">Sources ↗</a></td></tr>`).join('')}</tbody></table></div>`:''}`).join('')}</details>`;
  return html;
}
function analystCard(a){
  const field=(n,f,label)=>n[f]?`<span class="lbl">${label}</span><p>${esc(n[f])} ${E.cite(n[f+'_evidence'])}${(n.unsupported||[]).includes(f)?' <span class="badge warn">No linked evidence</span>':''}</p>`:'';
  return `<section class="card result-card"><div class="eyebrow">Your AI analyst</div><h2>${esc(a.headline)} ${E.cite(a.headline_evidence)}${a.unsupported_headline?' <span class="badge warn">No linked evidence</span>':''}</h2>
    <p class="small">Each statement links to the computed evidence it relies on. Statements the analyst could not link are flagged; treat those with caution.</p>
    <div class="notes-grid">${(a.decision_notes||[]).map(n=>`<div class="analyst-note"><h3>${esc(NAMES[n.metric]||n.metric)}</h3>${field(n,'finding','Finding')}${field(n,'tradeoff','Trade-off')}${field(n,'next_test','Recommended next test')}</div>`).join('')}</div>
    ${(a.next_questions||[]).length?`<h3 style="margin-top:14px">Questions to explore next</h3><ul class="limitations">${a.next_questions.map(q=>`<li>${esc(q)}</li>`).join('')}</ul>`:''}</section>`;
}
function renderResults(r){
  E.setIndex(r.evidence_index);
  const o=r.flow.objective,p=r.projection;
  let html=r.analyst?analystCard(r.analyst):'';
  html+=`<section class="card result-card"><div class="eyebrow">Computed from the data</div><h2>What the evidence shows</h2><p class="small">Every statement links to its source. Click a tag to jump to the table or chart behind it.</p><ul class="findings">${r.highlights.map(h=>`<li>${esc(h.text)} <span class="cites">${E.cite(h.evidence)}</span></li>`).join('')}</ul></section>`;
  html+=`<section class="card result-card"><div class="eyebrow">Budget at fixed revenue</div><h2>Spending shift and Rule of 40</h2>
    <div class="decision-card"><div class="stats"><div class="stat ev-target" id="ev-R40"><span>Rule of 40</span><strong>${r40(p.current_rule_of_40)} → ${r40(p.projected_rule_of_40)}</strong><em>growth ${pct(p.revenue_growth)} held fixed</em></div><div class="stat"><span>Operating margin</span><strong>${pct(p.current_operating_margin)} → ${pct(p.projected_operating_margin)}</strong><em>${signedPP(-p.spend_shift_pp)}</em></div><div class="stat"><span>Total budget shift</span><strong>${money(p.budget_shift_total,true)}</strong><em>per year</em></div></div></div>
    <div style="overflow-x:auto"><table><thead><tr><th>Lever</th><th>Current</th><th>Proposed</th><th>Change</th><th>Budget shift per year</th></tr></thead><tbody>${r.decisions.map(d=>`<tr class="ev-target" id="ev-${ABBR[d.metric]}-BUDGET"><td>${NAMES[d.metric]}</td><td>${pct(d.current)}</td><td>${pct(d.proposed)}</td><td>${signedPP(d.change_pp)}</td><td><b>${money(d.budget_delta_at_current_revenue,true)}</b></td></tr>`).join('')}</tbody></table></div>
    <p class="small" style="margin-top:8px">${esc(p.note)}</p></section>`;
  const peers=r.peers.items;
  html+=`<section class="card result-card"><div class="eyebrow">Profile matching · fixed training-based scaling</div><h2>Companies with similar starting financials</h2><p class="small">${r.peers.total_matches} companies qualify; the closest ${peers.length} are shown, one period each. Expand a row to see why it matched. Lower distance means a closer profile; it is not a probability.</p>
    ${peers.length?`<div class="peer-head" aria-hidden="true"><span>#</span><span>Company</span><span class="hide-sm">Growth</span><span class="hide-sm">Op. margin</span><span class="hide-sm">S&amp;M</span><span class="hide-sm">R&amp;D</span><span>Distance</span><span></span></div>
    <div class="peer-list">${peers.map((x,i)=>`<details class="peer-row ev-target" id="ev-P${i+1}"><summary><span class="cite" aria-hidden="true">P${i+1}</span><span><b>${esc(x.company_name)}</b><span class="sub">FY ending ${esc(x.period_end)} · ${(x.match.feature_coverage*100).toFixed(0)}% coverage</span></span><span class="hide-sm">${pct(x.revenue_growth)}</span><span class="hide-sm">${pct(x.operating_margin)}</span><span class="hide-sm">${pct(x.sales_marketing_ratio)}</span><span class="hide-sm">${pct(x.rd_ratio)}</span><span>${x.match.distance.toFixed(2)}</span></summary><div class="body">${E.matchExplain(x.match)}<p class="small"><a href="/api/periods/${encodeURIComponent(x.row_id)}/sources" target="_blank" rel="noopener">Filing facts for this period ↗</a></p></div></details>`).join('')}</div>`:'<p class="small">No eligible peers match these inputs.</p>'}
    ${(r.peers.warnings||[]).map(w=>`<p class="small">${esc(w)}</p>`).join('')}</section>`;
  html+=r.decisions.map(d=>`<section class="card result-card decision-card"><div class="eyebrow">Decision branch</div><h2>${NAMES[d.metric]} · ${pct(d.current)} → ${pct(d.proposed)}</h2>${decisionEvidence(d,r,true)}</section>`).join('');
  html+=`<section class="card result-card"><div class="eyebrow">Evidence cards</div><h2>Every fact behind the findings</h2><p class="small">Pin the cards you want in the executive brief. Pins are saved with the workspace.</p>
    <div class="evidence-list ev-cards">${r.evidence_index.map(e=>`<div class="ev-item"><b>${esc(e.id)}</b><span><b style="color:var(--ink)">${esc(e.label)}</b> — ${esc(e.detail)}${e.source_url?` <a href="${esc(e.source_url)}" target="_blank" rel="noopener noreferrer">SEC filing ↗</a>`:''}</span><button type="button" class="pin" data-pin="${esc(e.id)}" aria-pressed="${pinned.has(e.id)}" aria-label="Pin ${esc(e.id)} to the executive brief">${pinned.has(e.id)?'★ Pinned':'☆ Pin'}</button></div>`).join('')}</div></section>`;
  html+=`<section class="card result-card"><h2>Limitations</h2><ul class="limitations">${r.limitations.map(l=>`<li>${esc(l)}</li>`).join('')}</ul><p class="small">Financial snapshot: ${esc(r.snapshot)}.</p></section>`;
  $('results').innerHTML=html;$('results').classList.remove('stale');
}
$('results').addEventListener('click',e=>{const b=e.target.closest('[data-pin]');if(!b)return;const id=b.dataset.pin;pinned.has(id)?pinned.delete(id):pinned.add(id);b.setAttribute('aria-pressed',String(pinned.has(id)));b.textContent=pinned.has(id)?'★ Pinned':'☆ Pin';onPinsChanged()});
E.onMissingTarget=id=>{$('status').textContent='That evidence ('+id+') is not on screen. Run the evidence again to refresh it.'};

async function run(ai){
  if(busy)return;
  if(!$('editor').reportValidity())return;
  const body=request(ai);if(!body.decisions.length){$('status').textContent='Enable at least one spending lever.';return}
  const token=revision;busy=true;document.querySelectorAll('#editor button,[data-run]').forEach(b=>b.disabled=true);
  $('status').textContent=ai?'Matching companies, computing evidence and asking your analyst…':'Matching companies and computing the statistical evidence…';
  try{
    const r=await runAnalysisJob('workspace',body);
    if(token!==revision){$('status').textContent='Your flow changed during the analysis. Run again for the updated plan.';return}
    last=r;lastRevision=token;renderResults(r);
    $('state').textContent=ai?'Analyzed · with AI':'Analyzed · evidence only';$('state').className='badge good';
    $('status').textContent='';
    if(inspected)renderInspector(model());
  }catch(e){$('status').textContent=e instanceof TypeError?'The browser lost its connection to the local app. Your inputs are still here. Save the flow, refresh this page and try again.':e.message}
  finally{busy=false;document.querySelectorAll('#editor button,[data-run]').forEach(b=>b.disabled=false)}
}

/* ---------- Wiring ---------- */
for(const l of LEVERS){
  $(l.range).addEventListener('input',()=>{$(l.target).value=$(l.range).value});
}
$('editor').addEventListener('input',()=>{
  revision++;schedule();
  if(last){$('results').classList.add('stale');$('state').textContent='Changed · run again';$('state').className='badge warn';$('status').textContent='Inputs changed. The results below describe the previous run.'}
});
$('editor').addEventListener('change',schedule);
$('editor').onsubmit=e=>{e.preventDefault();run(false)};
$('askAnalyst').onclick=()=>run(true);
// Keep an unsaved draft in this browser so a reload doesn't lose work. Saved workspaces live on the server.
let draftTimer=0;
$('editor').addEventListener('input',()=>{clearTimeout(draftTimer);draftTimer=setTimeout(()=>{const data={};document.querySelectorAll('#editor input,#editor select,#editor textarea').forEach(e=>data[e.id]=e.type==='checkbox'?e.checked:e.value);try{localStorage.setItem(SAVE_KEY,JSON.stringify(data))}catch{}},400)});
try{const data=JSON.parse(localStorage.getItem(SAVE_KEY)||'null');if(data)Object.entries(data).forEach(([k,v])=>{const el=$(k);if(el)el.type==='checkbox'?el.checked=Boolean(v):el.value=v})}catch{}
buildImpact();update();
