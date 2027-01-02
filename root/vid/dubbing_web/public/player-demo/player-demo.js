document.getElementById('card').addEventListener('click', () => NoaVideoPlayer.open({ title: 'DEMO — Тестовое видео', video: 'original.mp4', tracks: [{ id: 'ru', label: 'Русский — Россия', url: 'ru.mp3' }, { id: 'en', label: 'English — USA', url: 'en.mp3' }], track: 'ru' }));
if (location.hash === '#open') document.getElementById('card').click();
