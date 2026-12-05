import {fetchArchive, normalizeCatalog} from './archive.mjs';

const cards = document.querySelectorAll('.reveal');
if ('IntersectionObserver' in window) {
  const observer = new IntersectionObserver(entries => {
    for (const {target, isIntersecting} of entries) {
      if (!isIntersecting) continue;
      target.classList.add('in');
      observer.unobserve(target);
    }
  },{threshold:.12});
  cards.forEach(card => observer.observe(card));
} else cards.forEach(card => card.classList.add('in'));
// 兜底：脚本异常或观察器未触发时，2 秒后强制显示，避免内容永久空白
setTimeout(()=>cards.forEach(card=>card.classList.add('in')),2000);

async function showArchiveStats() {
  const {response,body} = await fetchArchive('catalog.json',{cache:'no-cache'});
  if (!response.ok) return;
  const {items} = normalizeCatalog(JSON.parse(body));
  const folders = items.filter(item => item.t==='d');
  const depth = folders.reduce((max,item)=>Math.max(max,item.p.split('/').length-1),0);
  document.getElementById('archiveFiles').textContent = String(items.length-folders.length);
  document.getElementById('archiveFolders').textContent = String(folders.length);
  document.getElementById('archiveDepth').textContent = depth+' 级';
}
showArchiveStats().catch(()=>{});

/* 3D 环背景：先显示静态海报图，等页面空闲再加载 WebGL。
   601KB 的 three.js 不再挤进首屏，弱网下首屏也能立刻可读。 */
function loadScript(src){
  return new Promise((resolve,reject)=>{
    const s=document.createElement('script');
    s.src=src;s.onload=resolve;s.onerror=()=>reject(new Error(src));
    document.head.append(s);
  });
}
async function bootRings(){
  if(!document.getElementById('rings-background'))return;
  const reduce=matchMedia('(prefers-reduced-motion: reduce)').matches;
  const conn=navigator.connection;
  // 省流量模式或 2G 网络：留在静态海报，不下载 WebGL 组件
  if(reduce||conn?.saveData||/^(slow-)?2g$/.test(conn?.effectiveType||''))return;
  try{
    await loadScript('assets/rings/three.r134.min.js');
    await loadScript('assets/rings/vanta.rings.seeded.min.js');
    await loadScript('assets/rings/heartbeat.js');
  }catch{ /* 加载失败就保持海报图，页面照常可用 */ }
}
const whenIdle=window.requestIdleCallback
  ? fn=>requestIdleCallback(fn,{timeout:2500})
  : fn=>setTimeout(fn,300);
const start=()=>whenIdle(bootRings);
if(document.readyState==='complete')start();
else addEventListener('load',start,{once:true});
