export const languages=[['en','Английский'],['ar','Арабский'],['he','Иврит'],['id','Индонезийский'],['es','Испанский'],['it','Итальянский'],['kk','Казахский'],['zh','Китайский'],['ko','Корейский'],['de','Немецкий'],['fa','Персидский'],['pt','Португальский'],['tr','Турецкий'],['uz','Узбекский'],['fr','Французский'],['ja','Японский']];
export function decodeTrack(t){
 const n=Object.values(t).find(x=>x&&typeof x==='object'&&!Array.isArray(x)&&typeof x.name==='string'&&typeof x.id==='string'&&/^[a-z]{2,3}(-[A-Za-z0-9]+)*\./.test(x.id));
 return {id:t.id||t.audioTrackId||null,label:n?.name||t.displayName||t.name||null,language:n?.id?.split('.')[0]||t.languageCode||null};
}
export function cell(video,code,label){
 const s=video.studio||{},p=video.player||{};
 const row=(s.rows||[]).find(r=>r.language.startsWith(label));
 const studio=s.status==='checked'?(row?.audio||'Нет аудио'):'Не проверено';
 const known=(p.tracks||[]).every(t=>typeof t.language==='string');
 const matches=(p.tracks||[]).filter(t=>t.language?.split('-')[0]===code||(code==='he'&&t.language==='iw'));
 const player=p.status!=='checked'||!known?'Не проверено':matches.length?'Доступно':'Нет в плеере';
 return {studio,player};
}
