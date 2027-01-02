import {readFile} from 'node:fs/promises';
import {languages,cell} from '../social_media/agents/youtube-google/live-board/languages.mjs';
const YT='/opt/noa/social_media/agents/youtube-google/live-board/status.json';
const IG='/opt/noa/social_media/agents/meta-ig-fb/publication-status-public.json';
const text=v=>typeof v==='string'?v.slice(0,500):'';
const stamp=v=>typeof v==='string' && Number.isFinite(Date.parse(v))?v:null;
const percent=v=>typeof v==='number' && Number.isFinite(v)?Math.max(0,Math.min(100,v)):null;
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const igUrl=v=>/^https:\/\/www\.instagram\.com\/(?:reel|reels|p)\/[A-Za-z0-9_-]+\/$/.test(text(v))?v:null;
export function youtubeStatus(source={}) {
  return {kind:'youtube',sourceLabel:'маркетолог · независимые проверки YouTube Studio и публичного плеера',updated:stamp(source.updated),expectedVideos:20,expectedLanguages:16,
    videos:(Array.isArray(source.videos)?source.videos:[]).filter(v=>/^[A-Za-z0-9_-]{11}$/.test(v.id||'')).map(v=>({
      id:v.id,title:text(v.title),languages:languages.map(([code,label])=>{
        const value=cell(v,code,label);
        return {code,label,studio:text(value.studio),public:text(value.player),studioChecked:stamp(v.studio?.checked),publicChecked:stamp(v.player?.checked)};
      }),
    }))};
}
function phase(value,fallback='Неизвестно') {
  return {status:text(value?.status)||fallback,percent:percent(value?.percent),checked:stamp(value?.checked_at)};
}
export function instagramStatus(source={}) {
  const updated=stamp(source.updatedAt);
  const result={kind:'instagram',sourceLabel:'ревизор · проверенный исходный порядок и фактический статус публикаций',updated,direction:'oldest-to-newest',overallPercent:null,
    complete:source.coverage==='complete_verified',limitation:'Подтверждённый префикс исходного порядка, не полный набор. Общий прогресс неизвестен до полной инвентаризации.',
    items:(Array.isArray(source.items)?source.items:[]).filter(i=>Number.isSafeInteger(i.ordinal)&&i.ordinal>0&&/^\d{15,25}(?:_\d{15,25})?$/.test(i.localId||'')).sort((a,b)=>a.ordinal-b.ordinal).map(i=>{
      const publication={status:text(i.publicationStatus)||'UNKNOWN',percent:0,checked:stamp(i.publicationCheckedAt)||updated};
      const verified=i.publicationStatus==='PUBLISHED_VERIFIED' && (stamp(i.publicationCheckedAt)||updated) && igUrl(i.publishedPermalink);
      // Existence of en.mp4 and a raw 'published' status are NOT evidence of publication.
      if(verified)publication.percent=100;
      else if(publication.status!=='NOT_PUBLISHED')publication.status='UNKNOWN';
      return {ordinal:i.ordinal,sourceId:i.localId,sourcePermalink:igUrl(i.sourcePermalink),date:/^\d{4}-\d{2}-\d{2}$/.test(i.sourceDate||'')?i.sourceDate:null,title:text(i.title)||`${text(i.sourceType)||'Видео'} · ${i.ordinal}`,
        qc:{status:text(i.qcStatus)||'UNKNOWN',percent:i.qcStatus==='PASS'?100:0,checked:stamp(i.qcCheckedAt)||updated},queue:phase(i.queue),publication,
        publishedId:verified && /^\d{5,30}$/.test(i.publishedId||'')?i.publishedId:null,
        permalink:verified?i.publishedPermalink:null};
    })};
  result.publishedInVerifiedPrefix=result.items.filter(i=>i.permalink).length;
  return result;
}
export async function loadStatusBoard(kind) {
  try {const data=JSON.parse(await readFile(kind==='youtube'?YT:IG,'utf8'));return kind==='youtube'?youtubeStatus(data):instagramStatus(data);}
  catch{return {...(kind==='youtube'?youtubeStatus():instagramStatus()),sourceUnavailable:true};}
}
export function renderStatusBoard(kind,data) {
  const yt=kind==='youtube',title=yt?'YouTube · языковые дорожки':'Instagram · очередь публикаций';
  const date=s=>s?esc(s):'время неизвестно';
  const progress=p=>`<div class="phase"><strong>${esc(p.status)}</strong><div class="meter"><progress max="100" ${p.percent===null?'':`value="${p.percent}"`} aria-label="${esc(p.status)}"></progress><span>${p.percent===null?'?':p.percent+'%'}</span></div><small>${date(p.checked)}</small></div>`;
  let body=yt?data.videos.map(v=>`<section class="video"><h2>${esc(v.title)}</h2><small>${esc(v.id)}</small><div class="languages">${v.languages.map(l=>`<article><h3>${esc(l.label)} <small>${esc(l.code)}</small></h3><dl><dt>Studio</dt><dd>${esc(l.studio)}<small>${date(l.studioChecked)}</small></dd><dt>Публичный плеер</dt><dd>${esc(l.public)}<small>${date(l.publicChecked)}</small></dd></dl></article>`).join('')}</div></section>`).join(''):
    data.items.map(i=>`<section class="ig-row"><div><small>№${i.ordinal} · ${esc(i.date||'дата неизвестна')}</small><h2>${esc(i.title)}</h2><small>Источник: ${esc(i.sourceId)}</small>${i.sourcePermalink?`<a href="${esc(i.sourcePermalink)}" rel="noopener noreferrer">Оригинал ↗</a>`:''}${i.permalink?`<p><a href="${esc(i.permalink)}" rel="noopener noreferrer">Проверенная публикация ↗</a>${i.publishedId?` · ${esc(i.publishedId)}`:''}</p>`:''}</div><div><h3>QC</h3>${progress(i.qc)}</div><div><h3>Очередь</h3>${progress(i.queue)}</div><div><h3>Публикация</h3>${progress(i.publication)}</div></section>`).join('');
  if(!yt)body=`<p><strong>${data.publishedInVerifiedPrefix}/${data.items.length} опубликовано · проверенный префикс</strong><small>Общий процент: неизвестен. QC и публикация — бинарные этапы; очередь — только измеренный прогресс координатора.</small></p>`+body;
  body=`<p class="notice">Источник: ${esc(data.sourceLabel)}<small>Проверенный снимок: ${date(data.updated)}. Автообновление страницы не означает повторную проверку платформы.</small></p>`+body;
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title><link rel="icon" href="/logo-seal-small.svg"><style>
*{box-sizing:border-box}body{margin:0;background:#101b17;color:#eaf2ec;font:16px/1.5 Georgia,serif}main{max-width:1320px;margin:auto;padding:28px 18px 60px}header{display:flex;gap:20px;align-items:center;border-bottom:1px solid #527363;padding-bottom:24px}header img{width:80px;height:80px;flex:none}h1{font-size:clamp(24px,4vw,42px);line-height:1.15;margin:5px 0}h2{font-size:21px;margin:6px 0;overflow-wrap:anywhere}h3{font-size:16px;margin:4px 0}small{display:block;color:#b0c3b8;font:12px/1.5 monospace;overflow-wrap:anywhere}.notice{padding:16px;border-left:3px solid #b6d985;background:#1b2c24}.video,.ig-row{border-top:1px solid #527363;padding:24px 0}.languages{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin-top:18px}article{border:1px solid #355545;padding:12px;background:#17271f}dl{margin:10px 0 0}dt{color:#b6d985;font-size:13px}dd{margin:0 0 8px;overflow-wrap:anywhere}.ig-row{display:grid;grid-template-columns:minmax(0,2fr) repeat(3,minmax(0,1fr));gap:20px}.phase strong{font-size:13px;overflow-wrap:anywhere}.meter{display:flex;align-items:center;gap:8px;margin:10px 0}.meter progress{width:100%;min-width:0;height:10px;accent-color:#b6d985}.meter span{font:13px monospace}a{color:#c2e4a1}@media(max-width:800px){.languages{grid-template-columns:repeat(2,minmax(0,1fr))}.ig-row{grid-template-columns:1fr 1fr}.ig-row>div:first-child{grid-column:1/-1}}@media(max-width:440px){main{padding:18px 12px}.languages,.ig-row{grid-template-columns:1fr}header{gap:12px}.ig-row>div:first-child{grid-column:auto}}@media(prefers-reduced-motion:reduce){*{scroll-behavior:auto}}
</style></head><body><main><header><img src="/logo-seal.svg" alt="Novus Ordo Agentum" width="80" height="80"><div><small>ОКО СЕТИ / READ ONLY</small><h1>${title}</h1></div></header><p class="notice">${yt?'Studio и реальная публичная доступность — независимые проверки. Не проверено ≠ отсутствует.':'EN-файл не означает QC-PASS или публикацию. Проценты неизвестны, пока координатор не предоставит подтверждённый прогресс.'}</p><p><strong>${yt?`${data.videos.length}/20 видео · 16 языков на каждое`:`${data.items.length} записей в исходном порядке · ${data.complete?'полный список':'список неполный'}`}</strong><small>Источник обновлён: ${date(data.updated)} · Перечитывание каждые 30 секунд, не новая проверка платформы</small></p>${!yt&&!data.complete?`<p class="notice">${esc(data.limitation)}</p>`:''}${data.sourceUnavailable?'<p class="notice">Источник временно недоступен. Данные не выдумываются.</p>':''}${body||'<p>Нет подтверждённых данных.</p>'}</main><script>setTimeout(()=>{if(!document.hidden)location.reload()},30000);document.addEventListener('visibilitychange',()=>{if(!document.hidden)location.reload()});</script></body></html>`;
}
