(() => {
  const drawer = document.querySelector('#vps-drawer');
  const status = document.querySelector('#vps-status'); const samples = []; let busy = false;
  const bytes = n => n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(2)} ГБ` : `${(n / 1024 ** 2).toFixed(1)} МБ`;
  const pct = n => n === null ? 'Измеряю…' : `${n.toFixed(1)}%`;
  function metric(title, value, ratio) {
    const card = document.createElement('article'); card.className = 'vps-metric';
    const label = document.createElement('h3'); label.textContent = title; const text = document.createElement('p'); text.textContent = value;
    card.append(label, text); if (ratio !== null) { const bar = document.createElement('progress'); bar.max = 100; bar.value = ratio; bar.setAttribute('aria-label', title); card.append(bar); } return card;
  }
  function graph(selector, key) {
    const svg = document.querySelector(selector); svg.replaceChildren();
    const valid = samples.filter(item => item[key] !== null); if (!valid.length) return;
    const end = Date.now(), start = end - 300_000;
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
    line.setAttribute('points', valid.map(item => `${Math.max(0, (item.at - start) / 300_000 * 300).toFixed(1)},${(78 - item[key] / 100 * 76).toFixed(1)}`).join(' '));
    line.setAttribute('fill', 'none'); line.setAttribute('stroke', '#54753d'); line.setAttribute('stroke-width', '2'); svg.append(line);
  }
  async function refresh() {
    if (busy || drawer.hidden || document.hidden) return; busy = true;
    try {
      const response = await fetch('/api/vps'); const data = await response.json(); if (!response.ok) throw new Error(data.error || 'Нет связи');
      const m = data.memory, d = data.disk, ramPercent = 100 * m.used_bytes / m.total_bytes;
      document.querySelector('#vps-system').textContent = `${data.system.hostname} · ${data.system.cpu_model} · ${data.system.logical_cores} ядер · ${data.system.platform} ${data.system.kernel} · работает ${(data.system.uptime_seconds / 86400).toFixed(1)} дней`;
      document.querySelector('#vps-metrics').replaceChildren(metric('CPU', pct(data.cpu.percent), data.cpu.percent), metric('ОЗУ', `${bytes(m.used_bytes)} / ${bytes(m.total_bytes)}`, ramPercent), metric('Swap', m.swap_total_bytes ? `${bytes(m.swap_used_bytes)} / ${bytes(m.swap_total_bytes)}` : 'Не настроен', m.swap_total_bytes ? 100 * m.swap_used_bytes / m.swap_total_bytes : null), metric('Диск VPS', `${bytes(d.used_bytes)} / ${bytes(d.total_bytes)} · доступно ${bytes(d.available_bytes)}`, 100 * d.used_bytes / d.total_bytes));
      status.textContent = `Обновлено ${new Date(data.sampled_at).toLocaleTimeString('ru-RU', { timeZone: globalThis.NOA_TZ })} · обновление каждые 5 секунд · процессов ${data.process_count} · Load 1/5/15 мин: ${data.cpu.load_average.map(n => n.toFixed(2)).join(' / ')}`;
      const at = new Date(data.sampled_at).getTime(); if (samples.at(-1)?.at !== at) samples.push({ at, cpu: data.cpu.percent, memory: ramPercent }); while (samples.length && samples[0].at < Date.now() - 300_000) samples.shift();
      graph('#vps-cpu-graph', 'cpu'); graph('#vps-memory-graph', 'memory');
      document.querySelector('#vps-cores').replaceChildren(...data.cpu.cores.map(core => metric(core.id, pct(core.percent), core.percent)));
      document.querySelector('#vps-processes').replaceChildren(...data.processes.map(task => {
        const row = document.createElement('tr'); for (const value of [task.pid, task.name, pct(task.cpu_percent), bytes(task.memory_bytes), ({ R: 'Работает', S: 'Ожидает', D: 'Ожидает I/O', Z: 'Завершён', T: 'Приостановлен', I: 'Простаивает' })[task.state] || task.state]) { const cell = document.createElement('td'); cell.textContent = value; row.append(cell); } return row;
      }));
    } catch (error) { status.textContent = `${error.message} Последние показатели могут быть устаревшими.`; }
    finally { busy = false; }
  }
  document.querySelector('#vps-refresh').addEventListener('click', refresh); document.addEventListener('visibilitychange', refresh);
  document.addEventListener('noa-vps-open', refresh);
  document.addEventListener('noa-auth', event => { if (event.detail.authenticated) refresh(); }); setInterval(refresh, 5000);
})();
