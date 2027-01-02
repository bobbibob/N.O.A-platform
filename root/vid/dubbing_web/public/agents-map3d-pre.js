// Ранний старт запросов карты: идут параллельно с загрузкой CSS/JS, agents-map3d.js забирает готовый промис.
window.__MAP3D_PRE = Promise.all(['/api/chat/sessions', '/api/tasks'].map(u => fetch(u).then(r => r.ok ? r.json() : {}).catch(() => ({}))));
