// 12.11 (разработчик, P3 Ревизора «topbar 420»): на узком экране кнопки шапки уходят за правый край без подсказки.
// Прилипшая «›» в конце шапки видна, только пока справа есть скрытые кнопки; по нажатию шапка прокручивается.
(() => {
  const bar = document.querySelector('header.topbar');
  if (!bar) return;
  const more = document.createElement('button');
  more.type = 'button';
  more.className = 'topbar-button topbar-more';
  more.setAttribute('aria-label', 'Ещё кнопки справа');
  more.title = 'Ещё кнопки';
  more.textContent = '›';
  more.hidden = true;
  const update = () => {
    more.hidden = bar.scrollWidth - bar.clientWidth - bar.scrollLeft <= 4 + (more.hidden ? 0 : more.offsetWidth);
  };
  more.addEventListener('click', () => bar.scrollBy({ left: Math.max(120, bar.clientWidth * 0.7), behavior: 'smooth' }));
  // Модули дописывают свои кнопки в шапку позже — «›» держим последней.
  new MutationObserver(() => {
    if (bar.lastElementChild !== more) bar.appendChild(more);
    update();
  }).observe(bar, { childList: true });
  bar.appendChild(more);
  bar.addEventListener('scroll', update, { passive: true });
  addEventListener('resize', update);
  if ('ResizeObserver' in window) new ResizeObserver(update).observe(bar);
  update();
})();
