/* Runtime guard for the platform logo «Новус Ордо Агентум» (Robert, 6 Oct 2026). Verifies on load, on DOM/style changes and periodically:
   the logo exists, is visible and not shrunk, and the served SVG matches the reference (server restores files from /opt/noa/brand).
   It restores markup/styles only; it never edits the seal itself. */
(function(){
  'use strict';
  var MIN = 40, FILES = ['logo-seal.svg','logo-seal-small.svg'], busy = false, refs = null;
  var HOME = '<a id="platform-logo-home" class="platform-logo-link" href="/" aria-label="Главная — Novus Ordo Agentum" title="Главная"><img id="platform-logo" class="platform-logo" src="/logo-seal.svg?v=2" width="64" height="64" alt="Novus Ordo Agentum"><span class="nolg hdr" id="platform-logo-3d" data-nolg aria-hidden="true" hidden></span></a>';
  var DRAWER = '<span class="nolg-wrap"><img class="platform-logo nolg-fallback" src="/logo-seal.svg?v=2" width="128" height="128" alt="Novus Ordo Agentum"><span class="nolg hdr" data-nolg data-dep-caption="off" aria-hidden="true" hidden></span></span>';
  function shown(el){ if(!el) return false; var cs=getComputedStyle(el), r=el.getBoundingClientRect(); return cs.display!=='none'&&cs.visibility!=='hidden'&&parseFloat(cs.opacity)>0.05&&r.width>=MIN&&r.height>=MIN; }
  function unhide(el){ for(var n=el;n&&n!==document.documentElement;n=n.parentElement){ if(n.id==='chat-drawer'||n.tagName==='DIALOG') break; if(n.hasAttribute('hidden')&&n!==el.closest('[data-nolg]')) n.removeAttribute('hidden'); } }
  function forceImg(img){
    var sz=img.closest('#chat-drawer')?(matchMedia('(max-width:600px)').matches?48:128):64;
    img.removeAttribute('hidden');
    ['display:inline-block','visibility:visible','opacity:1','width:'+sz+'px','height:'+sz+'px','position:static','clip-path:none','filter:none'].forEach(function(d){ var p=d.split(':'); img.style.setProperty(p[0],p[1],'important'); });
  }
  function fixAncestors(el){
    for(var n=el.parentElement;n&&n!==document.body&&n.id!=='chat-drawer'&&n.tagName!=='DIALOG';n=n.parentElement){
      var cs=getComputedStyle(n);
      if(cs.display==='none') n.style.setProperty('display',n.tagName==='A'||n.classList.contains('nolg-wrap')?'inline-flex':'block','important');
      if(cs.visibility==='hidden') n.style.setProperty('visibility','visible','important');
      if(parseFloat(cs.opacity)<0.05) n.style.setProperty('opacity','1','important');
    }
  }
  function ensureOne(box, img){
    if(box.closest('[hidden]') && box.id!=='chat-drawer' && !box.closest('#chat-drawer')) unhide(box);
    if(!img) return;
    if(!/\/logo-seal(-small)?\.svg/.test(img.getAttribute('src')||'')) img.setAttribute('src','/logo-seal.svg?v=2');
    if(img.getAttribute('alt')!=='Novus Ordo Agentum') img.setAttribute('alt','Novus Ordo Agentum');
    var g3 = img.parentElement && img.parentElement.querySelector('.nolg[data-nolg]');
    var g3ok = g3 && !g3.hidden && g3.querySelector('.nolg-pyr') && shown(g3);
    // P0 16.11: 3D-печать готова — снять прежний принудительный показ заглушки (иначе две печати подряд)
    if(g3ok && img.style.getPropertyPriority('display')==='important'){ ['display','visibility','opacity','width','height','position','clip-path','filter'].forEach(function(p){ img.style.removeProperty(p); }); img.style.display='none'; return; }
    // шторка ещё не отрисована (анимация/скрыта предком) — не решать по нулевым размерам
    var dr=box.closest('#chat-drawer'); if(dr){ var rr=dr.getBoundingClientRect(); if(rr.width<MIN||rr.height<MIN) return; }
    if(!shown(img) && !g3ok){
      if(g3 && g3.querySelector('.nolg-pyr')) g3.hidden=false;
      if(!(g3 && shown(g3))) forceImg(img);
      fixAncestors(img);
    }
  }
  function ensure(){
    var top=document.querySelector('header.topbar');
    if(top){
      var home=top.querySelector('#platform-logo-home');
      if(!home||!home.querySelector('img')){ if(home) home.remove(); var menu=top.querySelector('#topbar-menu'); var t=document.createElement('div'); t.innerHTML=HOME; menu?menu.after(t.firstChild):top.prepend(t.firstChild); home=top.querySelector('#platform-logo-home'); }
      ensureOne(home, home.querySelector('img'));
    }
    var dh=document.querySelector('#chat-drawer .chat-drawer-heading');
    if(dh){
      var wrap=dh.querySelector('.nolg-wrap');
      if(!wrap||!wrap.querySelector('img')){ if(wrap) wrap.remove(); var d=document.createElement('div'); d.innerHTML=DRAWER; dh.prepend(d.firstChild); wrap=dh.querySelector('.nolg-wrap'); }
      // P0 16.11: подпись главы отдела (модуль departments) в шапке меню не нужна — там имя текущего агента
      var b3=wrap.querySelector('[data-nolg]'); if(b3 && b3.dataset.depCaption!=='off') b3.dataset.depCaption='off';
      dh.querySelectorAll('.noa-dep-eye').forEach(function(c){ c.remove(); });
      var drawer=document.getElementById('chat-drawer');
      if(drawer && !drawer.hidden) ensureOne(wrap, wrap.querySelector('img'));
      else { var di=wrap.querySelector('img'); if(di && !/\/logo-seal/.test(di.getAttribute('src')||'')) di.setAttribute('src','/logo-seal.svg?v=2'); }
    }
  }
  async function sha(buf){ var h=await crypto.subtle.digest('SHA-256',buf); return Array.prototype.map.call(new Uint8Array(h),function(b){return ('0'+b.toString(16)).slice(-2);}).join(''); }
  async function verifyFiles(){
    if(!(window.crypto&&crypto.subtle)) return;
    try{
      var r=await fetch('/api/logo-guard',{cache:'no-store'}); if(!r.ok) return; refs=(await r.json()).files||{};
      for(var i=0;i<FILES.length;i++){
        var want=refs[FILES[i]]; if(!want) continue;
        var f=await fetch('/'+FILES[i]+'?g='+Date.now(),{cache:'no-store'}); if(!f.ok) continue;
        if(await sha(await f.arrayBuffer())!==want){ await fetch('/api/logo-guard',{cache:'no-store'}); document.querySelectorAll('img[src*="'+FILES[i]+'"],link[href*="'+FILES[i]+'"]').forEach(function(n){ var a=n.tagName==='LINK'?'href':'src'; n.setAttribute(a,'/'+FILES[i]+'?v=2&r='+Date.now()); }); }
      }
    }catch(e){}
  }
  function run(){ if(busy) return; busy=true; try{ ensure(); }finally{ busy=false; } }
  function start(){
    run(); verifyFiles();
    var timer=null; new MutationObserver(function(){ clearTimeout(timer); timer=setTimeout(run,120); }).observe(document.documentElement,{subtree:true,childList:true,attributes:true,attributeFilter:['style','class','hidden','src']});
    setInterval(run,3000); setInterval(verifyFiles,300000);
    window.addEventListener('load',function(){ setTimeout(run,600); });
  }
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',start); else start();
})();
