/*
 * Shared evidence components for every page:
 *  - matchExplain: why a company-year matched (gaps, coverage, observed vs missing, rationale)
 *  - regressionCompare: unadjusted vs adjusted side by side with 95% intervals and a zero line
 *  - cite / flash: clickable source badges that scroll to and highlight the evidence they name
 *  - strip: where a value sits among peer values
 * Plain functions returning HTML strings; all text is escaped.
 */
(function(){
  var E={};
  var esc=E.esc=function(v){return String(v==null?'':v).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})};
  var fin=function(v){return typeof v==='number'&&isFinite(v)};
  E.pct=function(v,d){return fin(v)?(v*100).toFixed(d==null?1:d)+'%':'Unavailable'};
  E.pp=function(v,d){return fin(v)?(v>0?'+':v<0?'−':'')+Math.abs(v).toFixed(d==null?2:d)+' pp':'Unavailable'};
  E.money=function(v,signed){if(!fin(v))return 'Unavailable';var s=signed?(v>0?'+':v<0?'−':''):(v<0?'−':''),a=Math.abs(v);return s+'$'+(a>=1e9?(a/1e9).toFixed(2)+'B':a>=1e6||a===0?(a/1e6).toFixed(1)+'M':a>=1e3?(a/1e3).toFixed(1)+'K':a.toFixed(0))};
  var svgIcon=function(d){return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+d+'</svg>'};
  var ICON={check:svgIcon('<path d="m5 12.5 4.5 4.5L19 7.5"/>'),cross:svgIcon('<path d="M6 6l12 12M18 6 6 18"/>'),alert:svgIcon('<path d="M12 3 2 20h20L12 3z"/><path d="M12 10v4M12 17.5v.5"/>')};
  E.icon=ICON;

  /* ---------- Caveat banner ---------- */
  E.caveat=function(html){return '<div class="caveat" role="note">'+ICON.alert+'<div>'+html+'</div></div>'};
  E.CAUSAL_CAVEAT='<b>Historical association, not a guaranteed outcome.</b> These regressions describe how measures moved together in past company-years. They do not show what a spending change will cause for your company. Demand, products, acquisitions and accounting can drive both.';

  /* ---------- Peer match explanation ---------- */
  var featureValue=function(metric,v){return metric==='log_revenue'?E.money(Math.exp(v)):E.pct(v)};
  var rawGap=function(r){
    if(r.metric==='log_revenue'){var ratio=Math.exp(r.company_value-r.your_value);return (ratio>=1?'×'+ratio.toFixed(2):'×'+ratio.toFixed(2))+' revenue'}
    return E.pp((r.company_value-r.your_value)*100,1);
  };
  E.matchExplain=function(match,opts){
    opts=opts||{};
    var reasons=match.reasons||[],status=match.measure_status||[];
    var maxShare=Math.max.apply(null,reasons.map(function(r){return r.share_of_distance||0}).concat([0.0001]));
    var chips=status.map(function(s){return '<span class="badge '+(s.observed?'good':'bad')+'" title="'+(s.observed?'Observed for this company-year':'Not reported for this company-year; skipped, not filled in')+'">'+(s.observed?ICON.check:ICON.cross)+esc(s.label)+'</span>'}).join('');
    var observedCount=status.filter(function(s){return s.observed}).length;
    var rows=reasons.map(function(r){
      return '<tr><td>'+esc(r.metric==='log_revenue'?'Annual revenue':r.label)+'</td><td>'+featureValue(r.metric,r.your_value)+'</td><td>'+featureValue(r.metric,r.company_value)+'</td><td>'+rawGap(r)+'</td><td>'+r.standardized_gap.toFixed(2)+'</td>'+
        '<td><span class="share"><i style="width:'+Math.max(2,(r.share_of_distance||0)/maxShare*56).toFixed(0)+'px"></i>'+((r.share_of_distance||0)*100).toFixed(0)+'%</span></td></tr>'}).join('');
    return '<div class="match-why">'+
      (match.rationale&&!opts.noRationale?'<p class="rationale">'+esc(match.rationale)+'</p>':'')+
      '<div class="coverage"><span>Feature coverage</span><span class="track" aria-hidden="true"><i style="width:'+(match.feature_coverage*100).toFixed(0)+'%"></i></span><b>'+(match.feature_coverage*100).toFixed(0)+'%</b><span class="small">'+observedCount+' of '+status.length+' measures observed</span></div>'+
      '<div class="measure-chips" aria-label="Observed and missing measures">'+chips+'</div>'+
      (opts.compact?'':'<div style="overflow-x:auto"><table class="gap-table"><thead><tr><th>Measure</th><th>Yours</th><th>Theirs</th><th>Gap</th><th title="Gap in training-sample standard deviations">Std. gap</th><th title="Share of the weighted distance this measure contributes">Share of distance</th></tr></thead><tbody>'+rows+'</tbody></table></div>'+
      '<p class="small" style="margin-top:8px">Sorted closest first. Std. gap is measured in training-sample standard deviations. Missing measures are skipped, never filled in. Distance '+match.distance.toFixed(2)+': lower is closer; it is not a probability.</p>')+
      '</div>';
  };

  /* ---------- Regression comparison ---------- */
  var niceStep=function(range){var raw=range/4,mag=Math.pow(10,Math.floor(Math.log10(raw))),n=raw/mag;return (n<1.5?1:n<3?2:n<7?5:10)*mag};
  E.crossesZero=function(ci){return !!ci&&ci[0]<=0&&ci[1]>=0};
  E.significanceBadge=function(ci){
    if(!ci)return '<span class="badge">No interval</span>';
    return E.crossesZero(ci)?'<span class="badge warn" title="The 95% range includes zero: the direction of the association is uncertain">'+ICON.alert+'Crosses zero</span>':'<span class="badge good" title="The 95% range is entirely on one side of zero in this sample">'+ICON.check+'Excludes zero</span>';
  };
  E.forest=function(models,opts){
    // models: [{label, est, ci:[lo,hi]|null, id, note}] ; HTML rows stay crisp at any width.
    opts=opts||{};var fmt=opts.fmt||function(v){return E.pp(v)},tickFmt=opts.tickFmt||function(t,step){return (t>0?'+':t<0?'−':'')+Math.abs(t).toFixed(step<1?1:0)};
    var vals=[0];models.forEach(function(m){if(fin(m.est))vals.push(m.est);if(m.ci)vals.push(m.ci[0],m.ci[1])});
    var lo=Math.min.apply(null,vals),hi=Math.max.apply(null,vals);if(hi-lo<1e-9){lo-=1;hi+=1}
    var step=niceStep(hi-lo);lo=Math.floor(lo/step)*step;hi=Math.ceil(hi/step)*step;
    var x=function(v){return ((v-lo)/(hi-lo)*100).toFixed(2)+'%'};
    var ticks=[];for(var t=lo;t<=hi+step/2;t+=step)ticks.push(Math.abs(t)<step/1e6?0:t);
    var rows=models.map(function(m){
      if(!fin(m.est))return '<div class="fr-row'+(m.id?' ev-target':'')+'"'+(m.id?' id="ev-'+esc(m.id)+'"':'')+'><span class="fr-label">'+esc(m.label)+'</span><span class="fr-track"><span class="small fr-note">'+esc(m.note||'Not estimable')+'</span></span></div>';
      var cross=E.crossesZero(m.ci),cls=opts.neutral?'clear':m.ci?(cross?'cross':'clear'):'none';
      var tip=esc(m.label)+': '+fmt(m.est)+(m.ci?' (95% range '+fmt(m.ci[0])+' to '+fmt(m.ci[1])+')':'');
      return '<div class="fr-row'+(m.id?' ev-target':'')+'"'+(m.id?' id="ev-'+esc(m.id)+'"':'')+' title="'+tip+'"><span class="fr-label">'+esc(m.label)+'</span><span class="fr-track '+cls+'"><i class="fr-zero" style="left:'+x(0)+'"></i>'+
        (m.ci?'<i class="fr-ci" style="left:'+x(m.ci[0])+';width:calc('+x(m.ci[1])+' - '+x(m.ci[0])+')"></i>':'')+
        '<i class="fr-dot" style="left:'+x(m.est)+'"></i></span></div>'}).join('');
    return '<div class="forest" role="img" aria-label="Estimates with 95% ranges relative to zero">'+
      '<div class="fr-plot">'+rows+'</div>'+
      '<div class="fr-axis"><span class="fr-label"></span><span class="fr-ticks">'+ticks.map(function(t){return '<span style="left:'+x(t)+'">'+tickFmt(t,step)+'</span>'}).join('')+'</span></div>'+
      '<div class="fr-axis-title">'+esc(opts.axisTitle||'Percentage-point difference in the outcome · dashed line = no association')+'</div></div>';
  };
  E.regressionCompare=function(report,opts){
    opts=opts||{};
    if(!report||report.status!=='ok'||!report.adjusted||!report.unadjusted){
      return E.caveat(E.CAUSAL_CAVEAT)+'<div class="info">Not enough complete, independently varying data to fit both models'+(report&&report.complete_rows!=null?' ('+report.complete_rows+' complete company-years, '+report.companies+' companies; 30 rows and 10 companies are needed)':'')+'.</div>';
    }
    var u=report.unadjusted,a=report.adjusted,pre=opts.idPrefix;
    var controls=(opts.controlLabels||[]).join(', ')||'none';
    var card=function(title,sub,m,id){
      return '<div class="reg-model'+(id?' ev-target':'')+'"'+(id?' id="ev-'+esc(id)+'-card"':'')+'><div class="row"><span class="eyebrow" style="color:var(--ink-2)">'+title+'</span>'+E.significanceBadge(m.ci95_pp)+'</div>'+
        '<span class="est">'+E.pp(m.difference_pp_per_10pp)+'</span>'+
        '<div class="ci">95% range: '+(m.ci95_pp?E.pp(m.ci95_pp[0])+' to '+E.pp(m.ci95_pp[1]):'unavailable')+'</div>'+
        '<dl><dt>Controls</dt><dd>'+esc(sub)+'</dd><dt>In-sample R²</dt><dd>'+(fin(m.in_sample_r_squared)?m.in_sample_r_squared.toFixed(3):'—')+'</dd><dt>In-sample RMSE</dt><dd>'+(fin(m.in_sample_rmse_pp)?m.in_sample_rmse_pp.toFixed(1)+' pp':'—')+'</dd></dl></div>'};
    var shrink=Math.abs(a.difference_pp_per_10pp)<Math.abs(u.difference_pp_per_10pp);
    var flipped=(a.difference_pp_per_10pp>0)!==(u.difference_pp_per_10pp>0);
    var summary='Without controls, a 10 pp higher '+esc(opts.predictorLabel||'predictor')+' went with '+E.pp(u.difference_pp_per_10pp)+' '+esc(opts.targetLabel||'outcome')+'. After accounting for '+esc(controls)+', the estimate '+(flipped?'changes sign to ':shrink?'shrinks to ':'grows to ')+E.pp(a.difference_pp_per_10pp)+'. '+
      (a.ci95_pp?(E.crossesZero(a.ci95_pp)?'Its 95% range crosses zero, so the direction is uncertain.':'Its 95% range excludes zero in this sample, which is exploratory evidence of an association, not proof of an effect.'):'Its uncertainty could not be estimated.');
    return E.caveat(E.CAUSAL_CAVEAT)+
      '<div class="reg-compare">'+card('Unadjusted','none',u,pre?pre+'-UNADJ':null)+card('Adjusted',controls,a,pre?pre+'-ADJ':null)+'</div>'+
      E.forest([{label:'Unadjusted',est:u.difference_pp_per_10pp,ci:u.ci95_pp,id:pre?pre+'-UNADJ':null},{label:'Adjusted',est:a.difference_pp_per_10pp,ci:a.ci95_pp,id:pre?pre+'-ADJ':null}])+
      '<p class="small" style="margin-top:10px">'+summary+' Both fits use the same '+report.complete_rows+' company-years from '+report.companies+' companies. Ranges are 95% bootstrap intervals that resample whole companies'+(report.valid_bootstrap_samples?' ('+report.valid_bootstrap_samples+' valid draws)':'')+'. Each estimate is the outcome difference per 10 percentage points higher predictor.</p>';
  };

  /* ---------- Peer strip: where a value sits among peers ---------- */
  E.strip=function(points,marks,fmt){
    // points: [{v,label}], marks: [{v,label,kind:'current'|'proposed'}]
    var all=points.map(function(p){return p.v}).concat(marks.map(function(m){return m.v})).filter(fin);
    if(!all.length)return '<p class="small">No peer values available.</p>';
    var lo=Math.min.apply(null,all),hi=Math.max.apply(null,all),pad=(hi-lo)*.08||0.01;lo-=pad;hi+=pad;
    var x=function(v){return ((v-lo)/(hi-lo)*100).toFixed(2)+'%'};
    return '<div class="strip"><div class="strip-track">'+
      points.filter(function(p){return fin(p.v)}).map(function(p){return '<i class="strip-dot" style="left:'+x(p.v)+'" title="'+esc(p.label)+': '+fmt(p.v)+'"></i>'}).join('')+
      marks.filter(function(m){return fin(m.v)}).map(function(m){return '<span class="strip-mark '+m.kind+'" style="left:'+x(m.v)+'" title="'+esc(m.label)+': '+fmt(m.v)+'"><b>'+esc(m.label)+'</b></span>'}).join('')+
      '</div><div class="strip-scale"><span>'+fmt(lo+pad)+'</span><span>'+fmt(hi-pad)+'</span></div></div>';
  };

  /* ---------- Citations ---------- */
  var index={};
  E.setIndex=function(items){index={};(items||[]).forEach(function(e){index[e.id]=e})};
  E.cite=function(ids){
    return (ids||[]).map(function(id){
      var e=index[id];
      if(!e)return '<span class="cite missing" title="This citation does not match any computed evidence">'+esc(id)+'?</span>';
      return '<button type="button" class="cite" data-ev="'+esc(id)+'" title="'+esc(e.label+' — '+e.detail)+'" aria-label="Show evidence '+esc(id)+': '+esc(e.label)+'">'+esc(id)+'</button>';
    }).join('');
  };
  E.flash=function(id){
    var el=document.getElementById('ev-'+id);if(!el)return false;
    for(var p=el;p;p=p.parentElement){if(p.tagName==='DETAILS')p.open=true}
    el.scrollIntoView({behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth',block:'center'});
    [el,document.getElementById('ev-'+id+'-card')].forEach(function(t){if(!t)return;t.classList.remove('ev-flash');void t.offsetWidth;t.classList.add('ev-flash')});
    return true;
  };
  document.addEventListener('click',function(e){
    var b=e.target.closest&&e.target.closest('.cite[data-ev]');if(!b)return;
    e.preventDefault();if(!E.flash(b.dataset.ev)&&typeof E.onMissingTarget==='function')E.onMissingTarget(b.dataset.ev);
  });
  window.Evidence=E;
})();
