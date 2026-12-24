const $ = id => document.getElementById(id);
async function refresh() {
  chrome.runtime.sendMessage({ type: 'status' }, async r => {
    const base = r && r.base;
    let ok = false;
    try { const j = await (await fetch(base + '/api/browser-bridge/status', { cache: 'no-store' })).json(); ok = !!j.connected; } catch {}
    $('dot').className = 'dot ' + (ok ? 'ok' : 'bad');
    $('s').textContent = ok ? 'Мост: подключён' : 'Мост: нет связи';
  });
  chrome.runtime.sendMessage({ type: 'popupState' }, r => { if (r) $('on').checked = !r.paused; });
}
$('on').onchange = e => chrome.runtime.sendMessage({ type: 'setPaused', paused: !e.target.checked }, refresh);
refresh(); setInterval(refresh, 3000);
