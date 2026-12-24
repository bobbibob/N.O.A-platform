(() => {
  const root = document.documentElement;
  const KEY = 'noa-theme-variant';
  const MODE_KEY = 'noa-theme-mode';
  const VARIANTS = ['matrix', 'geo', 'brazilpasport'];
  const norm = value => VARIANTS.includes(value) ? value : 'matrix';
  const readVariant = () => { try { return norm(localStorage.getItem(KEY)); } catch { return 'matrix'; } };
  const readMode = () => { try { return localStorage.getItem(MODE_KEY) !== 'light'; } catch { return true; } };
  const modeFor = variant => variant === 'matrix' ? (window.noaPageTheme?.get() !== 'light') : readMode();

  // Темы geo/brazilpasport — CSS модуля platform-themes подключён статически в <head> (#5, без мелькания).
  // Если модуль выключен на сервере, файл отдаёт 404 и link.sheet остаётся null — так и отличаем «включён/выключен».
  const themesLoaded = () => Array.from(document.querySelectorAll('link[data-module="platform-themes"]')).some(l => l.sheet);
  const EXTRA = ['geo', 'brazilpasport'];
  function syncOptions(select) {
    const ok = themesLoaded();
    for (const o of select.options) if (EXTRA.includes(o.value)) o.disabled = !ok;
  }

  function apply(variant, dark) {
    root.dataset.theme = variant;
    root.dataset.mode = dark ? 'dark' : 'light';
    if (variant === 'matrix') window.noaPageTheme?.set(dark ? 'matrix' : 'light');
    else root.dataset.pageTheme = variant;
    window.noaVisualSkin?.set(variant === 'brazilpasport' ? 'brazilpasport' : 'default');
  }

  function init() {
    const select = document.getElementById('theme-variant-select');
    const toggle = document.getElementById('theme-mode-toggle');
    if (!select || !toggle) return;
    let variant = readVariant();
    let wanted = variant;   // выбор пользователя; variant может временно отличаться, пока модуль тем не загружен
    select.value = variant;
    toggle.checked = modeFor(variant);
    apply(variant, toggle.checked);
    syncOptions(select);
    select.addEventListener('focus', () => syncOptions(select));
    select.addEventListener('mousedown', () => syncOptions(select));
    // CSS темы теперь статически в <head> (#5) — грузится параллельно, без видимого окна ожидания.
    // Откат на «Матрицу» больше не нужен: только возврат к wanted, если apply() на старте обогнал загрузку CSS.
    const guardVariant = () => {
      syncOptions(select);
      if (themesLoaded() && variant !== wanted) {
        variant = wanted; select.value = wanted; toggle.checked = modeFor(wanted); apply(wanted, toggle.checked);
      }
    };
    setTimeout(guardVariant, 6000);
    setInterval(guardVariant, 5000);
    select.addEventListener('change', () => {
      variant = norm(select.value);
      wanted = variant;
      try { localStorage.setItem(KEY, variant); } catch {}
      toggle.checked = modeFor(variant);
      apply(variant, toggle.checked);
    });
    toggle.addEventListener('change', () => {
      if (variant !== 'matrix') { try { localStorage.setItem(MODE_KEY, toggle.checked ? 'dark' : 'light'); } catch {} }
      apply(variant, toggle.checked);
    });
    new MutationObserver(() => { if (variant === 'matrix') toggle.checked = root.dataset.pageTheme !== 'light'; })
      .observe(root, { attributes: true, attributeFilter: ['data-page-theme'] });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
