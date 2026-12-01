/*
 * Shared app shell: topbar and collapsible sidebar for every page.
 * Loaded synchronously as the first element of <body>, so the shell exists before the
 * first paint and the saved collapsed state never causes a layout jump.
 */
(function(){
  var root=document.documentElement,KEY='saas-sidebar';
  root.classList.add('sb-init');
  try{if(localStorage.getItem(KEY)==='collapsed')root.classList.add('sb-collapsed')}catch(e){}

  var me=document.currentScript,page=(me&&me.dataset.page)||'',title=(me&&me.dataset.title)||'';
  var icon=function(d){return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+d+'</svg>'};
  var icons={
    dashboard:icon('<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>'),
    strategy:icon('<rect x="3" y="3" width="7" height="6" rx="1.5"/><rect x="14" y="15" width="7" height="6" rx="1.5"/><path d="M6.5 9v3.5A2.5 2.5 0 0 0 9 15h5"/>'),
    research:icon('<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>'),
    overview:icon('<rect x="3" y="4" width="18" height="12" rx="1.5"/><path d="M12 16v4M8 20h8M7 12l3-3 2 2 4-4"/>'),
    docs:icon('<path d="m8 8-4.5 4L8 16M16 8l4.5 4L16 16"/>'),
    toggle:icon('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>')
  };
  var links=[['dashboard','/','Dashboard'],['strategy','/strategy','Strategy Studio'],['overview','/overview','Executive overview'],['research','/advanced','Detailed research']];
  var nav=links.map(function(l){return '<a href="'+l[1]+'"'+(l[0]===page?' aria-current="page"':'')+' title="'+l[2]+'">'+icons[l[0]]+'<span class="nav-text">'+l[2]+'</span></a>'}).join('');
  var current=links.filter(function(l){return l[0]===page})[0];

  document.body.insertAdjacentHTML('afterbegin',
    '<header class="app-topbar">'+
      '<button class="sb-toggle" type="button" aria-label="Toggle navigation" aria-controls="appSidebar">'+icons.toggle+'</button>'+
      '<a class="app-brand" href="/"><span class="mark" aria-hidden="true">◈</span>SAAS LAB</a>'+
      '<span class="app-crumb">/ <b>'+(title||(current?current[2]:''))+'</b></span>'+
      '<div class="slot"><span class="pill hide-sm" title="Financial data is a frozen SEC snapshot">Snapshot · Oct 23, 2026</span></div>'+
    '</header>'+
    '<nav class="app-sidebar" id="appSidebar" aria-label="Main">'+
      '<div class="nav-label">Workspace</div>'+nav+
      '<div class="nav-label">Reference</div><a href="/docs" target="_blank" rel="noopener" title="API reference">'+icons.docs+'<span class="nav-text">API reference ↗</span></a>'+
      '<div class="sb-foot">Historical SEC dataset<br>Runs locally on this computer</div>'+
    '</nav><div class="sb-backdrop"></div>');

  var mobile=function(){return window.matchMedia('(max-width: 820px)').matches};
  var toggle=document.querySelector('.app-topbar .sb-toggle');
  var sync=function(){toggle.setAttribute('aria-expanded',String(mobile()?root.classList.contains('sb-mobile-open'):!root.classList.contains('sb-collapsed')))};
  toggle.addEventListener('click',function(){
    if(mobile()){root.classList.toggle('sb-mobile-open')}
    else{var c=root.classList.toggle('sb-collapsed');try{localStorage.setItem(KEY,c?'collapsed':'open')}catch(e){}
      // Charts that measure their container can listen for this after the width transition.
      setTimeout(function(){window.dispatchEvent(new Event('shell:resize'))},220)}
    sync();
  });
  document.querySelector('.sb-backdrop').addEventListener('click',function(){root.classList.remove('sb-mobile-open');sync()});
  document.addEventListener('keydown',function(e){if(e.key==='Escape'&&root.classList.contains('sb-mobile-open')){root.classList.remove('sb-mobile-open');sync()}});
  sync();

  // Pages can move controls into the topbar with data-topbar-slot.
  document.addEventListener('DOMContentLoaded',function(){
    var slot=document.querySelector('.app-topbar .slot');
    document.querySelectorAll('[data-topbar-slot]').forEach(function(el){slot.insertBefore(el,slot.firstChild)});
  });
  // Re-enable transitions only after the first frame so the saved state never animates on load.
  var ready=function(){root.classList.remove('sb-init')};
  requestAnimationFrame(function(){requestAnimationFrame(ready)});setTimeout(ready,400);
})();
