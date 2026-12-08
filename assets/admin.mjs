import {ROOT, BRANCH, encodePath, escapeHtml as esc, archiveUrl, validPath, validSegment, readTextPreview, downloadFile} from './archive.mjs';
import {githubClient, publishChange, writePath} from './archive-write.mjs';

let request=null, path='', treeCache=null, currentItems=[], writing=false;
try {localStorage.removeItem('tixi-auth-token');} catch {}

/* 密码门：PBKDF2-HMAC-SHA256 60 万次 + AES-256-GCM 解出令牌。
   密文公开可见，令牌只在内存，不写 localStorage。密码错误解不出令牌。 */
const PAYLOAD = {"v":1,"s":"i2UwQQMt1ZESK5pZjgP0jg==","i":"yeTKuYCpaPdsH6B8","d":"gcUt0ax/l1fVvApFyIKD+nTrRUipBhpc2kvplX2iuVLUY9JY/cL6QrGVToShT94g61VeR2xXm5NsHVIdmbj8emvOKLgjEYImx/RvqjBDmsNEvnSm+PN0ZnHW4BvQYQIOgB9pjXWTSm8KxkOBf4BKNZ61hGJZinYzrDnO4vx6yGI=","it":600000};
function b64ToBytes(s){const bin=atob(s);const out=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)out[i]=bin.charCodeAt(i);return out;}
async function decryptToken(password){
  const base=await crypto.subtle.importKey('raw',new TextEncoder().encode(password),'PBKDF2',false,['deriveKey']);
  const key=await crypto.subtle.deriveKey(
    {name:'PBKDF2',salt:b64ToBytes(PAYLOAD.s),iterations:PAYLOAD.it,hash:'SHA-256'},
    base,{name:'AES-GCM',length:256},false,['decrypt']
  );
  const plain=await crypto.subtle.decrypt(
    {name:'AES-GCM',iv:b64ToBytes(PAYLOAD.i)},key,b64ToBytes(PAYLOAD.d)
  );
  return JSON.parse(new TextDecoder().decode(plain)).token;
}

function ico(id,cls){return '<svg class="ic'+(cls?' '+cls:'')+'" aria-hidden="true"><use href="#'+id+'"></use></svg>';}
let toastTimer;
function toast(msg){const r=document.getElementById('toastRoot');r.innerHTML='<div class="toast">'+esc(msg)+'</div>';clearTimeout(toastTimer);toastTimer=setTimeout(()=>r.innerHTML='',3500);}
function showErr(m){document.getElementById('msg').innerHTML='<div class="err">'+esc(m)+'</div>';}
function clearErr(){document.getElementById('msg').innerHTML='';}

const menuBtn=document.getElementById('menuBtn'), sidebar=document.getElementById('sidebar'), mask=document.getElementById('mask');
function closeDrawer(){sidebar.classList.remove('open');mask.classList.remove('show');}
menuBtn.onclick=()=>{sidebar.classList.toggle('open');mask.classList.toggle('show');};
mask.onclick=closeDrawer;
window.addEventListener('resize',()=>{if(window.innerWidth>720)closeDrawer();});

async function unlock(){
  const field=document.getElementById('pwd'), status=document.getElementById('loginErr');
  const btn=document.getElementById('go'), password=field.value;
  if(btn.disabled)return;
  if(!password){status.textContent='请输入密码';return;}
  status.textContent='';btn.disabled=true;btn.textContent='正在解密…';
  let token;
  try{
    token=await decryptToken(password);
  }catch(e){
    field.value='';status.textContent='密码错误，请重试';field.focus();
    btn.disabled=false;btn.textContent='进入后台';return;
  }
  field.value='';btn.textContent='正在验证…';
  try{
    const client=githubClient(token);
    const repo=await client('');
    if(repo.permissions?.push!==true)throw new Error('账号权限不足，请联系管理员');
    await client('/git/ref/heads/'+BRANCH);
    request=client;
    document.getElementById('loginPage').classList.add('hidden');
    document.getElementById('adminPage').classList.remove('hidden');
    load();
  }catch(e){status.textContent=e.message;field.focus();}
  finally{btn.disabled=false;btn.textContent='进入后台';}
}
document.getElementById('go').onclick=unlock;
document.getElementById('pwd').addEventListener('keydown',e=>{if(e.key==='Enter')unlock();});
document.getElementById('logoutBtn').onclick=()=>{if(!writing)location.reload();};

/* GitHub API */
const api = dir=>request('/contents/'+encodePath(dir)+'?ref='+BRANCH);
function pathOf(dir){return (path?ROOT+'/'+path:ROOT)+(dir?'/'+dir:'');}
function fileIconId(n){const x=n.toLowerCase();if(/\.(png|jpg|jpeg|gif|webp|bmp)$/.test(x))return 'i-img';return 'i-file';}
function fmtSize(b){if(b<1024)return b+' B';if(b<1048576)return (b/1024).toFixed(1)+' KB';if(b<1073741824)return (b/1048576).toFixed(1)+' MB';return (b/1073741824).toFixed(1)+' GB';}

/* ---------- 排序 ---------- */
// 排序偏好持久化：名称升序 / 时间降序 / 大小降序
const SORT_STORE='tixi-sort';
let sort={key:'name',dir:1};
try{
  const s=JSON.parse(localStorage.getItem(SORT_STORE)||'null');
  if(s&&['name','size','time'].includes(s.key)&&(s.dir===1||s.dir===-1))sort=s;
}catch(e){}
const SORT_LABEL={name:'名称',time:'上传时间',size:'大小'};

// 时间缓存：path -> {s:sha,t:iso}，sha 变了（重传/改名）自动失效重取
const TIME_STORE='tixi-time-cache';
let TIME={};
try{TIME=JSON.parse(localStorage.getItem(TIME_STORE)||'{}')||{};}catch(e){TIME={};}
let timeSaving=false;
function saveTime(){
  if(timeSaving)return; timeSaving=true;
  try{localStorage.setItem(TIME_STORE,JSON.stringify(TIME));}catch(e){}
  timeSaving=false;
}
function timeOf(it){
  if(!it||it.type==='dir')return '';
  const c=TIME[it.path];
  return c&&c.s===it.sha?c.t:'';
}
function fmtDate(iso){
  if(!iso)return '';
  const d=new Date(iso);
  if(isNaN(d))return '';
  const p=n=>String(n).padStart(2,'0');
  return p(d.getMonth()+1)+'-'+p(d.getDate())+' '+p(d.getHours())+':'+p(d.getMinutes());
}
function fmtDateFull(iso){
  if(!iso)return '';
  const d=new Date(iso);
  if(isNaN(d))return '';
  const p=n=>String(n).padStart(2,'0');
  return d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate())+' '+p(d.getHours())+':'+p(d.getMinutes())+':'+p(d.getSeconds());
}
const nameCmp=(a,b)=>String(a).localeCompare(String(b),'zh-CN',{numeric:true,sensitivity:'base'});
function cmpItem(x,y){
  if(x.type!==y.type)return x.type==='dir'?-1:1;      // 文件夹始终在前
  const dir=sort.dir;
  if(sort.key==='size'){
    const r=(x.size||0)-(y.size||0);
    if(r)return r*dir;
  }else if(sort.key==='time'){
    const a=timeOf(x),b=timeOf(y);
    if(a&&b){if(a!==b)return (a<b?-1:1)*dir;}
    else if(a!==b)return a?-1:1;                       // 已知时间的排在未知前面
  }else{
    const r=nameCmp(x.name,y.name);
    if(r)return r*dir;
  }
  return nameCmp(x.name,y.name);
}
function setSort(key,dir){
  if(dir===1||dir===-1)sort={key,dir};
  else if(sort.key===key)sort={key,dir:-sort.dir};
  else sort={key,dir:key==='name'?1:-1};               // 时间/大小默认从大到新/大到小
  try{localStorage.setItem(SORT_STORE,JSON.stringify(sort));}catch(e){}
  renderList();
  if(sort.key==='time')ensureTimes(loadSeq);
}

/* 文件时间来自 Commits 接口（Contents 接口不返回任何时间字段） */
async function fetchTime(it){
  const arr=await request('/commits?'+new URLSearchParams({sha:BRANCH,path:it.path,per_page:'1'}));
  const iso=arr&&arr[0]&&arr[0].commit?arr[0].commit.committer.date:null;
  if(iso){TIME[it.path]={s:it.sha,t:iso};saveTime();}
  return iso;
}
let timeSeq=0;
let loadSeq=0;
let timePending=new Set();
let loaded=false;
async function ensureTimes(seq){
  const my=++timeSeq;
  const todo=currentItems.filter(it=>it.type!=='dir'&&!timeOf(it));
  if(!todo.length){if(timePending.size){timePending.clear();renderList();}return;}
  todo.forEach(it=>timePending.add(it.path));
  let i=0;
  const worker=async()=>{
    while(i<todo.length){
      if(my!==timeSeq||seq!==loadSeq)return;
      try{await fetchTime(todo[i++]);}catch(e){return;}
    }
  };
  await Promise.all(Array.from({length:Math.min(5,todo.length)},worker));
  if(my===timeSeq&&seq===loadSeq){timePending.clear();renderList();}
}

function renderCrumb(){
  const c=document.getElementById('crumb');
  let h='<a data-path="">'+ico('i-home')+' 全部文件</a>';let acc='';
  path.split('/').filter(Boolean).forEach(seg=>{
    acc+=(acc?'/':'')+seg;
    h+='<span class="sep">'+ico('i-right')+'</span><a data-path="'+esc(acc)+'">'+esc(seg)+'</a>';
  });
  c.innerHTML=h;
  c.querySelectorAll('a').forEach(a=>a.onclick=()=>{path=a.dataset.path;load();});
  document.getElementById('title').textContent=path?path.split('/').pop():'全部文件';
}

async function load(){
  clearErr();renderCrumb();
  const seq=++loadSeq;
  const listEl=document.getElementById('list');
  loaded=false;currentItems=[];timePending.clear();
  document.getElementById('count').textContent='';
  listEl.innerHTML='<div class="loading">正在加载…</div>';
  try{
    const items=await api(pathOf(''));
    if(!Array.isArray(items))throw new Error('该位置不是文件夹');
    if(seq!==loadSeq)return;
    currentItems=items.filter(i=>i.name!=='.gitkeep'&&validPath(i.path)&&['file','dir'].includes(i.type));
    document.getElementById('count').textContent=currentItems.length+' 项';
    loaded=true;
    renderList();
    renderTree().catch(error=>{if(seq===loadSeq)showErr('文件夹树读取失败：'+error.message);});
    ensureTimes(seq);
  }catch(e){if(seq===loadSeq){currentItems=[];listEl.innerHTML='';document.getElementById('count').textContent='';showErr('读取失败：'+e.message);}}
}

function renderList(){
  if(!loaded)return;
  const listEl=document.getElementById('list');
  if(!currentItems.length){
    listEl.innerHTML='<div class="empty">'+ico('i-folder')+'<p>这个文件夹是空的</p><span>点下方「新建文件夹」或「上传文件」开始</span></div>';
    syncSortUI();return;
  }
  const view=currentItems.slice().sort(cmpItem);
  const ar=k=>'<span class="ar">'+(sort.key===k?(sort.dir===1?'&#9650;':'&#9660;'):'&#9650;')+'</span>';
  const on=k=>sort.key===k?' on':'';
const TIP_TIME='按文件最后一次提交时间排序（新上传或重命名都会刷新）';
  let h='<div class="thead">'
    +'<span class="c1"><button type="button" class="th'+on('name')+'" data-sk="name">名称'+ar('name')+'</button></span>'
    +'<span class="c4"><button type="button" class="th'+on('time')+'" data-sk="time" title="'+TIP_TIME+'">上传时间'+ar('time')+'</button></span>'
    +'<span class="c2"><button type="button" class="th'+on('size')+'" data-sk="size">大小'+ar('size')+'</button></span>'
    +'<span class="c3">操作</span></div>';
  view.forEach((it,idx)=>{
    const isDir=it.type==='dir';
    const raw=fileUrl(it);
    const t=timeOf(it);
    const cell=isDir?'':(t?'<span title="'+fmtDateFull(t)+'">'+fmtDate(t)+'</span>':(timePending.has(it.path)?'<span class="dim">…</span>':'—'));
    h+='<div class="row can-open" data-i="'+idx+'" title="双击打开"><div class="nm">'+ico(isDir?'i-folder':fileIconId(it.name))+'<span class="tx">'+esc(it.name)+'</span></div>';
    h+='<div class="tm">'+cell+'</div><div class="sz">'+(isDir?'文件夹':fmtSize(it.size||0))+'</div><div class="op">';
    if(isDir)h+='<button class="btn sm" data-act="open" data-i="'+idx+'">打开</button>';
    else h+='<button class="btn sm" data-act="preview" data-i="'+idx+'">'+ico('i-eye')+'预览</button>'
      +'<a class="btn sm" href="'+raw+'" target="_blank" rel="noopener noreferrer" data-dl="'+idx+'" title="下载到本地">'+ico('i-download')+'下载</a>';
    h+='<button class="btn sm" data-act="rename" data-i="'+idx+'">'+ico('i-edit')+'重命名</button>';
    h+='<button class="btn sm danger" data-act="del" data-i="'+idx+'">'+ico('i-trash')+'删除</button>';
    h+='</div></div>';
  });
  listEl.innerHTML=h;

  listEl.querySelectorAll('.th').forEach(b=>{b.onclick=()=>setSort(b.dataset.sk);});
  listEl.querySelectorAll('button[data-act]').forEach(b=>{
    b.onclick=()=>{const it=view[+b.dataset.i];if(!it)return;const a=b.dataset.act;
      if(a==='open'){path=path?path+'/'+it.name:it.name;closeDrawer();load();}
      else if(a==='preview')openFile(it);
      else if(a==='rename')renameItem(it);
      else if(a==='del')deleteItem(it);
    };
  });
  // 下载按钮：跨域 download 属性浏览器会忽略，改为取 blob 后本地另存
  listEl.querySelectorAll('a[data-dl]').forEach(a=>{
    a.onclick=e=>{
      if(e.ctrlKey||e.metaKey||e.shiftKey||e.altKey||e.button!==0)return; // 保留浏览器新标签快捷键
      e.preventDefault();
      const it=view[+a.dataset.dl];if(it)downloadUrl(a.href,it.name);
    };
  });
  // 双击行打开：文件夹进入，文件弹窗预览
  listEl.querySelectorAll('.row.can-open').forEach(r=>{
    r.ondblclick=e=>{
      if(e.target.closest('button,a'))return;      // 点在按钮/链接上不触发
      const it=view[+r.dataset.i];if(!it)return;
      if(it.type==='dir'){path=path?path+'/'+it.name:it.name;closeDrawer();load();}
      else openFile(it);
    };
  });
  syncSortUI();
}

function syncSortUI(){
  document.querySelectorAll('#sortbar button').forEach(b=>{
    const k=b.dataset.sk, on=sort.key===k;
    b.classList.toggle('on',on);
    b.querySelector('.ar').textContent=on?(sort.dir===1?'▲':'▼'):'▲';
  });
}
document.querySelectorAll('#sortbar button').forEach(b=>{b.onclick=()=>setSort(b.dataset.sk);});

/* 双击打开 / 预览 */
const IMG_RE=/\.(png|jpe?g|gif|webp|bmp|svg|avif)$/i;
const PDF_RE=/\.pdf$/i;
const TXT_RE=/\.(txt|md|csv|json|xml|log|yml|yaml|ini|conf)$/i;
const OFFICE_RE=/\.(docx?|xlsx?|pptx?|wps|et|dps)$/i;

function fileUrl(it){return archiveUrl(it.path);}
function pagesUrl(p){
  return archiveUrl(p,new URL('../',location.href));
}
/* 真正下载到本地：raw 的 download 属性跨域会被浏览器忽略，先取 blob 再用 objectURL 另存 */
async function downloadUrl(url,name){
  toast('正在准备下载：'+name);
  try{
    await downloadFile(url,name);
    toast('已开始下载：'+name);
  }catch(e){
    toast('下载失败，请重试，或用预览内的「新窗口打开」');
  }
}
function openFile(it){
  const url=fileUrl(it), name=it.name;
  const root=document.getElementById('modalRoot');
  root.innerHTML='<div class="pv-mask"><div class="pv">'
    +'<div class="pv-hd"><span class="t">'+esc(name)+'<i>'+fmtSize(it.size||0)+'</i></span>'
    +'<button class="pv-x" id="pvX" title="关闭（Esc）">&times;</button></div>'
    +'<div class="pv-bd" id="pvBd"></div>'
    +'<div class="pv-ft"><a class="btn sm" href="'+url+'" target="_blank" rel="noopener">'+ico('i-external')+'新窗口打开</a>'
    +'<a class="btn sm primary" id="pvDl" href="'+url+'" download="'+esc(name)+'">'+ico('i-download')+'下载查看</a></div>'
    +'</div></div>';
  const bd=document.getElementById('pvBd');
  const tip=(t,d)=>{bd.innerHTML='<div class="pv-tip"><b>'+t+'</b>'+d+'</div>';};

  if(IMG_RE.test(name)){
    // 先绑 onerror 再设 src，否则加载失败时事件已经错过
    const im=new Image();
    im.alt=name;
    im.onerror=()=>tip('图片加载失败','可能网络不通，或该文件刚上传、索引尚未刷新<br>请稍后重试，或点右下角「新窗口打开」');
    im.onclick=()=>im.classList.toggle('big');      // 点击在「适应窗口 / 原始尺寸」间切换
    im.src=url;
    bd.appendChild(im);
    const hint=document.createElement('span');
    hint.className='pv-hint'; hint.textContent='点击图片可放大查看';
    document.querySelector('.pv-ft').prepend(hint);
  }else if(PDF_RE.test(name)){
    const f=document.createElement('iframe');
    f.title=name; f.src=pagesUrl(it.path);
    bd.appendChild(f);
  }else if(TXT_RE.test(name)){
    // 纯文本走 fetch 直出：raw 的 application/json 等在 iframe 里会被浏览器拦成下载
    const pre=document.createElement('pre');
    pre.className='pv-code'; pre.textContent='加载中…';
    bd.appendChild(pre);
    readTextPreview(url).then(t=>{pre.textContent=t;})
      .catch(e=>tip('无法预览该文本文件','读取失败：'+esc(e.message)+'<br>请点右下角「下载查看」'));
  }else if(OFFICE_RE.test(name)){
    tip('Office 文档不能在浏览器里直接打开','Word / Excel / PPT 需要下载后用本地软件查看<br>点右下角「下载查看」即可');
  }else{
    tip('该格式不支持在线预览','请下载后查看<br>点右下角「下载查看」');
  }

  const onKey=e=>{if(e.key==='Escape')close();};
  const close=()=>{root.innerHTML='';document.removeEventListener('keydown',onKey);};
  document.getElementById('pvX').onclick=close;
  document.getElementById('pvDl').onclick=e=>{e.preventDefault();downloadUrl(url,name);};
  root.querySelector('.pv-mask').onclick=e=>{if(e.target.classList.contains('pv-mask'))close();};
  document.addEventListener('keydown',onKey);
}

/* 弹窗 */
function modal(title,bodyHtml,onOk,okLabel='确定',danger=false){
  if(writing)return;
  const root=document.getElementById('modalRoot');
  root.innerHTML='<div class="modal-mask"><div class="modal"><h3>'+esc(title)+'</h3><div class="bd">'+bodyHtml+'</div>'+
    '<div class="ft"><button class="btn" id="mCancel">取消</button><button class="btn '+(danger?'solid-danger':'primary')+'" id="mOk">'+esc(okLabel)+'</button></div></div></div>';
  const cancel=document.getElementById('mCancel'),confirm=document.getElementById('mOk');
  cancel.onclick=()=>{if(!writing)root.innerHTML='';};
  root.querySelector('.modal-mask').onclick=e=>{if(e.target.classList.contains('modal-mask'))cancel.click();};
  confirm.onclick=async()=>{
    if(confirm.disabled || writing)return;
    confirm.disabled=cancel.disabled=true;
    try {if(await onOk(root)!==false)root.innerHTML='';}
    finally {confirm.disabled=cancel.disabled=false;}
  };
}
async function save(operation,message){
  if(writing||!request)return false;
  const controls=['newFolderBtn','uploadBtn','reindexBtn','logoutBtn'].map(id=>document.getElementById(id));
  const progress=document.getElementById('progress');
  writing=true;controls.forEach(b=>b.disabled=true);
  clearErr();progress.classList.remove('hidden');progress.textContent='正在准备提交…';
  try{
    await publishChange(request,operation,message,text=>{progress.textContent=text;});
    treeCache=null;
    toast('已提交，公开目录将在站点发布后更新');
    await load();
    return true;
  }catch(error){showErr(error.message);toast(error.message);return false;}
  finally{writing=false;controls.forEach(b=>b.disabled=false);progress.classList.add('hidden');}
}
function newFolder(){
  modal('新建文件夹','<label for="mName">文件夹名称</label><input id="mName" placeholder="例如：2026年体系文件">',async root=>{
    const name=root.querySelector('#mName').value.trim();
    if(!validSegment(name)){toast('请输入有效的单个文件夹名称');return false;}
    try{return await save({kind:'mkdir',to:writePath(pathOf(name))},'新建文件夹：'+name);}
    catch(e){toast(e.message);return false;}
  },'创建');
  setTimeout(()=>document.getElementById('mName')?.focus(),50);
}
function renameItem(it){
  modal('重命名','<label for="mName">新名称</label><input id="mName" value="'+esc(it.name)+'">',async root=>{
    const name=root.querySelector('#mName').value.trim();
    if(!validSegment(name)){toast('请输入有效的单个名称');return false;}
    if(name===it.name)return true;
    try{
      const to=writePath(it.path.slice(0,it.path.lastIndexOf('/')+1)+name);
      return await save({kind:'rename',from:it.path,to,sha:it.sha},'重命名：'+it.name+' → '+name);
    }catch(e){toast(e.message);return false;}
  },'保存');
  setTimeout(()=>document.getElementById('mName')?.select(),50);
}
function deleteItem(it){
  modal('删除确认','<p>确定删除 <b>'+esc(it.name)+'</b> 吗？'+(it.type==='dir'?'<br>会一并移除该文件夹及其子目录。':'')+'</p>',
    ()=>save({kind:'delete',from:it.path,sha:it.sha},'删除：'+it.name),'确认删除',true);
}

/* 上传 */
function uploadFiles(files){
  const selected=Array.from(files,file=>({path:pathOf(file.name),file}));
  if(!selected.length)return;
  modal('确认公开上传','<p>将 '+selected.length+' 个文件发布到公开资料库。</p><p>单文件最多 25 MB，每批最多 50 个文件且合计不超过 100 MB。</p>',
    ()=>save({kind:'upload',files:selected},'上传 '+selected.length+' 个档案文件'),'上传');
}
document.getElementById('newFolderBtn').onclick=newFolder;
document.getElementById('uploadBtn').onclick=()=>document.getElementById('fileInput').click();
document.getElementById('reindexBtn').onclick=()=>save({kind:'reindex'},'重建公开文件目录索引');
document.getElementById('fileInput').onchange=e=>{uploadFiles(e.target.files);e.target.value='';};
const dz=document.getElementById('dropzone');
dz.addEventListener('click',()=>document.getElementById('fileInput').click());
dz.addEventListener('dragover',e=>{e.preventDefault();dz.classList.add('over');});
dz.addEventListener('dragleave',()=>dz.classList.remove('over'));
dz.addEventListener('drop',e=>{e.preventDefault();dz.classList.remove('over');uploadFiles(e.target.files);});

/* 左侧树 */
async function buildTree(){
  const {tree,truncated}=await request('/git/trees/'+BRANCH+'?recursive=1');
  if(truncated||!Array.isArray(tree))throw new Error('GitHub 未返回完整文件树');
  const folders=new Map(), roots=[];
  for(const entry of tree){
    if(entry.type!=='tree'||!validPath(entry.path))continue;
    const relative=entry.path.slice(ROOT.length+1);
    folders.set(relative,{name:relative.split('/').at(-1),path:relative,children:[]});
  }
  for(const [relative,folder] of folders){
    const parent=folders.get(relative.slice(0,relative.lastIndexOf('/')));
    (parent?parent.children:roots).push(folder);
  }
  for(const folder of folders.values())folder.children.sort((a,b)=>nameCmp(a.name,b.name));
  return roots.sort((a,b)=>nameCmp(a.name,b.name));
}
function renderTreeItems(nodes,container){
  nodes.forEach(n=>{
    const item=document.createElement('div');item.className='tree-item'+(path===n.path?' active':'');
    const hasKids=n.children&&n.children.length;
    item.innerHTML='<span class="tw">'+(hasKids?ico('i-right','ar'):'')+'</span>'+ico('i-folder','fld')+'<span class="tx">'+esc(n.name)+'</span>';
    item.onclick=()=>{path=n.path;closeDrawer();load();};
    container.appendChild(item);
    const arrow=item.querySelector('.ar');
    if(hasKids){
      const kids=document.createElement('div');kids.className='tree-children hidden';
      renderTreeItems(n.children,kids);
      item.after(kids);
      arrow.onclick=e=>{e.stopPropagation();kids.classList.toggle('hidden');arrow.classList.toggle('open');};
    }
  });
}
async function renderTree(){
  const el=document.getElementById('tree');
  const pending=treeCache??=buildTree();
  let folders;
  try{folders=await pending;}
  catch(error){if(treeCache===pending)treeCache=null;throw error;}
  if(treeCache!==pending)return;
  el.innerHTML='';
  const root=document.createElement('div');root.className='tree-item'+(path===''?' active':'');
  root.innerHTML='<span class="tw"></span>'+ico('i-home','fld')+'<span class="tx">全部文件</span>';
  root.onclick=()=>{path='';closeDrawer();load();};
  el.appendChild(root);
  renderTreeItems(folders,el);
  const active=el.querySelector('.tree-item.active');
  if(active&&active!==root){let p=active.parentElement;while(p&&p.classList&&p.classList.contains('tree-children')){p.classList.remove('hidden');const prev=p.previousElementSibling;if(prev)prev.querySelector('.ar')?.classList.add('open');p=p.parentElement;}}
}
