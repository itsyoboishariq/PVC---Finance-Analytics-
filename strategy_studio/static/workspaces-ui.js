/* Saved research workspaces for Strategy Studio: save, load, tag, duplicate, delete, import and export. */
(function(){
  const W={current:null,dirty:false,items:[],tag:null,confirmDelete:null};
  const msg=(text,warn)=>{$('wsMsg').textContent=text||'';$('wsMsg').className=(warn?'warning':'info')+' status'};
  const api=async(url,opts={})=>{
    let res;
    try{res=await fetch(url,{headers:{'Content-Type':'application/json'},...opts})}catch{throw Error('The local app is not reachable. Start it again, then retry.')}
    const body=res.status===204?null:await res.json().catch(()=>null);
    if(!res.ok)throw Error(body&&typeof body.detail==='string'?body.detail:body&&Array.isArray(body.detail)?body.detail.map(d=>d.msg).join('; '):'Request failed ('+res.status+').');
    return body;
  };
  const fmtDate=s=>{try{return new Date(s).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'})}catch{return s||''}};
  const tagsFrom=t=>t.split(',').map(x=>x.trim()).filter(Boolean);

  /* ---- Reading and writing the Studio form ---- */
  const NUM=['revenue','growth','margin','gross','sales','rd','salesTarget','rdTarget'];
  function collectInputs(){
    const out={name:$('name').value.slice(0,100),salesOn:$('salesOn').checked,rdOn:$('rdOn').checked,objective:$('objective').value,context:$('context').value,question:$('question').value.slice(0,2000)};
    for(const id of NUM){const v=Number($(id).value);if($(id).value===''||!Number.isFinite(v))throw Error('Fill in every starting value and lever before saving ('+$(id).closest('label')?.firstChild?.textContent?.trim()+').');out[id]=v}
    return out;
  }
  function applyInputs(inputs){
    for(const [k,v] of Object.entries(inputs)){const el=$(k);if(!el)continue;if(el.type==='checkbox')el.checked=Boolean(v);else el.value=String(v)}
    $('editor').dispatchEvent(new Event('input',{bubbles:true}));
  }
  function showCurrent(){
    const pill=$('wsCurrent');
    pill.textContent=W.current?W.current.name+(W.dirty?' · unsaved changes':''):'Unsaved plan';
    pill.classList.toggle('dirty',Boolean(W.current&&W.dirty));
    $('wsSaveBtn').textContent=W.current?'Save changes':'Save';
    $('wsSaveNew').hidden=!W.current;
    const ev=last&&lastRevision===revision;
    $('wsIncludes').textContent='Saves your inputs, spending levers and historical context'+(ev?', the evidence from your last run'+(last.analyst?' with AI analyst notes':''):'')+(pinned.size?`, ${pinned.size} pinned evidence card${pinned.size>1?'s':''}`:'')+((W.current&&W.current.attainment)||window.bridgeImport?.attainment?', and forecast attainment from your model actuals':'')+'.'+(ev?'':' Run the evidence first to save it too.');
  }
  $('editor').addEventListener('input',()=>{if(W.current){W.dirty=true;showCurrent()}});
  onPinsChanged=()=>{if(W.current)W.dirty=true;showCurrent()};

  /* ---- Drawer ---- */
  function open(focusName){
    if(typeof closeInspector==='function'&&inspected)closeInspector();
    const panel=document.getElementById('agentPanel');if(panel&&!panel.hidden){panel.hidden=true;const l=document.getElementById('agentLaunch');if(l)l.hidden=false}
    $('wsDrawer').classList.add('open');
    if(!$('wsName').value)$('wsName').value=W.current?.name||$('name').value||'';
    showCurrent();refresh();
    if(focusName)$('wsName').focus();
  }
  const close=()=>$('wsDrawer').classList.remove('open');
  $('wsOpen').onclick=()=>open(false);
  $('save').onclick=()=>W.current?save(false):open(true);
  $('wsClose').onclick=close;
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&$('wsDrawer').classList.contains('open'))close()});

  async function refresh(){
    try{W.items=(await api('/api/workspaces')).items;render()}catch(e){msg(e.message,true)}
  }
  function render(){
    const q=$('wsSearch').value.trim().toLowerCase();
    const tags=[...new Set(W.items.flatMap(i=>i.tags))].sort((a,b)=>a.localeCompare(b));
    $('wsTagFilter').innerHTML=tags.map(t=>`<button type="button" data-tag="${esc(t)}" aria-pressed="${W.tag===t}">${esc(t)}</button>`).join('');
    const items=W.items.filter(i=>(!W.tag||i.tags.includes(W.tag))&&(!q||i.name.toLowerCase().includes(q)||i.tags.some(t=>t.toLowerCase().includes(q))));
    $('wsList').innerHTML=items.length?items.map(i=>`<article class="ws-item${W.current?.id===i.id?' current':''}" data-id="${i.id}">
      <h4>${esc(i.name)}${W.current?.id===i.id?' <span class="badge accent">Open</span>':''}</h4>
      <div class="meta">${i.tags.map(t=>`<span class="badge">${esc(t)}</span>`).join('')}<span>Updated ${esc(fmtDate(i.updated_at))}</span></div>
      <div class="meta">${i.rule_of_40?`<span>Rule of 40 ${Number(i.rule_of_40[0]).toFixed(1)} → ${Number(i.rule_of_40[1]).toFixed(1)}</span>`:''}${i.has_evidence?'<span class="badge good">Evidence</span>':''}${i.has_ai_notes?'<span class="badge accent">AI notes</span>':''}${i.has_attainment?'<span class="badge">Actuals</span>':''}</div>
      <div class="actions"><button type="button" data-act="load" class="primary">Open</button><a class="button" href="/overview?id=${i.id}">Overview</a><button type="button" data-act="dup">Duplicate</button><a class="button" href="/api/workspaces/${i.id}/export" download>Export</a><button type="button" data-act="del" class="danger${W.confirmDelete===i.id?' confirm':''}">${W.confirmDelete===i.id?'Confirm delete':'Delete'}</button></div>
    </article>`).join(''):`<p class="small">${W.items.length?'No workspaces match.':'No saved workspaces yet. Save this plan to create one.'}</p>`;
  }
  $('wsSearch').addEventListener('input',render);
  $('wsTagFilter').addEventListener('click',e=>{const b=e.target.closest('[data-tag]');if(!b)return;W.tag=W.tag===b.dataset.tag?null:b.dataset.tag;render()});

  /* ---- Save ---- */
  function body(name){
    const ev=last&&lastRevision===revision?last:null;
    const attainment=W.current?.attainment||window.bridgeImport?.attainment||null;
    const source=W.current?.source||window.bridgeImport?.source||null;
    return {name,tags:tagsFrom($('wsTags').value),notes:$('wsNotes').value,inputs:collectInputs(),evidence:ev,pinned_evidence:[...pinned],attainment,source};
  }
  async function save(asNew){
    try{
      const name=($('wsName').value||W.current?.name||$('name').value||'').trim();
      if(!name){open(true);msg('Give the workspace a name.',true);return}
      const payload=body(name);
      const saved=W.current&&!asNew?await api('/api/workspaces/'+W.current.id,{method:'PUT',body:JSON.stringify(payload)}):await api('/api/workspaces',{method:'POST',body:JSON.stringify(payload)});
      setCurrent(saved);
      msg(`Saved "${saved.name}".`);$('status').textContent=`Workspace "${saved.name}" saved.`;
      refresh();
    }catch(e){open(false);msg(e.message,true)}
  }
  $('wsForm').onsubmit=e=>{e.preventDefault();save(false)};
  $('wsSaveNew').onclick=()=>save(true);
  function setCurrent(r){
    W.current={id:r.id,name:r.name,tags:r.tags,notes:r.notes,attainment:r.attainment,source:r.source};W.dirty=false;
    $('wsName').value=r.name;$('wsTags').value=(r.tags||[]).join(', ');$('wsNotes').value=r.notes||'';
    try{const u=new URL(location.href);u.searchParams.set('workspace',r.id);history.replaceState(null,'',u)}catch{}
    showCurrent();
  }

  /* ---- Load, duplicate, delete ---- */
  async function load(id){
    try{
      const r=await api('/api/workspaces/'+encodeURIComponent(id));
      pinned.clear();(r.pinned_evidence||[]).forEach(p=>pinned.add(p));
      applyInputs(r.inputs);
      if(typeof update==='function')update();
      if(r.evidence){
        last=r.evidence;lastRevision=revision;renderResults(r.evidence);
        $('state').textContent='Saved analysis · '+fmtDate(r.evidence.saved_at||r.updated_at);$('state').className='badge good';
        $('status').textContent='';
      }else{
        last=null;lastRevision=-1;$('results').innerHTML='';
        $('state').textContent='Draft · not analyzed';$('state').className='badge';
        $('status').textContent=`Opened "${r.name}". Run the evidence to analyze it.`;
      }
      setCurrent(r);close();
    }catch(e){msg(e.message,true)}
  }
  $('wsList').addEventListener('click',async e=>{
    const b=e.target.closest('[data-act]');if(!b)return;
    const id=b.closest('[data-id]').dataset.id;
    if(b.dataset.act==='load'){if(W.dirty&&W.current&&W.current.id!==id&&!window.confirm('Discard unsaved changes to "'+W.current.name+'"?'))return;load(id)}
    if(b.dataset.act==='dup'){try{const d=await api(`/api/workspaces/${id}/duplicate`,{method:'POST'});msg(`Created "${d.name}".`);refresh()}catch(err){msg(err.message,true)}}
    if(b.dataset.act==='del'){
      if(W.confirmDelete!==id){W.confirmDelete=id;render();return}
      try{await api('/api/workspaces/'+id,{method:'DELETE'});W.confirmDelete=null;if(W.current?.id===id){W.current=null;showCurrent()}msg('Workspace deleted.');refresh()}catch(err){msg(err.message,true)}
    }
  });

  /* ---- Import ---- */
  $('wsImport').onclick=()=>$('wsImportFile').click();
  $('wsImportFile').onchange=async e=>{
    const f=e.target.files?.[0];e.target.value='';if(!f)return;
    if(f.size>2_000_000){msg('That file is larger than 2 MB.',true);return}
    try{
      let data;try{data=JSON.parse(await f.text())}catch{throw Error('That file is not valid JSON.')}
      const r=await api('/api/workspaces/import',{method:'POST',body:JSON.stringify(data)});
      msg(`Imported "${r.name}". Its statistics are recomputed from the inputs when you open the overview.`);refresh();
    }catch(err){msg(err.message,true)}
  };

  /* ---- Templates ---- */
  $('wsTemplates').onclick=e=>{
    const b=e.target.closest('[data-template]');if(!b)return;
    const sales=Number($('sales').value)||0,rd=Number($('rd').value)||0,r=x=>String(Math.round(Math.max(0,x)*10)/10);
    const t={base:{name:'Base Case',salesOn:true,rdOn:true,salesTarget:r(sales),rdTarget:r(rd),objective:'growth'},
             aggressive:{name:'Aggressive GTM',salesOn:true,rdOn:true,salesTarget:r(sales+10),rdTarget:r(rd),objective:'growth'},
             conservative:{name:'Conservative Runway',salesOn:true,rdOn:true,salesTarget:r(sales-5),rdTarget:r(rd-3),objective:'profitability'}}[b.dataset.template];
    pinned.clear();W.current=null;W.dirty=false;
    applyInputs(t);$('wsName').value=t.name;$('wsTags').value=b.dataset.template==='base'?'baseline':b.dataset.template==='aggressive'?'growth, gtm':'runway, efficiency';$('wsNotes').value='';
    try{const u=new URL(location.href);u.searchParams.delete('workspace');history.replaceState(null,'',u)}catch{}
    showCurrent();msg(`Applied the ${t.name} template. Save it to keep it.`);
  };

  /* ---- Deep link: /strategy?workspace=<id> ---- */
  const startId=new URLSearchParams(location.search).get('workspace');
  if(startId&&/^[a-f0-9]{32}$/.test(startId))load(startId);
  showCurrent();
})();
