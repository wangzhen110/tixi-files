import {API, BRANCH, ROOT, archiveUrl, escapeHtml as esc, fetchArchive, normalizeCatalog, validPath, readTextPreview, downloadFile} from './archive.mjs';

const search=document.getElementById('archiveSearch');
const clearSearch=document.getElementById('clearSearch');
const folderUrl=value=>{
  const url=new URL(location.href);
  if(value)url.searchParams.set('path',ROOT+'/'+value);else url.searchParams.delete('path');
  return url.href;
};
const requestedFolder=()=>{
  const value=new URLSearchParams(location.search).get('path')?.replace(/^files\//,'')||'';
  return validPath(ROOT+'/'+value)?value:'';
};
let path=requestedFolder();
let catalog=null, usingFallback=false, loadSeq=0, loader=null, previewRequest=null;
let view='list';
try{const v=localStorage.getItem('tixi-view');if(['list','sm','md','lg'].includes(v))view=v;}catch(e){}
const SORT_STORE='tixi-browse-sort';
let sort={key:'name',dir:1};
try{const s=JSON.parse(localStorage.getItem(SORT_STORE)||'null');if(s&&['name','mt','type','size'].includes(s.key)&&(s.dir===1||s.dir===-1))sort=s;}catch(e){}

function ico(id,cls){return '<svg class="ic'+(cls?' '+cls:'')+'" aria-hidden="true"><use href="#'+id+'"></use></svg>';}
function showErr(m){document.getElementById('err').innerHTML='<div class="err">'+esc(m)+'</div>';}
function clearErr(){document.getElementById('err').innerHTML='';}
const siteRoot = new URL('./',location.href);
const rawUrl=p=>archiveUrl(p,siteRoot);
function fmtSize(b){if(b<1024)return b+' B';if(b<1048576)return (b/1024).toFixed(1)+' KB';if(b<1073741824)return (b/1048576).toFixed(1)+' MB';return (b/1073741824).toFixed(1)+' GB';}
function fmtTime(iso){const d=new Date(iso);if(isNaN(d))return '';const p=n=>String(n).padStart(2,'0');return d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate())+' '+p(d.getHours())+':'+p(d.getMinutes());}

const menuBtn=document.getElementById('menuBtn'),sidebar=document.getElementById('sidebar'),mask=document.getElementById('mask');
function closeDrawer(){sidebar.classList.remove('open');mask.classList.remove('show');menuBtn.setAttribute('aria-expanded','false');}
menuBtn.onclick=()=>{const open=sidebar.classList.toggle('open');mask.classList.toggle('show',open);menuBtn.setAttribute('aria-expanded',String(open));};
mask.onclick=closeDrawer;
window.addEventListener('resize',()=>{if(window.innerWidth>720)closeDrawer();});

/* 目录索引：优先读静态 catalog.json（不受 GitHub API 限流影响） */
async function loadCatalog(signal){
  const {response,body}=await fetchArchive('catalog.json',{cache:'no-cache',signal});
  if(!response.ok)throw new Error('索引读取失败');
  return normalizeCatalog(JSON.parse(body));
}
/* 降级：索引不存在时从 API 现读；限流时明确抛错，不再假装空目录 */
async function catalogFromApi(signal){
  const {response,body}=await fetchArchive(API+'/git/trees/'+BRANCH+'?recursive=1',{signal,headers:{Accept:'application/vnd.github+json'}});
  if(!response.ok)throw new Error([403,429].includes(response.status)?'GitHub 读取额度已用完':'HTTP '+response.status);
  const snapshot=JSON.parse(body);
  if(snapshot.truncated||!Array.isArray(snapshot.tree))throw new Error('未能读取完整文件树');
  return normalizeCatalog({items:snapshot.tree.filter(r=>validPath(r.path)&&(r.type==='tree'||(r.type==='blob'&&/^100(?:644|755)$/.test(r.mode))))
    .map(r=>({p:r.path,t:r.type==='tree'?'d':'f',s:r.size}))});
}
const nameCmp=(a,b)=>String(a).localeCompare(String(b),'zh-CN',{numeric:true,sensitivity:'base'});
function typeOf(it){return it.type==='dir'?'文件夹':(KIND_LABEL[previewKind(it.name)]||'文件');}
function sortItems(a){
  return a.slice().sort((x,y)=>{
    if(x.type!==y.type)return x.type==='dir'?-1:1;   // 文件夹始终在前，与资源管理器一致
    const d=sort.dir;
    if(sort.key==='size'){
      const r=(x.size||0)-(y.size||0);if(r)return r*d;
    }else if(sort.key==='mt'){
      const r=String(x.mt||'').localeCompare(String(y.mt||''));if(r)return r*d;
    }else if(sort.key==='type'){
      const r=typeOf(x).localeCompare(typeOf(y),'zh-CN');if(r)return r*d;
    }else{
      const r=nameCmp(x.name,y.name);if(r)return r*d;
    }
    return nameCmp(x.name,y.name);
  });
}
/* 当前目录的直接子项 */
let searchIndex=null;                       // catalog 变化时重建，避免每次按键全量归一化
function ensureSearchIndex(){
  if(searchIndex)return searchIndex;
  searchIndex=new Map();
  for(const it of catalog.items){
    searchIndex.set(it.p,it.p.slice(ROOT.length+1).normalize('NFKC').toLowerCase());
  }
  return searchIndex;
}
function itemsHere(){
  const prefix=path?ROOT+'/'+path+'/':ROOT+'/';
  const terms=search.value.normalize('NFKC').toLowerCase().trim().split(/\s+/).filter(Boolean);
  if(terms.length){
    const index=ensureSearchIndex();
    return sortItems(catalog.items.filter(it=>{
      const hay=index.get(it.p);
      return terms.every(word=>hay.includes(word));
    }).map(it=>({name:it.n,type:it.t==='d'?'dir':'file',size:it.s||0,path:it.p,mt:it.mt||''})));
  }
  return sortItems(catalog.items.filter(it=>{
    if(!it.p.startsWith(prefix))return false;
    const rel=it.p.slice(prefix.length);
    return rel&&!rel.includes('/');
  }).map(it=>({name:it.n,type:it.t==='d'?'dir':'file',size:it.s||0,path:it.p,mt:it.mt||''})));
}
function fileIconId(n){
  const x=n.toLowerCase();
  if(/\.(png|jpe?g|gif|webp|bmp|svg)$/.test(x))return 'i-img';
  return 'i-file';
}
function previewKind(n){
  const x=n.toLowerCase();
  if(/\.(png|jpe?g|gif|webp|bmp|svg|avif)$/.test(x))return 'image';
  if(/\.pdf$/.test(x))return 'pdf';
  if(/\.(docx?|xlsx?|pptx?|odt|ods|odp|rtf)$/.test(x))return 'office';
  if(/\.(txt|md|csv|json|xml|html?|css|js|ts|log|ini|ya?ml|sql|sh)$/.test(x))return 'text';
  return 'other';
}
const KIND_LABEL={image:'图片',pdf:'PDF',office:'文档',text:'文本',other:'文件'};

function renderCrumb(){
  const c=document.getElementById('crumb');
  let h='<a href="'+esc(folderUrl(''))+'" data-path="">'+ico('i-home')+' 全部文件</a>';let acc='';
  path.split('/').filter(Boolean).forEach(seg=>{
    acc+=(acc?'/':'')+seg;
    h+='<span class="sep">'+ico('i-right')+'</span><a href="'+esc(folderUrl(acc))+'" data-path="'+esc(acc)+'">'+esc(seg)+'</a>';
  });
  c.innerHTML=h;
  c.lastElementChild?.setAttribute('aria-current','location');
  c.querySelectorAll('a').forEach(a=>a.onclick=event=>{
    if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
    event.preventDefault();goTo(a.dataset.path);
  });
}

const SORT_ARROW=k=>'<span class="ar">'+(sort.key===k?(sort.dir===1?'▲':'▼'):'▲')+'</span>';
const SORT_ON=k=>sort.key===k?' on':'';
function setSort(key,dir=sort.key===key?-sort.dir:(key==='name'||key==='type')?1:-1){
  sort={key,dir};
  try{localStorage.setItem(SORT_STORE,JSON.stringify(sort));}catch(e){}
  syncSort();
  load();
}
const sortKey=document.getElementById('sortKey'),sortDirection=document.getElementById('sortDirection');
function syncSort(){
  sortKey.value=sort.key;
  sortDirection.textContent=sort.dir===1?'↑':'↓';
  sortDirection.setAttribute('aria-label',sort.dir===1?'升序，点击改为降序':'降序，点击改为升序');
}
sortKey.onchange=()=>setSort(sortKey.value, ['name','type'].includes(sortKey.value)?1:-1);
sortDirection.onclick=()=>setSort(sort.key);
syncSort();
function renderList(items){
  let h='<div class="thead">'
    +'<span class="c1"><button type="button" class="th'+SORT_ON('name')+'" data-sk="name">名称'+SORT_ARROW('name')+'</button></span>'
    +'<button type="button" class="th c2'+SORT_ON('mt')+'" data-sk="mt">修改日期'+SORT_ARROW('mt')+'</button>'
    +'<button type="button" class="th c3'+SORT_ON('type')+'" data-sk="type">类型'+SORT_ARROW('type')+'</button>'
    +'<button type="button" class="th c4'+SORT_ON('size')+'" data-sk="size">大小'+SORT_ARROW('size')+'</button>'
    +'<span class="c5">操作</span></div>';
  items.forEach((it,idx)=>{
    const isDir=it.type==='dir',raw=rawUrl(it.path);
    h+='<div class="row'+(isDir?' folder':'')+'" data-idx="'+idx+'">';
    h+='<div class="nm">'+ico(isDir?'i-folder':fileIconId(it.name),isDir?'':'file')+'<span class="tx" tabindex="0" role="button" data-act="'+idx+'" aria-label="'+(isDir?'打开文件夹 ':'预览 ')+esc(it.name)+'">'+esc(it.name)+(search.value.trim()?'<small class="result-path">'+esc(it.path.slice(ROOT.length+1,it.path.lastIndexOf('/'))||'全部文件')+'</small>':'')+'</span></div>';
    h+='<div class="dt">'+(isDir?'':(it.mt?fmtTime(it.mt):'—'))+'</div>';
    h+='<div class="ty">'+typeOf(it)+'</div>';
    h+='<div class="sz">'+(isDir?'':fmtSize(it.size))+'</div><div class="op">';
    if(isDir)h+='<button class="btn" data-open="'+idx+'">打开</button>';
    else h+='<button class="btn" data-preview="'+idx+'">'+ico('i-eye')+'预览</button><a class="btn" href="'+raw+'" data-dl="'+idx+'" download="'+esc(it.name)+'">'+ico('i-download')+'下载</a>';
    h+='</div></div>';
  });
  return h;
}
function renderGrid(items){
  let h='<div class="grid '+view+'">';
  items.forEach((it,idx)=>{
    const isDir=it.type==='dir',kind=previewKind(it.name),raw=rawUrl(it.path);
    const img=kind==='image'?'<img src="'+raw+'" alt="'+esc(it.name)+'" loading="lazy">':
      '<span class="ph">'+ico(isDir?'i-folder':fileIconId(it.name))+'</span>';
    h+='<div class="card" role="button" tabindex="0" data-idx="'+idx+'"><div class="thumb">'+img+
      '<span class="kind">'+(isDir?'文件夹':KIND_LABEL[kind])+'</span></div>'+
      '<div class="meta"><div class="nm2" title="'+esc(it.name)+'">'+esc(it.name)+'</div>'+
      '<div class="sub">'+(isDir?'文件夹':fmtSize(it.size))+'</div></div></div>';
  });
  return h+'</div>';
}

function bindList(items){
  const el=document.getElementById('list');
  el.querySelectorAll('.th[data-sk]').forEach(b=>b.onclick=()=>setSort(b.dataset.sk));
  el.querySelectorAll('[data-open]').forEach(b=>b.onclick=()=>openFolder(items[+b.dataset.open]));
  el.querySelectorAll('[data-preview]').forEach(b=>b.onclick=()=>{
    openFile(items[+b.dataset.preview]);
  });
  // 跨域 download 属性会被浏览器忽略：取 blob 后用 objectURL 真正另存
  el.querySelectorAll('a[data-dl]').forEach(a=>{
    a.onclick=e=>{
      if(e.ctrlKey||e.metaKey||e.shiftKey||e.altKey||e.button!==0)return;
      e.preventDefault();
      const it=items[+a.dataset.dl];if(it)downloadUrl(a.href,it.name);
    };
  });
  el.querySelectorAll('.row.folder').forEach(r=>r.onclick=e=>{
    if(e.target.closest('.op'))return;openFolder(items[+r.dataset.idx]);
  });
  el.querySelectorAll('.row:not(.folder)').forEach(r=>{
    r.onclick=e=>{
      if(e.target.closest('.op'))return;
      el.querySelectorAll('.row.sel').forEach(x=>x.classList.remove('sel'));
      r.classList.add('sel');
    };
    r.ondblclick=e=>{
      if(e.target.closest('.op'))return;
      const it=items[+r.dataset.idx];if(it)openFile(it);
    };
  });
  // 键盘：聚焦名称后回车等于打开（文件夹）或预览（文件）
  el.querySelectorAll('.tx[data-act]').forEach(s=>{
    s.onkeydown=e=>{
      if(e.key!=='Enter'&&e.key!==' ')return;
      e.preventDefault();
      const it=items[+s.dataset.act];if(!it)return;
      if(it.type==='dir')openFolder(it);else openFile(it);
    };
  });
  el.querySelectorAll('.grid .card').forEach(c=>{
    c.onclick=()=>{const it=items[+c.dataset.idx];if(it.type==='dir')openFolder(it);else openFile(it);};
    c.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();c.click();}};
  });
}
/* 真下载：raw 支持 CORS，取 blob 后交给浏览器另存 */
async function downloadUrl(url,name){
  try{
    await downloadFile(url,name);
  }catch(e){showErr('下载失败，请重试。'+e.message);}
}

/* 下载整个文件夹：递归收集文件 → 逐个取 blob → JSZip 打包 → 另存 */
const ZIP_MAX_BYTES=200*1024*1024;   // 200MB 上限，防止内存爆掉
const ZIP_CONCURRENCY=4;              // 并发取文件，别一次打满连接
let zipping=false;
/* JSZip 只在真要打包时才加载：首屏不为它多付 95KB */
let jszipLoading=null;
function loadJSZip(){
  if(typeof JSZip!=='undefined')return Promise.resolve();
  if(!jszipLoading){
    jszipLoading=new Promise((resolve,reject)=>{
      const s=document.createElement('script');
      s.src='assets/jszip.min.js';
      s.onload=()=>typeof JSZip==='undefined'?reject(new Error('打包组件未就绪')):resolve();
      s.onerror=()=>{jszipLoading=null;reject(new Error('打包组件加载失败，请检查网络后重试'));};
      document.head.append(s);
    });
  }
  return jszipLoading;
}
function filesUnderFolder(folder){
  const prefix=folder?ROOT+'/'+folder+'/':ROOT+'/';
  // 也包含 folder 本身作为根：prefix 已带尾部斜杠
  return catalog.items.filter(it=>it.t==='f'&&it.p.startsWith(prefix))
    .map(it=>({p:it.p,rel:it.p.slice(prefix.length),s:it.s||0}));
}
async function downloadFolderZip(){
  if(zipping||!catalog)return;
  const btn=document.getElementById('downloadFolder');
  const folderName=path?path.split('/').pop():'全部文件';
  const files=filesUnderFolder(path);
  if(!files.length){showErr('这个文件夹里没有可下载的文件。');return;}
  const total=files.reduce((n,f)=>n+f.s,0);
  if(total>ZIP_MAX_BYTES){showErr('文件夹总大小 '+fmtSize(total)+'，超过 '+fmtSize(ZIP_MAX_BYTES)+' 上限，请分目录下载。');return;}
  zipping=true;btn.disabled=true;
  const original=btn.textContent;
  try{
    btn.textContent='准备打包…';
    await loadJSZip();
    const zip=new JSZip();
    let done=0,failed=0;
    for(let i=0;i<files.length;i+=ZIP_CONCURRENCY){
      const batch=files.slice(i,i+ZIP_CONCURRENCY);
      btn.textContent='打包中 '+Math.min(i+ZIP_CONCURRENCY,files.length)+'/'+files.length;
      const results=await Promise.all(batch.map(async f=>{
        try{
          const {response,body}=await fetchArchive(rawUrl(f.p),{as:'blob'},180000);
          if(!response.ok)throw new Error('HTTP '+response.status);
          zip.file(f.rel,body);
          return true;
        }catch(e){return false;}
      }));
      failed+=results.filter(r=>!r).length;
      done+=batch.length;
    }
    if(failed===files.length)throw new Error('所有文件下载失败，请重试');
    btn.textContent='生成中…';
    const blob=await zip.generateAsync({type:'blob',compression:'DEFLATE',compressionOptions:{level:4}});
    const objectUrl=URL.createObjectURL(blob);
    const link=document.createElement('a');
    link.href=objectUrl;link.download=folderName+'.zip';
    document.body.append(link);link.click();link.remove();
    setTimeout(()=>URL.revokeObjectURL(objectUrl),30000);
    clearErr();
    if(failed)showErr('已打包 '+files.length+' 个文件，其中 '+failed+' 个读取失败未包含。');
  }catch(e){
    showErr('打包失败：'+e.message);
  }finally{
    zipping=false;btn.disabled=false;btn.textContent=original;
  }
}

async function load(refresh=false){
  if(catalog&&!refresh){renderDirectory();return;}
  const seq=++loadSeq;
  loader?.abort();
  const controller=new AbortController();loader=controller;
  const {signal}=controller;
  clearErr();
  const listEl=document.getElementById('list');
  listEl.setAttribute('aria-busy','true');
  if(!catalog)listEl.innerHTML='<div class="loading">正在加载…</div>';
  try{
    let data, fallback=false;
    try {data=await loadCatalog(signal);}
    catch(error){
      if(signal.aborted)return;
      data=await catalogFromApi(signal);fallback=true;
    }
    if(seq!==loadSeq)return;
    catalog=data;usingFallback=fallback;searchIndex=null;treeBuilt=false;renderDirectory();
  }catch(e){
    if(seq!==loadSeq||signal.aborted)return;
    if(!catalog){listEl.innerHTML='<div class="empty"><p>文件读取失败</p><button class="btn" type="button">重试</button></div>';listEl.querySelector('button').onclick=()=>load(true);}
    showErr((catalog?'刷新失败，仍显示上次加载的目录。':'无法读取文件。')+e.message);
  }finally{if(seq===loadSeq){loader=null;listEl.setAttribute('aria-busy','false');}}
}
function renderDirectory(){
  renderCrumb();
  document.getElementById('navUp').disabled=!path;
  const listEl=document.getElementById('list');
  const missing=path&&!catalog.items.some(row=>row.t==='d'&&row.p===ROOT+'/'+path);
  const searching=!!search.value.trim();
  const items=missing&&!searching?[]:itemsHere();
  document.getElementById('indexTime').textContent=usingFallback?'实时读取':(catalog.generatedAt?'索引更新 '+fmtTime(catalog.generatedAt):'');
  document.getElementById('count').textContent=(searching?'搜索结果 ':'')+items.length+' 项';
  if(!items.length){
    if(searching){
      listEl.innerHTML='<div class="empty">'+ico('i-file')+'<p>没有找到匹配「'+esc(search.value.trim())+'」的文件</p>'
        +'<span>换个关键词试试，或者直接按目录逐级查找。</span>'
        +'<button class="btn" type="button" data-empty-clear>清空搜索</button></div>';
      listEl.querySelector('[data-empty-clear]').onclick=()=>clearSearch.click();
    }else if(missing){
      listEl.innerHTML='<div class="empty">'+ico('i-folder')+'<p>这个文件夹已不存在</p>'
        +'<span>它可能已被移动或删除。</span>'
        +'<button class="btn" type="button" data-empty-up>返回上一级</button></div>';
      listEl.querySelector('[data-empty-up]').onclick=()=>document.getElementById('navUp').click();
    }else{
      listEl.innerHTML='<div class="empty">'+ico('i-folder')+'<p>这个文件夹是空的</p><span>里面还没有公开的文件。</span></div>';
    }
  }else{
    listEl.innerHTML=view==='list'?renderList(items):renderGrid(items);
    bindList(items);
  }
  // 目录树只在索引变化时重建；日常切换目录只改高亮，滚动位置和焦点都不丢
  if(!treeBuilt)buildTree();else syncTreeActive();
  syncDownloadBtn?.();
}
function goTo(value,updateHistory=true){
  if(updateHistory && value!==path)history.pushState(null,'',folderUrl(value));
  path=value;
  clearErr();
  clearTimeout(searchTimer);search.value='';clearSearch.hidden=true;
  closePreview();closeDrawer();
  if(catalog)renderDirectory();else if(!loader)load();
}
const openFolder=it=>goTo(it.path.slice(ROOT.length+1));
window.addEventListener('popstate',()=>goTo(requestedFolder(),false));
/* 搜索：按键后稍等片刻再重绘，大目录里连续输入不会卡 */
let searchTimer=0;
search.addEventListener('input',()=>{
  clearSearch.hidden=!search.value;
  clearTimeout(searchTimer);
  searchTimer=setTimeout(()=>{if(catalog)renderDirectory();},160);
});
clearSearch.onclick=()=>{clearTimeout(searchTimer);search.value='';clearSearch.hidden=true;if(catalog)renderDirectory();search.focus();};

/* 预览悬浮窗：拖标题栏或未放大的图片移动；关闭按钮 / Esc 关闭；背景页面仍可操作 */
let pvDrag=null;
document.addEventListener('pointerdown',e=>{
  if(e.button!==0||e.target.closest('button,a'))return;
  const pv=e.target.closest('#viewer .pv');
  if(!pv)return;
  const hd=e.target.closest('.viewer-hd'),onImg=!!e.target.closest('.viewer-bd img');
  // 图片未放大时，按住图片本身即可移动窗口；放大后按住图片是平移图片
  const dragImg=pv.classList.contains('pv-img')&&onImg&&!(pv.__zoom&&pv.__zoom.zoomed());
  if(!hd&&!dragImg)return;
  const r=pv.getBoundingClientRect();
  pvDrag={pv,dx:e.clientX-r.left,dy:e.clientY-r.top};
  pv.style.transform='none';pv.style.left=r.left+'px';pv.style.top=r.top+'px';
  e.preventDefault();
});
document.addEventListener('pointermove',e=>{
  if(!pvDrag)return;
  const {pv,dx,dy}=pvDrag;
  pv.style.left=Math.max(0,Math.min(innerWidth-pv.offsetWidth,e.clientX-dx))+'px';
  pv.style.top=Math.max(0,Math.min(innerHeight-pv.offsetHeight,e.clientY-dy))+'px';
});
document.addEventListener('pointerup',()=>{pvDrag=null;});
document.addEventListener('pointercancel',()=>{pvDrag=null;});
function closePreview(){
  hidePvMenu();
  previewRequest?.abort();previewRequest=null;
  const v=document.getElementById('viewer');
  if(!v)return;
  v.innerHTML='';pvDrag=null;imgPan=null;
}
document.addEventListener('keydown',e=>{
  if(e.key!=='Escape')return;
  if(hidePvMenu())return;                       // Esc 先关菜单
  if(document.querySelector('#viewer .pv'))closePreview();
  else if(sidebar.classList.contains('open')){closeDrawer();menuBtn.focus();}
});

/* 图片悬浮窗支持右键和触屏操作菜单。 */
let pvMenuTarget=null;
function hidePvMenu(){
  const m=document.getElementById('pvMenu');
  if(!m||!m.classList.contains('show'))return false;
  m.classList.remove('show');pvMenuTarget=null;return true;
}
function showPvMenu(e,img){
  const pv=img.closest('.pv'),m=document.getElementById('pvMenu');
  if(!pv||!m)return;
  pvMenuTarget=pv;
  const z=pv.__zoom;
  m.innerHTML='<div class="mh">'+esc(img.alt||'图片')+' · '+(z?z.percent():'100%')+'</div>'
    +'<button type="button" data-m="in"><span class="mi">＋</span>放大</button>'
    +'<button type="button" data-m="out"><span class="mi">－</span>缩小</button>'
    +'<button type="button" data-m="reset"><span class="mi">1:1</span>还原 100%</button>'
    +'<hr>'
    +'<button type="button" data-m="dl"><span class="mi">↓</span>下载图片</button>'
    +'<button type="button" data-m="close"><span class="mi">×</span>关闭预览</button>';
  m.classList.add('show');
  m.style.left=Math.max(4,Math.min(innerWidth-m.offsetWidth-4,e.clientX+2))+'px';
  m.style.top=Math.max(4,Math.min(innerHeight-m.offsetHeight-4,e.clientY+2))+'px';
  m.querySelectorAll('button').forEach(b=>b.onclick=()=>{
    const a=b.dataset.m,target=pvMenuTarget;
    hidePvMenu();
    if(!target)return;
    const zz=target.__zoom;
    if(a==='in'&&zz)zz.by(1.25);
    else if(a==='out'&&zz)zz.by(1/1.25);
    else if(a==='reset'&&zz)zz.reset();
    else if(a==='dl'){
      const link=target.querySelector('a[download]');
      if(link)downloadUrl(link.href,link.download);
    }
    else if(a==='close')closePreview();
  });
}
document.addEventListener('contextmenu',e=>{
  const img=e.target.closest('#viewer .pv-img .viewer-bd img');
  if(img){e.preventDefault();showPvMenu(e,img);}
  else hidePvMenu();
},true);
// 点图片以外任意位置关闭预览：按实际命中的 DOM 判断，放大后图片超视口也准确
document.addEventListener('pointerdown',e=>{
  const t=e.target;
  if(t.closest&&t.closest('#pvMenu'))return;   // 菜单内不关
  hidePvMenu();
  if(e.button!==0)return;                      // 右键只关菜单，不关图片
  const pv=document.querySelector('#viewer .pv-img');
  if(!pv)return;                               // 非图片预览（PDF/文本）不适用
  const onImg=t.closest&&t.closest('#viewer .pv-img :is(.viewer-bd img,.image-tools)');
  if(!onImg)closePreview();
},true);

/* 悬浮窗图片：滚轮以光标为中心缩放，放大后拖动平移，双击还原 */
let imgPan=null;
function setupImgZoom(v){
  const bd=v.querySelector('.viewer-bd'),img=bd.querySelector('img');
  if(!img)return;
  let s=1,tx=0,ty=0;
  img.style.transformOrigin='0 0';
  const apply=()=>{
    img.style.transform='translate('+tx+'px,'+ty+'px) scale('+s+')';
    bd.classList.toggle('zoomed',s>1);
  };
  // 供右键菜单调用：以图片中心为锚点缩放
  const pv=v.querySelector('.pv');
  pv.__zoom={
    percent:()=>Math.round(s*100)+'%',
    zoomed:()=>s>1,
    by:f=>{
      const r=img.getBoundingClientRect(),ax=r.width/2,ay=r.height/2;
      const s2=Math.max(0.4,Math.min(8,s*f));
      if(s2===s)return;
      tx+=ax*(1-s2/s);ty+=ay*(1-s2/s);s=s2;
      if(Math.abs(s-1)<0.01){s=1;tx=0;ty=0;}
      apply();
    },
    reset:()=>{s=1;tx=0;ty=0;apply();}
  };
  bd.addEventListener('wheel',e=>{
    e.preventDefault();                       // 滚轮只缩放图片，不滚背景
    const r=img.getBoundingClientRect();
    const s2=Math.max(0.4,Math.min(8,s*(e.deltaY<0?1.12:1/1.12)));
    if(s2===s)return;
    tx+=(e.clientX-r.left)*(1-s2/s);
    ty+=(e.clientY-r.top)*(1-s2/s);
    s=s2;
    if(Math.abs(s-1)<0.01){s=1;tx=0;ty=0;}
    apply();
  },{passive:false});
  img.addEventListener('dblclick',e=>{e.preventDefault();s=1;tx=0;ty=0;apply();});
  img.addEventListener('pointerdown',e=>{
    if(e.button!==0||s<=1)return;                // 右键留给功能菜单，不吞 contextmenu
    imgPan={px:e.clientX,py:e.clientY,get tx(){return tx;},get ty(){return ty;},set:(x,y)=>{tx=x;ty=y;apply();}};
    try{img.setPointerCapture(e.pointerId);}catch(err){}
    e.preventDefault();
  });
  img.addEventListener('pointermove',e=>{
    if(!imgPan)return;
    imgPan.set(imgPan.tx+e.clientX-imgPan.px,imgPan.ty+e.clientY-imgPan.py);
    imgPan.px=e.clientX;imgPan.py=e.clientY;
  });
  img.addEventListener('pointerup',()=>{imgPan=null;});
  img.addEventListener('pointercancel',()=>{imgPan=null;});
}

/* 预览：图片 / PDF / Office / 文本，其余明确提示下载 */
function openFile({name,path:filePath}){
  closePreview();
  const url=rawUrl(filePath), kind=previewKind(name);let body='';
  const download='<a href="'+url+'" download="'+esc(name)+'">下载文件</a>';
  if(kind==='image'){
    body='<img src="'+url+'" alt="'+esc(name)+'">'
      +'<a href="'+url+'" download="'+esc(name)+'" hidden></a>';   // 右键菜单下载用
  }else if(kind==='pdf'){
    const pdf=esc(archiveUrl(filePath,new URL('./',location.href)));
    body='<iframe src="'+pdf+'" title="'+esc(name)+'"></iframe>'+
      '<div class="fallback"><a href="'+pdf+'" target="_blank" rel="noopener noreferrer">新窗口打开 PDF</a>'+download+'</div>';
  }else if(kind==='office'){
    const viewer='https://view.officeapps.live.com/op/embed.aspx?src='+encodeURIComponent(archiveUrl(filePath));
    body='<iframe src="'+viewer+'" title="'+esc(name)+'" referrerpolicy="no-referrer"></iframe>'+
      '<div class="fallback"><span>由 Microsoft 提供在线预览</span>'+download+'</div>';
  }else if(kind==='text'){
    body='<pre id="txtBody">正在读取文本…</pre>';
  }else{
    body='<p class="viewer-tip">「'+esc(name)+'」暂不支持在线预览，请点右上角「下载」打开文件。</p>';
  }
  const v=document.getElementById('viewer');
  // 图片不显示常驻工具条，功能走右键菜单；PDF/文本保留标题栏用于下载与关闭
  const hd=kind==='image'?'':'<div class="viewer-hd"><div class="t">'+ico('i-file')+'<span>'+esc(name)+'</span></div>'
    +'<a class="btn" href="'+url+'" download="'+esc(name)+'">'+ico('i-download')+'下载</a>'
    +'<button type="button" class="pv-x" title="关闭 (Esc)">'+ico('i-close')+'</button></div>';
  v.innerHTML='<div class="viewer"><div class="pv'+(kind==='image'?' pv-img':'')+'">'
    +hd+'<div class="viewer-bd">'+body+'</div></div></div>';
  if(kind!=='image')v.querySelector('.pv-x').onclick=closePreview;
  if(kind==='image'){
    const img=v.querySelector('img');
    const failed=()=>{img.hidden=true;showErr('图片加载失败，请重试预览或下载原文件。');closePreview();};
    img.onerror=failed;
    if(img.complete&&!img.naturalWidth)failed();else {
      setupImgZoom(v);
      const tools=document.createElement('button');
      tools.type='button';tools.className='image-tools';tools.textContent='图片操作';
      tools.onclick=()=>{const r=tools.getBoundingClientRect();showPvMenu({clientX:r.left,clientY:r.bottom},img);document.querySelector('#pvMenu button')?.focus();};
      v.querySelector('.pv').prepend(tools);
    }
  }
  if(kind==='text'){
    const el=v.querySelector('pre');
    const controller=new AbortController();previewRequest=controller;
    readTextPreview(url,controller.signal).then(t=>{el.textContent=t;})
      .catch(()=>{if(!controller.signal.aborted)el.textContent='文本读取失败，请下载后查看。';});
  }
  v.querySelectorAll('a[download]').forEach(a=>{a.onclick=e=>{e.preventDefault();downloadUrl(a.href,name);};});
}

/* 地址栏导航 */
document.getElementById('navUp').onclick=()=>{
  const i=path.lastIndexOf('/');
  goTo(i<0?'':path.slice(0,i));
};
document.getElementById('navRefresh').onclick=()=>{closePreview();load(true);};
const copyFolder=document.getElementById('copyFolder');
copyFolder.onclick=async()=>{
  try{
    await navigator.clipboard.writeText(folderUrl(path));
    copyFolder.textContent='已复制';
    setTimeout(()=>{copyFolder.textContent='复制目录链接';},1600);
  }catch{showErr('浏览器无法访问剪贴板，可直接复制地址栏中的目录链接。');}
};
const downloadFolderBtn=document.getElementById('downloadFolder');
downloadFolderBtn.onclick=downloadFolderZip;
/* 目录无文件时禁用下载按钮 */
function syncDownloadBtn(){
  const has=!!catalog&&filesUnderFolder(path).length>0;
  downloadFolderBtn.disabled=!has;
  downloadFolderBtn.title=has?'下载当前文件夹（含子文件夹）':'当前文件夹没有可下载的文件';
}
syncDownloadBtn();

/* 视图切换 */
document.querySelectorAll('.vbtn').forEach(b=>b.onclick=()=>{
  view=b.dataset.view;
  try{localStorage.setItem('tixi-view',view);}catch(e){}
  syncView();
  load();
});
function syncView(){document.querySelectorAll('.vbtn').forEach(x=>{const active=x.dataset.view===view;x.classList.toggle('on',active);x.setAttribute('aria-pressed',String(active));});}
syncView();

/* 左侧树：由目录索引构建 */
function buildTreeNodes(){
  const dirs=catalog.items.filter(it=>it.t==='d').map(it=>({name:it.n,path:it.p.substring(ROOT.length+1)}));
  const map=Object.create(null),roots=[];
  dirs.forEach(d=>{map[d.path]={...d,children:[]};});
  dirs.forEach(d=>{
    const node=map[d.path],i=d.path.lastIndexOf('/');
    if(i<0)roots.push(node);else if(map[d.path.slice(0,i)])map[d.path.slice(0,i)].children.push(node);else roots.push(node);
  });
  const sortRec=a=>{a.sort((x,y)=>x.name.localeCompare(y.name,'zh-CN'));a.forEach(n=>sortRec(n.children));};
  sortRec(roots);return roots;
}
/* 记住展开状态：切目录或刷新后仍保持用户的展开/收起 */
const EXPAND_STORE='tixi-tree-expanded';
const expandedPaths=new Set();
try{const saved=JSON.parse(localStorage.getItem(EXPAND_STORE)||'[]');if(Array.isArray(saved))saved.forEach(p=>{if(typeof p==='string')expandedPaths.add(p);});}catch(e){}
const saveExpanded=()=>{try{localStorage.setItem(EXPAND_STORE,JSON.stringify([...expandedPaths]));}catch(e){}};
function renderTreeItems(nodes,container){
  nodes.forEach(n=>{
    const isOpen=expandedPaths.has(n.path);
    const item=document.createElement('div');item.className='tree-item'+(path===n.path?' active':'');
    item.dataset.treePath=n.path;
    const hasKids=n.children&&n.children.length;
    item.innerHTML='<span class="tw">'+(hasKids?ico('i-right','ar'):'')+'</span>'+ico('i-folder','fld')+'<span class="tx">'+esc(n.name)+'</span>';
    let kids=null,arrow=null;
    const setOpen=opening=>{
      if(!kids)return;
      kids.classList.toggle('hidden',!opening);
      arrow?.classList.toggle('open',opening);
      item.setAttribute('aria-expanded',String(opening));
      if(opening)expandedPaths.add(n.path);else expandedPaths.delete(n.path);
      saveExpanded();
    };
    const toggle=()=>{if(!kids)return false;setOpen(kids.classList.contains('hidden'));return true;};
    // 整行点击：有子文件夹则展开/收起，同时跳转；无子文件夹只跳转
    item.onclick=()=>{toggle();goTo(n.path);};
    bindTreeItem(item);
    container.appendChild(item);
    arrow=item.querySelector('.ar');
    if(hasKids){
      kids=document.createElement('div');kids.className='tree-children'+(isOpen?'':' hidden');
      renderTreeItems(n.children,kids);
      item.after(kids);
      arrow.onclick=e=>{e.stopPropagation();toggle();};
      item.setAttribute('aria-expanded',String(isOpen));
      if(isOpen)arrow.classList.add('open');
      item.addEventListener('keydown',e=>{
        if(e.key==='ArrowRight'||e.key==='ArrowLeft'){
          e.preventDefault();setOpen(e.key==='ArrowRight');
        }
      });
    }
  });
}
function bindTreeItem(item){
  item.tabIndex=0;item.setAttribute('role','button');
  item.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();item.click();}};
}
let treeBuilt=false;
function buildTree(){
  const el=document.getElementById('tree');
  el.innerHTML='';
  const root=document.createElement('div');root.className='tree-item';
  root.innerHTML='<span class="tw"></span>'+ico('i-home','fld')+'<span class="tx">全部文件</span>';
  root.onclick=()=>goTo('');bindTreeItem(root);
  el.appendChild(root);
  renderTreeItems(buildTreeNodes(),el);
  treeBuilt=true;
  syncTreeActive();
}
/* 只改高亮并展开当前目录的祖先，不重建 DOM */
function syncTreeActive(){
  const el=document.getElementById('tree');
  el.querySelectorAll('.tree-item.active').forEach(n=>n.classList.remove('active'));
  const root=el.firstElementChild;
  let target=root;
  if(path){
    el.querySelectorAll('.tree-item[data-tree-path]').forEach(n=>{if(n.dataset.treePath===path)target=n;});
  }
  target.classList.add('active');
  if(target===root)return;
  let p=target.parentElement,changed=false;
  while(p&&p.classList.contains('tree-children')){
    if(p.classList.contains('hidden')){p.classList.remove('hidden');changed=true;}
    const prev=p.previousElementSibling;
    if(prev){
      prev.querySelector('.ar')?.classList.add('open');
      prev.setAttribute('aria-expanded','true');
      if(prev.dataset.treePath&&!expandedPaths.has(prev.dataset.treePath)){
        expandedPaths.add(prev.dataset.treePath);changed=true;
      }
    }
    p=p.parentElement;
  }
  if(changed)saveExpanded();
  // 当前目录若在展开后的可视范围之外，把它滚进视野
  if(target.scrollIntoView){
    const box=el.closest('.sidebar');
    if(box&&box.scrollHeight>box.clientHeight){
      const r=target.getBoundingClientRect(),b=box.getBoundingClientRect();
      if(r.top<b.top||r.bottom>b.bottom)target.scrollIntoView({block:'nearest'});
    }
  }
}
load();
