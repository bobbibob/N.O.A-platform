// geo#77: /api/geo/scene (погода+город по координатам/tz, кэш 30 мин) и /api/geo/photo
// (дисковый кэш, лимит GEO_PHOTO_DAILY в сутки). Портировано из эталона Техника, адаптировано
// под createImageGenerator() из ../cf-image.mjs вместо прямого Cloudflare-клиента.
import fs from 'node:fs';
import path from 'node:path';
import { nearestCity, cityByTz, CITY_BY_ID } from './geo-cities.mjs';

const WEATHER_TTL = 30 * 60 * 1000;
const PHOTO_TTL = 30 * 864e5;
const DAYPARTS = ['day', 'night'];
const DAILY = +process.env.GEO_PHOTO_DAILY || 20;

// WMO weather codes (open-meteo current.weather_code): https://open-meteo.com/en/docs
export function weatherKind(code) {
  if (code === 0 || code === 1) return 'sun';
  if (code === 2 || code === 3) return 'cloud';
  if (code === 45 || code === 48) return 'fog';
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) return 'rain';
  if ((code >= 71 && code <= 77) || (code >= 85 && code <= 86)) return 'snow';
  if (code >= 95) return 'storm';
  return 'sun';
}

export function photoPrompt(city, daypart) {
  const time = daypart === 'night' ? 'at night, city lights' : 'in daylight, clear sky';
  return `Wide cityscape photo of ${city.name}, ${city.country}, ${time}, realistic photography, no people, no text, no watermark`;
}

// Адаптер над createImageGenerator() из cf-image.mjs: generate({prompt,size}) -> {buf, type}
export function fromImageGenerator(gen) {
  return async prompt => {
    const r = await gen.generate({ prompt, size: 'landscape' });
    return { buf: r.image, type: r.ext === 'png' ? 'image/png' : 'image/jpeg' };
  };
}

export function createGeo({ dir = '/root/.config/noa', fetchImpl = fetch, generate, now = Date.now, urlPrefix = '' } = {}) {
  const photoDir = path.join(dir, 'geo-photos');

  const weatherCache = new Map();
  async function weather(lat, lon) {
    const key = `${lat.toFixed(1)},${lon.toFixed(1)}`;
    const hit = weatherCache.get(key);
    if (hit && now() - hit.at < WEATHER_TTL) return hit.data;
    const qs = new URLSearchParams({ latitude: lat, longitude: lon, current: 'weather_code,temperature_2m,is_day' });
    const r = await fetchImpl(`https://api.open-meteo.com/v1/forecast?${qs}`);
    if (!r.ok) throw new Error(`open-meteo ${r.status}`);
    const j = await r.json();
    const data = { code: j.current?.weather_code, kind: weatherKind(j.current?.weather_code), temp: j.current?.temperature_2m, isDay: j.current?.is_day !== 0 };
    weatherCache.set(key, { at: now(), data });
    return data;
  }

  function resolveCity(url) {
    const lat = Number(url.searchParams.get('lat'));
    const lon = Number(url.searchParams.get('lon'));
    if (Number.isFinite(lat) && Number.isFinite(lon) && (lat || lon)) {
      const near = nearestCity(lat, lon);
      if (near) return { city: near.city, via: 'geolocation' };
    }
    const tz = url.searchParams.get('tz');
    if (tz) {
      const city = cityByTz(tz);
      if (city) return { city, via: 'timezone' };
    }
    return null;
  }

  const inflight = new Map();
  const failed = new Map();
  let dayKey = '', dayCount = 0;
  function photoFile(cityId, daypart) { return path.join(photoDir, `${cityId}-${daypart}.jpg`); }

  async function ensurePhoto(city, daypart) {
    const key = `${city.id}:${daypart}`;
    if (inflight.has(key)) return;
    const failedAt = failed.get(key);
    if (failedAt && now() - failedAt < 10 * 60 * 1000) return;
    const today = new Date(now()).toISOString().slice(0, 10);
    if (dayKey !== today) { dayKey = today; dayCount = 0; }
    if (dayCount >= DAILY) return;
    dayCount++;
    const task = (async () => {
      try {
        const { buf, type } = await generate(photoPrompt(city, daypart));
        const ext = type === 'image/png' ? 'png' : 'jpg';
        fs.mkdirSync(photoDir, { recursive: true });
        fs.writeFileSync(photoFile(city.id, daypart).replace(/\.jpg$/, `.${ext}`), buf);
        failed.delete(key);
      } catch {
        failed.set(key, now());
      } finally {
        inflight.delete(key);
      }
    })();
    inflight.set(key, task);
  }

  function findPhotoFile(cityId, daypart) {
    for (const ext of ['jpg', 'png']) {
      const f = path.join(photoDir, `${cityId}-${daypart}.${ext}`);
      if (fs.existsSync(f)) return f;
    }
    return null;
  }

  async function scene(req, res, url) {
    const resolved = resolveCity(url);
    if (!resolved) return send(res, 200, { v: 1, city: null });
    const { city, via } = resolved;
    let w = null;
    try { w = await weather(city.lat, city.lon); } catch {}
    const daypart = w ? (w.isDay ? 'day' : 'night') : 'day';
    send(res, 200, {
      v: 1, city: city.name, cityId: city.id, country: city.country, lat: city.lat, lon: city.lon, tz: city.tz, via, daypart,
      weather: w ? { kind: w.kind, code: w.code, temp: w.temp, intensity: 0.4 } : null,
      photo: { day: `${urlPrefix}/api/geo/photo?city=${city.id}&daypart=day`, night: `${urlPrefix}/api/geo/photo?city=${city.id}&daypart=night`, source: 'cf-image' },
    });
  }

  async function photo(req, res, url) {
    const cityId = url.searchParams.get('city') || '';
    const daypart = DAYPARTS.includes(url.searchParams.get('daypart')) ? url.searchParams.get('daypart') : 'day';
    const file = findPhotoFile(cityId, daypart);
    if (file) {
      const stat = fs.statSync(file);
      if (now() - stat.mtimeMs < PHOTO_TTL) {
        res.writeHead(200, { 'Content-Type': file.endsWith('.png') ? 'image/png' : 'image/jpeg', 'Cache-Control': 'public, max-age=86400' });
        return fs.createReadStream(file).pipe(res);
      }
    }
    const city = CITY_BY_ID.get(cityId);
    if (city) ensurePhoto(city, daypart);
    res.writeHead(202, { 'Retry-After': '15', 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ pending: true }));
  }

  function send(res, status, data) {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
  }

  async function handle(req, res, url) {
    if (url.pathname === '/api/geo/scene' && req.method === 'GET') { await scene(req, res, url); return true; }
    if (url.pathname === '/api/geo/photo' && req.method === 'GET') { await photo(req, res, url); return true; }
    return false;
  }

  return { handle, weather, resolveCity };
}
