/* Прототип: 3D-созвездие агентов по зонам ответственности (ростер на 8 окт 2026). Центр — печать (img), не рисуется заново. */
(function(){
  var ZONES=[
    {name:'Координация',color:'#7cc49a',agents:['координатор','Зам','Архивариус']},
    {name:'Веб · Android · платформа',color:'#6fb7e9',agents:['разработчик','связной (VPS2)','Кира']},
    {name:'Студия · дубляж',color:'#e9b86f',agents:['медиа-агент','EO-4','CW-3','VG-6']},
    {name:'Каналы · реклама · аналитика',color:'#d98ad9',agents:['маркетолог','ревизор','CR-1','CR-2','UX-2']}
  ];
  var leg=document.getElementById('legend');
  ZONES.forEach(function(z){var li=document.createElement('li');li.innerHTML='<i style="background:'+z.color+'"></i>';li.appendChild(document.createTextNode(z.name+' ('+z.agents.length+')'));leg.appendChild(li);});
  var N=ZONES.reduce(function(s,z){return s+z.agents.length;},0), nodes=[], links=[], i=0, R=1;
  ZONES.forEach(function(z,zi){
    var first=nodes.length;
    z.agents.forEach(function(a,k){
      var ang=(i/N)*Math.PI*2, h=Math.sin(i*1.7+zi)*0.38+ (zi-1.5)*0.12; i++;
      nodes.push({n:a,z:zi,c:z.color,x:Math.cos(ang)*R,y:h,z3:Math.sin(ang)*R,hub:k===0});
    });
    for(var k=first;k<nodes.length;k++){ if(k>first) links.push([k-1,k,0]); if(k===nodes.length-1&&k>first+1) links.push([k,first,0]); }
    links.push([first,-1,1]); // хаб зоны → центр (печать)
  });
  var cv=document.getElementById('c'),ctx=cv.getContext('2d'),W=0,H=0,dpr=window.devicePixelRatio||1;
  function size(){var r=cv.getBoundingClientRect();W=r.width;H=r.height;cv.width=W*dpr;cv.height=H*dpr;ctx.setTransform(dpr,0,0,dpr,0,0);}
  window.addEventListener('resize',size);size();
  var ry=0,rx=-0.35,vy=0.004,drag=false,lx=0,ly=0;
  cv.addEventListener('pointerdown',function(e){drag=true;lx=e.clientX;ly=e.clientY;cv.setPointerCapture(e.pointerId);});
  cv.addEventListener('pointermove',function(e){if(!drag)return;ry+=(e.clientX-lx)*0.01;rx=Math.max(-1.2,Math.min(1.2,rx+(e.clientY-ly)*0.008));lx=e.clientX;ly=e.clientY;});
  cv.addEventListener('pointerup',function(){drag=false;});
  var reduce=window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  function proj(x,y,z){var c=Math.cos(ry),s=Math.sin(ry),x1=x*c+z*s,z1=-x*s+z*c,c2=Math.cos(rx),s2=Math.sin(rx),y1=y*c2-z1*s2,z2=y*s2+z1*c2,f=1/(1-z2*0.28),sc=Math.min(W,H)*(W<520?0.4:0.34);return{x:W/2+x1*sc*f,y:H/2-y1*sc*f,d:z2,f:f};}
  function frame(){
    if(!drag&&!reduce)ry+=vy;
    ctx.clearRect(0,0,W,H);
    var P=nodes.map(function(n){return proj(n.x,n.y,n.z3);}), C=proj(0,0,0);
    // кольцо-орбита
    ctx.strokeStyle='#7cc49a33';ctx.lineWidth=1;ctx.beginPath();
    for(var a=0;a<=64;a++){var p=proj(Math.cos(a/64*6.2832)*R,0,Math.sin(a/64*6.2832)*R);a?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y);}ctx.stroke();
    links.forEach(function(l){
      var p=P[l[0]],q=l[1]<0?C:P[l[1]],n=nodes[l[0]];
      ctx.strokeStyle=n.c+(l[2]?'55':'99');ctx.lineWidth=l[2]?1:1.4;ctx.beginPath();ctx.moveTo(p.x,p.y);ctx.lineTo(q.x,q.y);ctx.stroke();
    });
    // связь координатора (координация) со всеми хабами
    for(var z=1;z<ZONES.length;z++){var hub=0;for(var k=0;k<nodes.length;k++){if(nodes[k].z===z&&nodes[k].hub){hub=k;break;}}
      ctx.setLineDash([4,5]);ctx.strokeStyle='#7cc49a66';ctx.beginPath();ctx.moveTo(P[0].x,P[0].y);ctx.lineTo(P[hub].x,P[hub].y);ctx.stroke();ctx.setLineDash([]);}
    var order=nodes.map(function(_,k){return k;}).sort(function(a,b){return P[a].d-P[b].d;});
    order.forEach(function(k){
      var n=nodes[k],p=P[k],r=(n.hub?7:5)*p.f,al=0.55+0.45*(p.f-0.8)/0.5;al=Math.max(0.35,Math.min(1,al));
      ctx.globalAlpha=al;ctx.fillStyle='#1b2420';ctx.strokeStyle=n.c;ctx.lineWidth=2;
      ctx.beginPath();ctx.arc(p.x,p.y,r,0,6.2832);ctx.fill();ctx.stroke();
      ctx.globalAlpha=1;p.r=r;p.al=al;
    });
    // подписи: ближние первыми, без наложений друг на друга и на печать (img 96px в центре)
    var placed=[{x0:W/2-52,y0:H/2-52,x1:W/2+52,y1:H/2+52}],fs=W<520?9.5:11;
    function hit(b){for(var j=0;j<placed.length;j++){var o=placed[j];if(b.x0<o.x1&&b.x1>o.x0&&b.y0<o.y1&&b.y1>o.y0)return true;}return b.x0<0||b.x1>W||b.y0<0||b.y1>H;}
    ctx.fillStyle='#cfe8d8';ctx.textAlign='center';
    order.slice().reverse().forEach(function(k){
      var n=nodes[k],p=P[k],sz=fs*p.f;ctx.font=sz+'px Montserrat,Arial,sans-serif';
      var w=ctx.measureText(n.n).width/2+2,ys=[p.y-p.r-4,p.y+p.r+sz+2];
      for(var t=0;t<2;t++){var b={x0:p.x-w,x1:p.x+w,y0:ys[t]-sz,y1:ys[t]+2};if(!hit(b)){placed.push(b);ctx.globalAlpha=p.al;ctx.fillText(n.n,p.x,ys[t]);ctx.globalAlpha=1;return;}}
    });
    requestAnimationFrame(frame);
  }
  frame();
})();
