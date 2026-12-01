/* Executive overview: KPI cards, decision matrix, risks and evidence for one saved workspace. */
(function(){
  const $=id=>document.getElementById(id),E=window.Evidence,esc=E.esc;
  const fin=v=>typeof v==='number'&&Number.isFinite(v);
  const pct=(v,d=1)=>fin(v)?((Math.round(v*100*10**d)/10**d)||0).toFixed(d)+'%':'—';
  const pp=(v,d=1)=>fin(v)?(v>0?'+':v<0?'−':'')+Math.abs(v).toFixed(d)+' pp':'—';
  const n1=v=>fin(v)?((Math.round(v*10)/10)||0).toFixed(1):'—';
  const ord=p=>{if(!fin(p))return '—';const n=Math.round(p*100),s=n%100>=11&&n%100<=13?'th':['th','st','nd','rd'][n%10]||'th';return n+s};
  const GROUP={increased:'Increased',held:'Held steady',reduced:'Reduced'};
  const STATUS={green:['good','On plan'],amber:['warn','Watch'],red:['bad','Off plan'],none:['','—']};
  let serial=0;

  function msg(t,warn){$('ovMsg').textContent=t||'';$('ovMsg').className=(warn?'warning':'info')+' status'}
  function enable(id){
    const on=Boolean(id);
    $('printBtn').disabled=!on;
    for(const [b,href] of [['briefBtn',`/api/workspaces/${id}/brief`],['studioBtn',`/strategy?workspace=${id}`]]){
      $(b).classList.toggle('disabled',!on);$(b).setAttribute('aria-disabled',String(!on));
      if(on)$(b).href=href;else $(b).removeAttribute('href');
    }
    if(on)$('briefBtn').setAttribute('download','');
  }

  function kpiCard(title,value,sub,cites,status){
    return `<div class="kpi"><span class="kpi-title">${title}</span><strong>${value}</strong><span class="kpi-sub">${sub}</span>${status||''}<span class="kpi-cites no-print">${E.cite(cites||[])}</span></div>`;
  }
  function render(ov){
    E.setIndex(ov.evidence_index);
    const k=ov.kpis,r40=k.rule_of_40,b=k.net_budget_shift,pa=k.peer_alignment,att=k.forecast_attainment;
    const dR=r40.delta;
    let html=`<header class="ov-head"><div><div class="eyebrow">${esc(ov.objective==='growth'?'Objective: grow revenue':'Objective: improve operating profitability')}${ov.context?' · '+esc(ov.context):''}</div>
      <h2>${esc(ov.workspace.name)}</h2>${(ov.workspace.tags||[]).length?`<div class="tags">${ov.workspace.tags.map(t=>`<span class="badge">${esc(t)}</span>`).join('')}</div>`:''}</div>
      <p class="small print-only">Printed ${esc(new Date().toLocaleDateString(undefined,{dateStyle:'long'}))} · data snapshot ${esc(ov.snapshot)}</p></header>
      <p class="ov-headline">${esc(ov.headline)}</p>`;
    html+=`<section class="kpis" aria-label="Key figures">
      ${kpiCard('Rule of 40',`${n1(r40.baseline)} → ${n1(r40.proposed)}`,`Baseline → proposed ${fin(dR)?`<span class="delta ${dR>0?'up':dR<0?'down':'flat'}">${dR>0?'▲':dR<0?'▼':'•'} ${Math.abs(dR).toFixed(1)}</span>`:''}<br>Revenue and growth held fixed`,r40.evidence)}
      ${kpiCard('Net budget shift',E.money(b.total,true)+' / yr',`${pp(b.share_of_revenue_pp)} of revenue${b.by_lever.length?'<br>'+b.by_lever.map(l=>`${esc(l.label)} ${E.money(l.amount,true)}`).join(' · '):''}`,b.evidence)}
      ${kpiCard('Peer cohort alignment',esc(pa.label),`Median distance ${fin(pa.median_distance)?pa.median_distance.toFixed(2):'—'} across ${pa.peers} nearest of ${pa.candidates} peers${pa.levers.length?'<br>'+pa.levers.map(l=>`${esc(l.label)} at the ${ord(l.proposed_percentile)} percentile`).join(' · '):''}`,pa.evidence.slice(0,3))}
      ${att?kpiCard('Forecast attainment',pct(att.revenue_attainment,0),`Actual vs forecast revenue, ${att.months} month${att.months>1?'s':''}${att.through?' to '+esc(att.through):''}<br>${E.money(att.revenue_actual)} vs ${E.money(att.revenue_forecast)} · ${att.red} red, ${att.amber} amber alerts`,[],`<span class="badge ${STATUS[att.status][0]}">${STATUS[att.status][1]}</span>`)
        :kpiCard('Forecast attainment','No actuals','Enter actuals in the financial model, then send the plan here with “Find public peers” or “Build a strategy flow” and save it.',[])}
    </section>`;

    if(ov.matrix.length){
      const cols=ov.matrix;
      const row=(label,cell)=>`<tr><th scope="row">${label}</th>${cols.map(c=>`<td>${cell(c)}</td>`).join('')}</tr>`;
      const target=ov.objective==='growth'?'next-year revenue growth':'next-year operating margin';
      html+=`<section class="card"><h2>Strategic decision matrix</h2><p class="small">Each spending lever side by side: the change, where it sits among public peers, what history shows, and the main risks.</p>
        <div class="matrix-wrap"><table class="matrix"><thead><tr><th scope="col"><span class="sr-only">Measure</span></th>${cols.map(c=>`<th scope="col">${esc(c.label)}</th>`).join('')}</tr></thead><tbody>
        ${row('Change',c=>`<b>${pct(c.current)} → ${pct(c.proposed)}</b><br><span class="small">${pp(c.change_pp)} of revenue · ${E.money(c.budget_shift,true)} / yr</span> ${E.cite([c.evidence[0]])}`)}
        ${row('Among nearest peers',c=>`Peer median ${pct(c.peer.median)} (range ${pct(c.peer.min)}–${pct(c.peer.max)})<br><span class="small">Proposed level at the ${ord(c.peer.proposed_percentile)} percentile of ${c.peer.n} peers</span>${E.cite(['P1'])}`)}
        ${row('Historical relationship',c=>c.regression.estimate_pp_per_10pp==null?'<span class="small">Not enough data</span>':`${pp(c.regression.estimate_pp_per_10pp,2)} ${esc(target)} per 10 pp higher ratio<br><span class="small">95% range ${c.regression.ci95_pp?pp(c.regression.ci95_pp[0],2)+' to '+pp(c.regression.ci95_pp[1],2):'unavailable'}</span> ${E.significanceBadge(c.regression.ci95_pp)} ${E.cite([c.evidence[1]])}`)}
        ${row('What similar companies did',c=>{const m=c.outcomes.matched,h=c.outcomes.held;if(!m)return '—';const id=c.evidence[3+['increased','held','reduced'].indexOf(c.outcomes.action)];
          return m.status==='ok'?`${GROUP[c.outcomes.action]}: median ${pct(m.median)} ${esc(target)} (${m.companies} companies)${c.outcomes.action!=='held'&&h&&h.status==='ok'?`<br><span class="small">Held steady: ${pct(h.median)} · difference ${pp((c.outcomes.difference_vs_held||0)*100)}</span>`:''} ${E.cite([id])}`:`<span class="small">${GROUP[c.outcomes.action]}: only ${m.companies} companies, too few to summarize</span> ${E.cite([id])}`})}
        ${row('Key risks and trade-offs',c=>c.risks.length?`<ul>${c.risks.map(x=>`<li>${esc(x)}</li>`).join('')}</ul>`:'<span class="small">None flagged</span>')}
        ${ov.analyst?row('AI analyst note',c=>c.ai_note&&c.ai_note.finding?`${esc(c.ai_note.finding)} ${E.cite(c.ai_note.finding_evidence)}${(c.ai_note.unsupported||[]).includes('finding')?' <span class="badge warn">No linked evidence</span>':''}${c.ai_note.tradeoff?`<br><span class="small">Trade-off: ${esc(c.ai_note.tradeoff)}</span> ${E.cite(c.ai_note.tradeoff_evidence)}`:''}`:'<span class="small">No note</span>'):''}
        </tbody></table></div>
        <p class="small">Historical associations from public SaaS filings, not forecasts or causal effects. Groups compare companies with a similar starting profile that raised, held (±2 pp) or cut the ratio.</p></section>`;
    }
    if(ov.risks.length)html+=`<section class="card risk-card"><h2>Plan-level risks</h2><ul>${ov.risks.map(x=>`<li>${esc(x)}</li>`).join('')}</ul></section>`;

    html+=`<section class="card"><h2>${ov.key_evidence.length?'Pinned evidence':'What the evidence shows'}</h2>${ov.key_evidence.length
      ?`<ul class="findings">${ov.key_evidence.map(e=>`<li><b>${esc(e.label)}</b> — ${esc(e.detail)} ${E.cite([e.id])}</li>`).join('')}</ul>`
      :`<ul class="findings">${ov.highlights.map(h=>`<li>${esc(h.text)} ${E.cite(h.evidence)}</li>`).join('')}</ul><p class="small no-print">Pin evidence cards in Strategy Studio to choose what appears here.</p>`}</section>`;

    if(ov.analyst){
      const a=ov.analyst;
      html+=`<section class="card"><div class="eyebrow">AI-generated · saved ${esc(new Date(ov.analyst_saved_at).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'}))}</div><h2>${esc(a.headline)} ${E.cite(a.headline_evidence)}</h2>
        ${ov.stale_saved_analysis?'<p class="warning">These notes were written for different inputs than the plan now has. Re-run the AI analyst in Strategy Studio.</p>':''}
        ${(a.next_questions||[]).length?`<p class="small">Questions to explore: ${a.next_questions.map(esc).join(' · ')}</p>`:''}</section>`;
    }
    if(ov.workspace.notes)html+=`<section class="card"><h2>Notes</h2><p class="notes">${esc(ov.workspace.notes)}</p></section>`;
    html+=`<section class="card appendix"><h2>Evidence appendix</h2><p class="small">Every tag above links here. Statistics were recomputed from this workspace's inputs on the ${esc(ov.snapshot)} data snapshot.</p>
      <div class="evidence-list">${ov.evidence_index.map(e=>`<div class="ev-item ev-target" id="ev-${esc(e.id)}"><b>${esc(e.id)}</b><span><b style="color:var(--ink)">${esc(e.label)}</b> — ${esc(e.detail)}${e.source_url?` <a href="${esc(e.source_url)}" target="_blank" rel="noopener noreferrer">SEC filing ↗</a>`:''}</span></div>`).join('')}</div>
      <h3 style="margin-top:16px">Limitations</h3><ul class="small">${ov.limitations.map(l=>`<li>${esc(l)}</li>`).join('')}</ul></section>`;
    $('overview').innerHTML=html;
    document.title=`${ov.workspace.name} · Executive overview`;
  }

  async function show(id){
    const token=++serial;
    enable(null);$('overview').innerHTML='';
    if(!id)return;
    msg('Recomputing the evidence for this plan…');
    try{
      const res=await fetch(`/api/workspaces/${encodeURIComponent(id)}/overview`);
      const body=await res.json().catch(()=>({}));
      if(token!==serial)return;
      if(!res.ok)throw Error(typeof body.detail==='string'?body.detail:'The overview could not be built.');
      render(body);msg('');enable(id);
      const u=new URL(location.href);u.searchParams.set('id',id);history.replaceState(null,'',u);
    }catch(e){if(token===serial)msg(e instanceof TypeError?'The local app is not reachable. Start it again, then reload.':e.message,true)}
  }

  async function init(){
    let items=[];
    try{items=(await (await fetch('/api/workspaces')).json()).items||[]}catch{msg('The local app is not reachable. Start it again, then reload.',true);return}
    if(!items.length){
      $('wsSelect').innerHTML='<option value="">No saved workspaces</option>';$('wsSelect').disabled=true;
      $('overview').innerHTML='<div class="empty-state"><h2>No saved workspaces yet</h2><p>Build a plan in Strategy Studio, run the evidence, and save it as a workspace. It will appear here.</p><a class="button primary" href="/strategy">Open Strategy Studio</a></div>';
      return;
    }
    $('wsSelect').innerHTML=items.map(i=>`<option value="${i.id}">${esc(i.name)}${i.tags.length?' · '+esc(i.tags.join(', ')):''}</option>`).join('');
    const want=new URLSearchParams(location.search).get('id');
    const id=items.some(i=>i.id===want)?want:items[0].id;
    $('wsSelect').value=id;show(id);
  }
  $('wsSelect').onchange=()=>show($('wsSelect').value);
  $('printBtn').onclick=()=>window.print();
  init();
})();
