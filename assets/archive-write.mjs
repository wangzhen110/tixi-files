import {API, BRANCH, ROOT, REPO, fetchArchive, validPath, normalizeCatalog} from './archive.mjs';

const MAX_FILE = 25 * 1024 * 1024;
const MAX_BATCH = 100 * 1024 * 1024;
const UPLOAD_TYPES = /\.(pdf|docx?|xlsx?|pptx?|wps|et|dps|od[ftsp]|rtf|txt|md|csv|json|ya?ml|log|ini|png|jpe?g|gif|webp|bmp|avif|zip|7z|rar)$/i;
const itemsIn = (tree, name) => tree.filter(row => row.path === name || row.path.startsWith(name+'/'));
const marker = p => p.endsWith('/.gitkeep');

export function writePath(p) {
  if (!validPath(p) || p.split('/').slice(1).some(name => /^\./.test(name) || /[<>:"|?*]|[ .]$/.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name))) {
    throw new Error('名称无效。请去掉特殊字符、开头的点和末尾的空格');
  }
  if (new TextEncoder().encode(p.split('/').at(-1)).length > 255) throw new Error('名称过长');
  return p;
}

function safeFile(p) {
  if (!UPLOAD_TYPES.test(p)) throw new Error('该文件类型不能新增到公开站点');
}

function readFiles(tree) {
  return tree.filter(row => validPath(row.path) && (row.type === 'tree' || (row.type === 'blob' && /^100(?:644|755)$/.test(row.mode))));
}

export function planChange(tree, operation, now) {
  const {kind,from,to} = operation;
  if (!['mkdir','upload','replace','rename','delete','reindex'].includes(kind)) throw new Error('未知文件操作');
  const removed = new Set(), added = [];
  const existing = new Map(tree.map(row => [row.path,row]));
  function checkFree(p) {
    if (existing.has(p) || added.some(item=>item.path===p)) throw new Error('已有同名文件或文件夹');
    const parent = p.slice(0,p.lastIndexOf('/'));
    if (parent !== ROOT && existing.get(parent)?.type !== 'tree') throw new Error('上级文件夹已不存在，请刷新');
  }
  if (kind === 'mkdir') {
    writePath(to);checkFree(to);
    added.push({path:to+'/.gitkeep',mode:'100644',type:'blob',content:'',size:0});
  }
  if (kind === 'upload' || kind === 'replace') {
    if (kind === 'replace' && operation.files.length !== 1) throw new Error('替换仅支持一个文件');
    if (!operation.files.length || operation.files.length > 50) throw new Error('每批可上传 1 至 50 个文件');
    let total = 0;
    for (const {path,file} of operation.files) {
      writePath(path);safeFile(path);
      if (kind === 'upload') checkFree(path);
      else {
        const source = existing.get(path);
        if (source?.type !== 'blob' || source.mode !== '100644' || !operation.sha || source.sha !== operation.sha) {
          throw new Error('文件已被其他人修改或不支持替换，请刷新后重试');
        }
      }
      if (file.size > MAX_FILE) throw new Error(file.name+' 超过单文件 25 MB 限制');
      total += file.size;
      if (total > MAX_BATCH) throw new Error('每批文件总量最多 100 MB');
      added.push({path,mode:'100644',type:'blob',file,size:file.size});
    }
  }
  if (kind === 'rename' || kind === 'delete') {
    if (!validPath(from) || marker(from)) throw new Error('文件路径不正确');
    const source = existing.get(from);
    if (!source || !operation.sha || source.sha !== operation.sha) throw new Error('文件已被其他人修改，请刷新后重试');
    const subtree = itemsIn(tree,from);
    if (subtree.some(r => r.type !== 'tree' && !(r.type === 'blob' && /^100(?:644|755)$/.test(r.mode)))) {
      throw new Error('目录含有特殊文件，请通过 Git 维护');
    }
    if (kind === 'rename') {
      writePath(to);checkFree(to);
      if (to.startsWith(from+'/')) throw new Error('不能移动至自身的子目录');
      for (const row of subtree) {
        if (row.type === 'blob' && !marker(row.path)) safeFile(to+row.path.slice(from.length));
      }
      // Reusing the directory tree SHA preserves all nested files in a single entry.
      added.push({...source,path:to});
    }
    removed.add(from);
  }
  const retained = readFiles(tree).filter(row => !removed.size || (row.path!==from && !row.path.startsWith(from+'/')));
  const virtual = retained.slice();
  for (const row of added) {
    virtual.push(row);
    if (kind==='rename' && row.type==='tree') {
      for (const child of itemsIn(tree,from)) {
        if (child.path!==from) virtual.push({...child,path:to+child.path.slice(from.length)});
      }
    }
  }
  // Keep the remaining directory visible when its last entry is removed.
  if (removed.size) {
    const parent = from.slice(0,from.lastIndexOf('/'));
    if (!virtual.some(row=>row.path.startsWith(parent+'/'))) {
      const keep = {path:parent+'/.gitkeep',mode:'100644',type:'blob',content:'',size:0};
      added.push(keep);virtual.push(keep);
    }
  }
  const finalDocs = new Map();
  const addedPaths = new Set(added.map(row=>row.path));
  for (const row of virtual) {
    if (!validPath(row.path)) continue;
    if (!marker(row.path)) finalDocs.set(row.path,{p:row.path,t:row.type==='tree'?'d':'f',s:row.size||0,
      mt:addedPaths.has(row.path) || (kind==='rename' && row.path.startsWith(to+'/')) ? now : ''});
    let parent = row.path.slice(0,row.path.lastIndexOf('/'));
    while (parent!==ROOT) {
      if (!finalDocs.has(parent)) finalDocs.set(parent,{p:parent,t:'d',s:0});
      parent = parent.slice(0,parent.lastIndexOf('/'));
    }
  }
  const deletion = [...removed].map(path=>({path,mode:existing.get(path).mode,type:existing.get(path).type,sha:null}));
  return {added,deletion,items:[...finalDocs.values()].sort((a,b)=>a.p<b.p?-1:a.p>b.p?1:0)};
}

export function githubClient(token) {
  return async function request(route, method='GET', payload, {timeout=20000}={}) {
    const url = new URL(API + route);
    const repoPath = '/repos/'+REPO;
    if (url.origin !== 'https://api.github.com' || (url.pathname !== repoPath && !url.pathname.startsWith(repoPath+'/'))) throw new Error('GitHub 接口地址无效');
    const {response,body} = await fetchArchive(url,{method,headers:{...(token?{Authorization:'Bearer '+token}:{}),Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28','Content-Type':'application/json'},
      body:payload===undefined?undefined:JSON.stringify(payload),redirect:'error',cache:'no-store'},timeout);
    if (!response.ok) {
      const status = response.status;
      const message = status===401?'GitHub 令牌无效或已过期':status===403?'GitHub 拒绝访问，请检查仓库权限或请求额度':status===409||status===422?'提交冲突或 GitHub 拒绝此操作，请刷新后确认': 'GitHub 请求失败（HTTP '+status+'）';
      throw Object.assign(new Error(message),{status});
    }
    return response.status===204?null:JSON.parse(body);
  };
}

function bytesToBase64(bytes) {
  const chunks = [];
  for (let i=0;i<bytes.length;i+=0x4000) chunks.push(String.fromCharCode(...bytes.subarray(i,i+0x4000)));
  return btoa(chunks.join(''));
}

export async function readArchiveSnapshot(request) {
  const ref = await request('/git/ref/heads/'+BRANCH);
  const head = await request('/git/commits/'+ref.object.sha);
  const snapshot = await request('/git/trees/'+head.tree.sha+'?recursive=1');
  if (snapshot.truncated || !Array.isArray(snapshot.tree)) throw new Error('GitHub 未返回完整文件树，已停止提交');
  return {headSha:ref.object.sha,treeSha:head.tree.sha,tree:snapshot.tree};
}

export async function publishChange(request, operation, message, progress = () => {}, expectedHead) {
  const {headSha,treeSha,tree} = await readArchiveSnapshot(request);
  if (expectedHead && headSha !== expectedHead) throw Object.assign(new Error('仓库已更新，请重新预览'),{status:409});
  const now = new Date().toISOString();
  const changes = planChange(tree,operation,now);
  let dates = new Map();
  try {
    const catalog = await request('/contents/catalog.json?ref='+headSha);
    if (catalog.content) {
      const bytes = Uint8Array.from(atob(catalog.content.replace(/\s/g,'')),char=>char.charCodeAt(0));
      dates = new Map(normalizeCatalog(JSON.parse(new TextDecoder().decode(bytes))).items.map(row=>[row.p,row.mt]));
    }
  } catch (error) {
    if (error.status && error.status!==404) throw error;
  }
  const writes = [];
  for (const row of changes.added) {
    const {path,mode,type,sha,content,file} = row;
    if (file) {
      progress('准备上传 '+file.name);
      const blob = await request('/git/blobs','POST',{encoding:'base64',content:bytesToBase64(new Uint8Array(await file.arrayBuffer()))},{timeout:120000});
      writes.push({path,mode,type,sha:blob.sha});
    } else writes.push(sha?{path,mode,type,sha}:{path,mode,type,content});
  }
  const items = changes.items.map(row => ({...row,mt:row.t==='f'?(row.mt||dates.get(row.p)||''):''}));
  const catalog = normalizeCatalog({generatedAt:now,items});
  const updated = await request('/git/trees','POST',{base_tree:treeSha,tree:[...changes.deletion,...writes,
    {path:'catalog.json',mode:'100644',type:'blob',content:JSON.stringify(catalog)+'\n'}]});
  const commit = await request('/git/commits','POST',{message,tree:updated.sha,parents:[headSha]});
  try {
    await request('/git/refs/heads/'+BRANCH,'PATCH',{sha:commit.sha,force:false});
  } catch (error) {
    const confirmed = await request('/git/ref/heads/'+BRANCH).catch(()=>null);
    if (confirmed?.object.sha !== commit.sha) throw error;
  }
  return commit.sha;
}
