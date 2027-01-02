// Visual skin «brazilpasport» (#102, task-board #70, owner) — a separate, additive skin, independent from
// the page-wide «Матрица» theme (#66, matrix-page.js) and from the light/dark appearance palette (drawers.js).
// Never touches .hero/.hero-agents or the Novus Ordo Agentum logo markup — see brazilpasport-theme.css.
// Loaded synchronously in <head> (like matrix-page.js) so the chosen skin applies before first paint.
(() => {
  const KEY = 'noa-visual-skin', root = document.documentElement;
  const SKINS = ['default', 'brazilpasport'];
  const norm = value => SKINS.includes(value) ? value : 'default';
  const read = () => { try { return norm(localStorage.getItem(KEY)); } catch { return 'default'; } };
  function setSkin(value) {
    root.dataset.visualSkin = norm(value);
    try { localStorage.setItem(KEY, root.dataset.visualSkin); } catch {}
    const select = document.querySelector('#visual-skin-select');
    if (select) select.value = root.dataset.visualSkin;
  }
  setSkin(read());
  document.addEventListener('DOMContentLoaded', () => {
    document.querySelector('#visual-skin-select')?.addEventListener('change', event => setSkin(event.target.value));
  });
  window.noaVisualSkin = { set: setSkin, get: () => root.dataset.visualSkin };
})();
