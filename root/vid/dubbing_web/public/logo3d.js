/* Живой 3D-логотип «Novus Ordo Agentum». Строится из нашей печати (brand/logo-seal.svg).
   Решение владельца 6–8 окт 2026: печать как сейчас, пирамида обязательна и вращается,
   две пирамиды в разные стороны замирают на своих местах, око с обеих сторон, анимация везде.
   Логотип не прячется: статичный <img> печати остаётся запасным слоем (reduced-motion / без JS). */
(function(){
  // Грань пирамиды = треугольник-сеть + узлы (как на печати)
  var FACE='<svg viewBox="0 0 100 100">'
    +'<g stroke="#7cc49a" stroke-width="1.6" fill="none" vector-effect="non-scaling-stroke">'
    +'<path d="M50 26 L71 66 H29Z"/><line x1="39.5" y1="46" x2="60.5" y2="46"/>'
    +'<line x1="39.5" y1="46" x2="50" y2="66"/><line x1="60.5" y1="46" x2="50" y2="66"/></g>'
    +'<g fill="#1b2420" stroke="#7cc49a" stroke-width="1.6">'
    +'<circle cx="50" cy="26" r="3"/><circle cx="29" cy="66" r="3"/><circle cx="71" cy="66" r="3"/>'
    +'<circle cx="39.5" cy="46" r="2.4"/><circle cx="60.5" cy="46" r="2.4"/><circle cx="50" cy="66" r="2.4"/></g></svg>';
  // Око (из печати)
  var EYE='<svg viewBox="0 0 100 100"><g>'
    +'<path d="M43 54 Q50 49 57 54 Q50 59 43 54Z" fill="#7cc49a"/>'
    +'<circle cx="50" cy="54" r="1.8" fill="#1b2420"/></g></svg>';
  // Рамка печати: кольца + NOVUS ORDO / AGENTUM + MMXXVI (треугольник и око — в 3D)
  var FRAME='<svg viewBox="0 0 100 100" width="100%" height="100%">'
        +'<circle cx="50" cy="50" r="47" fill="none" stroke="#7cc49a" stroke-width="2"/>'
    +'<circle cx="50" cy="50" r="44" fill="none" stroke="#7cc49a" stroke-width="1"/>'
    +'<circle cx="50" cy="50" r="31" fill="none" stroke="#7cc49a" stroke-width="1"/>'
    +'<defs><path id="nolgT" d="M14 50 a36 36 0 0 1 72 0"/><path id="nolgB" d="M16.5 50 a33.5 33.5 0 0 0 67 0"/></defs>'
    +'<text font-family="Montserrat,Arial,sans-serif" font-weight="800" font-size="7.5" letter-spacing="2.5" fill="#7cc49a"><textPath href="#nolgT" startOffset="50%" text-anchor="middle">NOVUS ORDO</textPath></text>'
    +'<text font-family="Montserrat,Arial,sans-serif" font-weight="800" font-size="7.5" letter-spacing="2.5" fill="#7cc49a" dy="5.4"><textPath href="#nolgB" startOffset="50%" text-anchor="middle">AGENTUM</textPath></text>'
    +'<g fill="#7cc49a"><circle cx="14.5" cy="50" r="1.3"/><circle cx="85.5" cy="50" r="1.3"/></g>'
    +'<text font-family="Montserrat,Arial,sans-serif" x="50" y="76" font-weight="700" font-size="5" letter-spacing="1" fill="#7cc49a" text-anchor="middle">MMXXVI</text></svg>';
  var face3='<div class="nolg-face nolg-f0"></div><div class="nolg-face nolg-f1"></div><div class="nolg-face nolg-f2"></div>';
  // Две отдельные пирамиды бок о бок, каждая вращается вокруг своей вертикальной оси (не вложены, не соосны)
  var INNER='<div class="nolg-scene"><div class="nolg-lift"><div class="nolg-pyr" data-nolg-pyr>'
    +'<div class="nolg-pp nolg-ppl"><div class="nolg-spin-out">'+face3+'</div><div class="nolg-eye"></div></div>'
    +'<div class="nolg-pp nolg-ppr"><div class="nolg-spin-in">'+face3+'</div><div class="nolg-eye"></div></div>'
    +'</div></div></div><div class="nolg-frame"></div><div class="nolg-glint"></div>';

  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function build(badge){
    badge.innerHTML = INNER;
    badge.querySelectorAll('.nolg-face').forEach(function(f){ f.innerHTML = FACE; });
    badge.querySelectorAll('.nolg-eye').forEach(function(e){ e.innerHTML = '<div class="nolg-front">'+EYE+'</div><div class="nolg-back">'+EYE+'</div>'; });
    badge.querySelectorAll('.nolg-frame').forEach(function(fr){ fr.innerHTML = FRAME; });

    if (reduce) { badge.style.display = 'none'; return; } // держим статичную печать (img); инлайн-стиль, т.к. [hidden] проигрывает каскаду .nolg по порядку <link>

    badge.hidden = false;
    var link = badge.closest('a') || badge.parentElement;
    var img = link && link.querySelector('img.platform-logo, img.nolg-fallback');
    if (img) img.style.display = 'none';

    var pyr = badge.querySelector('[data-nolg-pyr]');
    if (!pyr) return;
    var dragging=false, moved=false, startX=0, ry=0, base=0;
    function down(x){ dragging=true; moved=false; startX=x; base=ry; pyr.classList.add('nolg-dragging','nolg-paused'); }
    function move(x){ if(!dragging) return; if(Math.abs(x-startX)>3) moved=true; ry=base+(x-startX)*0.8; pyr.style.transform='rotateY('+ry+'deg)'; }
    function up(){ dragging=false; pyr.classList.remove('nolg-dragging'); }
    pyr.addEventListener('mousedown', function(e){ e.preventDefault(); down(e.clientX); });
    window.addEventListener('mousemove', function(e){ move(e.clientX); });
    window.addEventListener('mouseup', up);
    pyr.addEventListener('touchstart', function(e){ down(e.touches[0].clientX); }, {passive:true});
    window.addEventListener('touchmove', function(e){ move(e.touches[0].clientX); }, {passive:true});
    window.addEventListener('touchend', up);
    // перетащили логотип-ссылку — не переходить по клику
    if (link && link.tagName === 'A') link.addEventListener('click', function(e){ if(moved){ e.preventDefault(); moved=false; } });
  }

  function init(){ document.querySelectorAll('[data-nolg]').forEach(build); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
