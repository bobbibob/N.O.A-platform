/* Поворот «ока с пирамидой» к сети выбранного проекта (поручение владельца #25, п.3).
   Логотип не меняется: анимируется только наклон сцены .nolg-lift вокруг оси Y (WAAPI), печать/кольца/текст на месте.
   Хуки: localStorage['selectedProject'], radio[name=project] (change), window.noaApplyProject, событие 'storage'.
   Наружу: window.NOAProjectTurn.{current,dir}, событие document 'noa:project-turn' {from,to,dir} — для agents.js / agents-map3d.js.
   prefers-reduced-motion: анимации нет, шлётся только событие. */
(function(){
  function order(){ return typeof window.NOADepartments?.order === "function" ? window.NOADepartments.order() : []; } // индекс 0 — слева, 1 — справа (как в селекторе глаза)
  var YAW = 14;       // постоянный «взгляд» в сторону своей сети, градусы
  var SWING = 34;     // размах при повороте, градусы
  var DUR = 1100;     // мс
  var mq = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');
  function reduced(){ return !!(mq && mq.matches); }
  function proj(){ try { return localStorage.getItem('selectedProject') || order()[0] || 'default'; } catch (e) { return 'default'; } }
  function dirOf(p){ var i = order().indexOf(p); return i < 0 ? 0 : (i === 0 ? -1 : 1); }

  var cur = null;
  function lifts(){ return document.querySelectorAll('.nolg .nolg-lift'); }

  function rest(lift, d){ lift.style.transform = d ? 'rotateY(' + (d * YAW) + 'deg)' : ''; }

  function turn(to, animate){
    var from = cur; cur = to;
    var d = dirOf(to), df = from == null ? 0 : dirOf(from);
    lifts().forEach(function(lift){
      if (lift._noaTurn) { try { lift._noaTurn.cancel(); } catch (e) {} lift._noaTurn = null; }
      if (!animate || reduced() || !lift.animate || df === d) { rest(lift, d); return; }
      var a0 = df * YAW, a1 = d * (YAW + SWING), a2 = d * YAW;
      var an = lift.animate([
        { transform: 'rotateY(' + a0 + 'deg)', offset: 0 },
        { transform: 'rotateY(' + a1 + 'deg)', offset: 0.55, easing: 'cubic-bezier(.3,0,.2,1)' },
        { transform: 'rotateY(' + a2 + 'deg)', offset: 1 }
      ], { duration: DUR, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'none' });
      rest(lift, d);                      // итоговое положение держится стилем после анимации
      lift._noaTurn = an;
      an.onfinish = an.oncancel = function(){ lift._noaTurn = null; };
    });
    if (animate && from !== to) {
      try { document.dispatchEvent(new CustomEvent('noa:project-turn', { detail: { from: from, to: to, dir: d } })); } catch (e) {}
    }
  }

  function sync(animate, p){ p = p || proj(); if (p !== cur) turn(p, animate); }

  function init(){
    sync(false);
    document.addEventListener('change', function(e){
      var t = e.target; if (t && t.name === 'project' && t.checked) sync(true, t.value);
    }, true);
    window.addEventListener('storage', function(e){ if (e.key === 'selectedProject') sync(true); });
    var ap = window.noaApplyProject;
    if (typeof ap === 'function' && !ap._noaWrapped) {
      var w = function(){ var r = ap.apply(this, arguments); sync(true); return r; };
      w._noaWrapped = true; window.noaApplyProject = w;
    }
    // логотип строится logo3d.js позже/в других местах (оверлей, шторка): подхватываем новые бейджи
    if (window.MutationObserver) new MutationObserver(function(){ lifts().forEach(function(l){ if (!l._noaInit) { l._noaInit = 1; rest(l, dirOf(cur)); } }); })
      .observe(document.body, { childList: true, subtree: true });
  }
  window.NOAProjectTurn = { get current(){ return cur; }, dir: function(){ return dirOf(cur); }, set: function(p){ try { localStorage.setItem('selectedProject', p); } catch (e) {} sync(true); } };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
