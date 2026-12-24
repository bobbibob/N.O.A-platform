// Тема платформы для страниц модулей (решение владельца 20.10.2026): по умолчанию страница наследует палитру сайта,
// собственные цвета модуля побеждают (тема лежит в @layer — любые неслойные стили модуля сильнее независимо от специфичности).
// Печать «Novus Ordo Agentum» не затрагивается. Отключить для страницы: <html data-noa-theme="off">.
export const THEME_CSS = `@layer noa-theme{
html{color-scheme:light dark}
body{margin:0;background:var(--paper,#f7f7f7);color:var(--ink,#202d29);font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans",sans-serif}
a{color:var(--green,#007d61)}
h1,h2,h3,h4{color:var(--ink,#202d29)}
hr{border:0;border-top:1px solid var(--line,#ddd)}
input,select,textarea,button{box-sizing:border-box}
input,select,textarea{background:var(--surface,#fff);color:var(--ink,#202d29);border:1px solid var(--line,#ccc);border-radius:8px;padding:6px 10px;font:inherit}
::placeholder{color:var(--muted,#888)}
button{background:var(--green,#007d61);color:var(--accent-ink,#fff);border:0;border-radius:8px;padding:7px 14px;font:inherit;cursor:pointer}
button:disabled{opacity:.5;cursor:default}
code,pre{background:var(--surface,#eee);border-radius:6px}
input:focus-visible,select:focus-visible,textarea:focus-visible,button:focus-visible{outline:2px solid var(--green,#007d61);outline-offset:1px}
input:disabled,select:disabled,textarea:disabled{opacity:.6}
select{appearance:none;-webkit-appearance:none;padding-right:30px;cursor:pointer;background-image:linear-gradient(45deg,transparent 50%,var(--muted,#888) 50%),linear-gradient(135deg,var(--muted,#888) 50%,transparent 50%);background-position:calc(100% - 17px) 55%,calc(100% - 12px) 55%;background-size:5px 5px;background-repeat:no-repeat}
select option{background:var(--surface,#fff);color:var(--ink,#202d29)}
input[type=file]{padding:4px;max-width:100%}
input[type=file]::file-selector-button{font:inherit;cursor:pointer;margin-right:10px;padding:6px 12px;border:0;border-radius:6px;background:var(--green,#007d61);color:var(--accent-ink,#fff)}
button:hover:not(:disabled),input[type=file]::file-selector-button:hover{filter:brightness(1.1)}
button.secondary,button.ghost{background:transparent;color:var(--ink,#202d29);border:1px solid var(--line,#ccc)}
progress{accent-color:var(--green,#007d61);height:10px;border-radius:6px}
.noa-card{background:var(--surface,#fff);border:1px solid var(--line,#ddd);border-radius:12px;padding:.9rem 1rem;margin:0 0 1rem}
}
`;
export const THEME_JS = `(()=>{const r=document.documentElement;if(r.dataset.noaTheme==='off')return;
// Прямая ссылка на страницу модуля вне iframe (закладка, адрес) → окно-оверлей на главной (#130, владелец: «всплывающее окно»).
try{if(window.top===window&&!/[?&](embed|noa-nowin)=1/.test(location.search)&&/\\.html$/.test(location.pathname)&&!/^\\/modules\\//.test(location.pathname)){location.replace('/?noa-window='+encodeURIComponent(location.pathname+location.search)+'&t='+encodeURIComponent(document.title||''));return}}catch{}
const rd=k=>{try{return JSON.parse(localStorage.getItem(k)||'null')}catch{return null}};
const ok=v=>/^#[0-9a-f]{6}$/i.test(v||'');
const lum=h=>{const c=h.slice(1).match(/../g).map(v=>parseInt(v,16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);return c[0]*.2126+c[1]*.7152+c[2]*.0722};
const fg=h=>lum(h)>.179?'#000000':'#ffffff';
const KEYS=['paper','ink','green','accent-ink','surface','muted','line','soft','ok','warn','bad'];
function fromParent(){try{const pr=window.parent;if(!pr||pr===window)return false;const d=pr.document.documentElement,cs=pr.getComputedStyle(d);let n=0;
for(const k of KEYS){const v=cs.getPropertyValue('--'+k).trim();if(v){r.style.setProperty('--'+k,v);n++}}
if(!n)return false;const p=cs.getPropertyValue('--paper').trim();const m=/^#([0-9a-f]{6})$/i.exec(p);r.style.colorScheme=m&&lum('#'+m[1])>.179?'light':(m?'dark':cs.colorScheme||'light dark');return true}catch{return false}}
function apply(){if(fromParent())return;let pt='matrix';try{pt=localStorage.getItem('noa-page-theme')||'matrix'}catch{}
const saved=rd('alina-appearance-v1')||{};
let bg,ac;
if(pt==='lightmatrix'){bg='#eef5f0';ac='#1f6b45'}
else if(pt==='light'){const s=saved.light||{};bg=ok(s.background)?s.background:'#f7f7f7';ac=ok(s.accent)?s.accent:'#007d61'}
else{const s=saved.matrix||{};bg=ok(s.background)?s.background:'#010703';ac=ok(s.accent)?s.accent:'#7cc49a'}
const dark=lum(bg)<=.179,t=dark?255:0;
const mix=(h,a)=>'#'+h.slice(1).match(/../g).map(v=>Math.round(parseInt(v,16)*(1-a)+t*a).toString(16).padStart(2,'0')).join('');
const vars={paper:bg,ink:fg(bg),green:ac,'accent-ink':fg(ac),surface:mix(bg,.06),muted:mix(bg,.72),line:mix(bg,.22),
  ok:dark?'#3fb950':'#1f7a3a',warn:dark?'#d29922':'#9a6700',bad:dark?'#f85149':'#c0392b'};
for(const k in vars)r.style.setProperty('--'+k,vars[k]);r.style.colorScheme=dark?'dark':'light'}
apply();addEventListener('storage',apply);
try{const pd=window.parent&&window.parent!==window?window.parent.document.documentElement:null;if(pd){new MutationObserver(()=>setTimeout(apply,30)).observe(pd,{attributes:true,attributeFilter:['data-theme','data-page-theme','class','style']})}}catch{}})();`;
export const THEME_TAGS = '<link rel="stylesheet" href="/modules-theme.css"><script src="/modules-theme.js"></script>';
export const withTheme = html => { const s = String(html); if (/data-noa-theme=["']off["']/.test(s)) return s; const m = /<head[^>]*>/i.exec(s); return m ? s.slice(0, m.index + m[0].length) + THEME_TAGS + s.slice(m.index + m[0].length) : THEME_TAGS + s; };
