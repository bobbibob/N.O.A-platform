import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import (D-054)
import test from 'node:test';import assert from 'node:assert/strict';
import {youtubeStatus,instagramStatus,renderStatusBoard,loadStatusBoard} from './public-status-boards.mjs';
test('20×16 matrix independent Studio/public unknown with safe projection',()=>{
 const x=youtubeStatus({updated:'2026-10-10T00:00:00Z',secret:'key',videos:Array.from({length:20},()=>({id:'GTgWNOKG7-A',title:'<script>',path:'/root/private',studio:{status:'checked',rows:[{language:'Английский',audio:'Опубликовано'}]},player:{status:'unavailable',tracks:[]}}))});
 assert.equal(x.videos.length,20);assert.equal(x.videos.flatMap(v=>v.languages).length,320);assert.equal(x.videos[0].languages[0].public,'Не проверено');assert.ok(!JSON.stringify(x).includes('/root/'));
 const html=renderStatusBoard('youtube',x);assert.match(html,/logo-seal.svg/);assert.match(html,/&lt;script&gt;/);assert.doesNotMatch(html,/api\/tasks|tasks.js|chat.js/);
});
test('IG order, unknown progress not based on EN, verified publication only',()=>{
 const x=instagramStatus({items:[{ordinal:2,localId:'3525891168443667323',en:'/secret/en.mp4',qcStatus:'HOLD',qcPercent:100,publicationStatus:'published',publicationPercent:100,publishedPermalink:'https://www.instagram.com/reel/Test/'},{ordinal:1,localId:'3525271329652259922',qcStatus:'BLOCKED_MISSING_EN'}]});
 assert.equal(x.items[0].ordinal,1);assert.equal(x.items[1].qc.percent,0);assert.equal(x.items[1].publication.percent,0);assert.equal(x.items[1].permalink,null);assert.ok(!JSON.stringify(x).includes('/secret/'));
 const verified=instagramStatus({updatedAt:'2026-10-10T00:00:00Z',items:[{ordinal:1,localId:'3525271329652259922',qcStatus:'PASS',publicationStatus:'PUBLISHED_VERIFIED',publishedPermalink:'https://www.instagram.com/reel/Test/',publishedId:'123456'}]});assert.ok(verified.items[0].permalink);assert.equal(verified.items[0].qc.percent,100);
});
test('actual sources are distinct from task shares',async()=>{
 const yt=await loadStatusBoard('youtube'),ig=await loadStatusBoard('instagram');assert.equal(yt.videos.length,20);assert.equal(yt.videos.flatMap(v=>v.languages).length,320);assert.ok(ig.items.length>=5);assert.equal(ig.items[0].sourceId,'3525271329652259922');
});
test('unverified stays unknown independently; source/timestamps, no EN/Drive inferred percentage',()=>{
 const y=youtubeStatus({updated:'2026-10-10T00:00:00Z',videos:[{id:'GTgWNOKG7-A',studio:{status:'unverified',rows:[{language:'Английский',audio:'Опубликовано'}]},player:{status:'unverified',tracks:[{language:'en'}]}}]});
 assert.equal(y.videos[0].languages[0].studio,'Не проверено');assert.equal(y.videos[0].languages[0].public,'Не проверено');
 const i=instagramStatus({updatedAt:'2026-10-10T00:00:00Z',items:[{ordinal:1,localId:'3525271329652259922',enExists:true,qcStatus:'TEST_WITH_FLAGS',qcPercent:100,publicationPercent:100,publicationStatus:'NOT_PUBLISHED'}]});
 assert.equal(i.items[0].qc.percent,0);assert.equal(i.items[0].publication.percent,0);assert.equal(i.overallPercent,null);
 assert.match(renderStatusBoard('youtube',y),/Источник: маркетолог/);assert.match(renderStatusBoard('instagram',i),/Источник: ревизор/);
 assert.ok(!JSON.stringify(i).includes('enExists'));
});
