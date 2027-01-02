// Темы «Гео»/«Brasil passport»/«Око сети» — модуль platform-themes (каталог). Здесь только ранние атрибуты
// из localStorage, чтобы выбранная тема применилась без вспышки сразу, как загрузится CSS модуля.
// Вынесено из инлайн-скрипта index.html под CSP script-src 'self' (без 'unsafe-inline').
(()=>{try{const r=document.documentElement,l=localStorage,v=l.getItem('noa-theme-variant');
  if(v==='geo'||v==='brazilpasport'){r.dataset.theme=v;r.dataset.pageTheme=v;r.dataset.mode=l.getItem('noa-theme-mode')==='light'?'light':'dark';}
  r.dataset.visualSkin=v==='brazilpasport'?'brazilpasport':'default';}catch{}})();
