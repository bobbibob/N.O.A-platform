// --- SVG фрагменты из нашей печати (brand/logo-seal.svg) ---
// Грань пирамиды = треугольник-сеть + узлы (как на печати)
const FACE = `<svg viewBox="0 0 100 100">
  <g stroke="#7cc49a" stroke-width="1.6" fill="none" vector-effect="non-scaling-stroke">
    <path d="M50 26 L71 66 H29Z"/>
    <line x1="39.5" y1="46" x2="60.5" y2="46"/>
    <line x1="39.5" y1="46" x2="50" y2="66"/>
    <line x1="60.5" y1="46" x2="50" y2="66"/>
  </g>
  <g fill="#1b2420" stroke="#7cc49a" stroke-width="1.6">
    <circle cx="50" cy="26" r="3"/><circle cx="29" cy="66" r="3"/><circle cx="71" cy="66" r="3"/>
    <circle cx="39.5" cy="46" r="2.4"/><circle cx="60.5" cy="46" r="2.4"/><circle cx="50" cy="66" r="2.4"/>
  </g></svg>`;
// Око (из печати), по плоскости в центре
const EYE = `<svg viewBox="0 0 100 100"><g transform="translate(0,-4)">
  <path d="M43 54 Q50 49 57 54 Q50 59 43 54Z" fill="#7cc49a"/>
  <circle cx="50" cy="54" r="1.8" fill="#1b2420"/></g></svg>`;
// Рамка печати: кольца + NOVUS ORDO / AGENTUM + MMXXVI (без треугольника и ока — они в 3D)
const FRAME = `<svg viewBox="0 0 100 100" width="100%" height="100%">
  <circle cx="50" cy="50" r="48" fill="#1b2420"/>
  <circle cx="50" cy="50" r="47" fill="none" stroke="#7cc49a" stroke-width="2"/>
  <circle cx="50" cy="50" r="44" fill="none" stroke="#7cc49a" stroke-width="1"/>
  <circle cx="50" cy="50" r="31" fill="none" stroke="#7cc49a" stroke-width="1"/>
  <defs><path id="t3" d="M14 50 a36 36 0 0 1 72 0"/><path id="b3" d="M16.5 50 a33.5 33.5 0 0 0 67 0"/></defs>
  <text font-family="Montserrat,Arial,sans-serif" font-weight="800" font-size="7.5" letter-spacing="2.5" fill="#7cc49a"><textPath href="#t3" startOffset="50%" text-anchor="middle">NOVUS ORDO</textPath></text>
  <text font-family="Montserrat,Arial,sans-serif" font-weight="800" font-size="7.5" letter-spacing="2.5" fill="#7cc49a" dy="5.4"><textPath href="#b3" startOffset="50%" text-anchor="middle">AGENTUM</textPath></text>
  <g fill="#7cc49a"><circle cx="14.5" cy="50" r="1.3"/><circle cx="85.5" cy="50" r="1.3"/></g>
  <text font-family="Montserrat,Arial,sans-serif" x="50" y="76" font-weight="700" font-size="5" letter-spacing="1" fill="#7cc49a" text-anchor="middle">MMXXVI</text></svg>`;

document.querySelectorAll('.face').forEach(f=> f.innerHTML = FACE);
document.querySelectorAll('.eye').forEach(e=> e.innerHTML = `<div class="front">${EYE}</div><div class="back">${EYE}</div>`);
document.querySelectorAll('.frame').forEach(fr=> fr.innerHTML = FRAME);

// --- Перетаскивание: крутить пирамиду мышью/пальцем ---
document.querySelectorAll('[data-pyr]').forEach(pyr=>{
  let dragging=false, startX=0, ry=0, base=0;
  const onDown=(x)=>{ dragging=true; startX=x; base=ry; pyr.classList.add('dragging','paused'); };
  const onMove=(x)=>{ if(!dragging)return; ry=base+(x-startX)*0.6; pyr.style.transform=`rotateY(${ry}deg)`; };
  const onUp=()=>{ dragging=false; pyr.classList.remove('dragging'); };
  pyr.addEventListener('mousedown',e=>onDown(e.clientX));
  window.addEventListener('mousemove',e=>onMove(e.clientX));
  window.addEventListener('mouseup',onUp);
  pyr.addEventListener('touchstart',e=>onDown(e.touches[0].clientX),{passive:true});
  window.addEventListener('touchmove',e=>onMove(e.touches[0].clientX),{passive:true});
  window.addEventListener('touchend',onUp);
});

document.getElementById('toggle').onclick=()=>document.querySelectorAll('[data-pyr]').forEach(p=>p.classList.toggle('paused'));
document.getElementById('reset').onclick=()=>document.querySelectorAll('[data-pyr]').forEach(p=>{p.classList.remove('paused');p.style.transform='';});
