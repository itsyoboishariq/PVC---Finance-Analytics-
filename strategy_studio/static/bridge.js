/*
 * Receives a research profile from the startup financial model app (Phase 4 bridge).
 * The model app opens this page with ?bridge=1 and answers our "ready" message with the
 * profile via window.postMessage. Only the model app's local origins are accepted, every
 * value is validated, and nothing is stored or sent anywhere else.
 */
(function(){
  var params=new URLSearchParams(location.search);
  if(params.get('bridge')!=='1'||!window.opener)return;
  var ALLOWED=['http://127.0.0.1:8000','http://localhost:8000','http://127.0.0.1:3000','http://localhost:3000'];
  var BOUNDS={revenue:[0,1e12],revenue_growth:[-1,10],operating_margin:[-5,1],gross_margin:[0,1],sales_marketing_ratio:[0,3],rd_ratio:[0,3]};
  var received=false,tries=0;

  function clean(profile){
    var out={};
    if(!profile||typeof profile!=='object')return null;
    Object.keys(BOUNDS).forEach(function(k){
      var v=profile[k];
      if(typeof v==='number'&&isFinite(v)&&v<=BOUNDS[k][1]&&(k==='revenue'?v>BOUNDS[k][0]:v>=BOUNDS[k][0]))out[k]=v;
    });
    return Object.keys(out).length>=3?out:null;
  }
  function num(v){return typeof v==='number'&&isFinite(v)}
  function cleanSource(s){s=s||{};return {scenario:String(s.scenario||'').slice(0,80),end_label:String(s.end_label||'').slice(0,40),window_months:Number.isInteger(s.window_months)&&s.window_months>=1&&s.window_months<=12?s.window_months:null}}
  // Forecast attainment from the model's actuals tab; dropped unless every field is valid.
  function cleanAttainment(a){
    if(!a||typeof a!=='object')return null;
    if(!Number.isInteger(a.months)||a.months<1||a.months>23||!num(a.revenue_actual)||!num(a.revenue_forecast))return null;
    var out={months:a.months,revenue_actual:a.revenue_actual,revenue_forecast:a.revenue_forecast,red:Number.isInteger(a.red)&&a.red>=0?a.red:0,amber:Number.isInteger(a.amber)&&a.amber>=0?a.amber:0,through:String(a.through||'').slice(0,40)};
    if(num(a.ebit_actual))out.ebit_actual=a.ebit_actual;if(num(a.ebit_forecast))out.ebit_forecast=a.ebit_forecast;
    return out;
  }
  function round(v,d){return String(Math.round(v*Math.pow(10,d))/Math.pow(10,d))}
  function say(text){
    var box=document.getElementById('notice')||document.getElementById('status');
    if(box)box.textContent=text;
  }
  function describe(src){
    src=src||{};
    var name=String(src.scenario||'your financial model').slice(0,80);
    var end=String(src.end_label||'').slice(0,40);
    return name+(end?' ('+(src.window_months===12?'12 months to ':'annualized to ')+end+')':'');
  }

  function applyResearch(p,src){
    if(typeof useProfile!=='function')return false;
    useProfile(Object.assign({},p,{company_id:null,company_name:'Financial model: '+describe(src),period_end:'projection'}));
    // useProfile rounds to 2 decimals ($10K steps); keep small plans exact.
    if('revenue' in p&&document.getElementById('input_revenue'))document.getElementById('input_revenue').value=round(p.revenue/1e6,6);
    var form=document.getElementById('matchForm');
    if(form)form.requestSubmit();
    var missing=Object.keys(BOUNDS).filter(function(k){return !(k in p)});
    say('Imported your plan from '+describe(src)+'. Showing public peers for it.'+(missing.length?' Left blank (not usable from the model): '+missing.join(', ').replace(/_/g,' ')+'.':''));
    return true;
  }
  function applyStrategy(p,src){
    var map={revenue:['revenue',1e6,6],revenue_growth:['growth',0.01,2],operating_margin:['margin',0.01,2],gross_margin:['gross',0.01,2],sales_marketing_ratio:['sales',0.01,2],rd_ratio:['rd',0.01,2]};
    var missing=[];
    Object.keys(map).forEach(function(k){
      var m=map[k],el=document.getElementById(m[0]);
      if(!el)return;
      if(k in p)el.value=round(p[k]/m[1],m[2]);else missing.push(k.replace(/_/g,' '));
    });
    // Levers start at today's ratios: move them to test a change.
    if('sales_marketing_ratio' in p&&document.getElementById('salesTarget'))document.getElementById('salesTarget').value=round(p.sales_marketing_ratio*100,2);
    if('rd_ratio' in p&&document.getElementById('rdTarget'))document.getElementById('rdTarget').value=round(p.rd_ratio*100,2);
    var name=document.getElementById('name');if(name)name.value='Plan from financial model';
    var editor=document.getElementById('editor');if(editor)editor.dispatchEvent(new Event('input',{bubbles:true}));
    say('Imported your plan from '+describe(src)+'. Move the spending levers to test a change.'+(missing.length?' Not available from the model, kept the example value: '+missing.join(', ')+'.':''));
    return true;
  }

  window.addEventListener('message',function(e){
    if(received||ALLOWED.indexOf(e.origin)<0||e.source!==window.opener)return;
    var d=e.data;
    if(!d||d.type!=='pvc-research-profile'||d.version!==1)return;
    var p=clean(d.profile);
    if(!p){say('The financial model sent a profile with fewer than three usable measures, so nothing was imported.');return}
    received=true;
    window.bridgeImport={source:cleanSource(d.source),attainment:cleanAttainment(d.attainment)};
    var ok=location.pathname==='/strategy'?applyStrategy(p,d.source):applyResearch(p,d.source);
    e.source.postMessage({type:ok?'pvc-bridge-received':'pvc-bridge-failed'},e.origin);
    params.delete('bridge');
    history.replaceState(null,'',location.pathname+(params.toString()?'?'+params:'')+location.hash);
  });
  // Tell the opener we're ready (it only sends after this). Retry briefly in case it's still listening.
  (function ping(){if(received||tries++>20)return;window.opener.postMessage({type:'pvc-bridge-ready'},'*');setTimeout(ping,500)})();
})();
