import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { ROOT, archiveUrl, validPath } from '../assets/archive.mjs';
import { githubClient, planChange, publishChange, readArchiveSnapshot } from '../assets/archive-write.mjs';

const MAX_FILE = 25 * 1024 * 1024;
const MAX_BODY = Math.ceil(MAX_FILE / 3) * 4 + 4096;
const PLAN_TTL = 5 * 60 * 1000;
const SITE = 'https://wangzhen110.github.io/tixi-files/';

function error(status, message) {
  return Object.assign(new Error(message), { status });
}

function send(response, status, body) {
  response.writeHead(status, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
  response.end(JSON.stringify(body));
}

async function json(req) {
  if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') throw error(415,'需要 application/json');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req.iterator({destroyOnReturn:false})) {
    bytes += chunk.length;
    if (bytes > MAX_BODY) { req.resume();throw error(413,'请求体过大'); }
    chunks.push(chunk);
  }
  try {return JSON.parse(Buffer.concat(chunks).toString('utf8'));}
  catch {throw error(400,'JSON 格式无效');}
}

function filePath(value) {
  if (typeof value !== 'string' || value.length > 1024 || !validPath(value) || value.split('/').slice(1).some(part => part.startsWith('.'))) {
    throw error(400,'请提供 files/ 内的档案路径');
  }
  return value;
}

function operation(input, tree) {
  const {action,path,to,contentBase64} = input ?? {};
  if (!['mkdir','upload','replace','move','rename','delete'].includes(action)) throw error(400,'不支持该操作');
  const target = filePath(path);
  const current = tree.find(row => row.path === target);
  if (action === 'mkdir') return {kind:'mkdir',to:target};
  if (action === 'move' || action === 'rename' || action === 'delete') {
    if (!current) throw error(404,'找不到该档案');
    return action === 'delete' ? {kind:'delete',from:target,sha:current.sha} : {kind:'rename',from:target,to:filePath(to),sha:current.sha};
  }
  if (typeof contentBase64 !== 'string' || contentBase64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(contentBase64)) throw error(400,'请提供标准 Base64 文件内容');
  const data = Buffer.from(contentBase64,'base64');
  if (data.toString('base64') !== contentBase64) throw error(400,'Base64 内容无效');
  if (data.length > MAX_FILE) throw error(413,'文件上限为 25 MiB');
  if (action === 'replace' && !current) throw error(404,'找不到要替换的文件');
  const file = new File([data],target.split('/').at(-1));
  return {kind:action,sha:current?.sha,files:[{path:target,file}]};
}

function listArchive(tree, params) {
  const folder = params.get('folder') || ROOT;
  if (folder!==ROOT) filePath(folder);
  const query = (params.get('q') || '').normalize('NFKC').toLowerCase().trim().slice(0,150);
  const limit = Number(params.get('limit') ?? 100), offset = Number(params.get('offset') ?? 0);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200 || !Number.isSafeInteger(offset) || offset < 0) throw error(400,'分页参数无效');
  const prefix=folder+'/';
  const filtered=tree.filter(row=>{
    if (!validPath(row.path) || !row.path.startsWith(prefix) || row.path.split('/').some(part=>part.startsWith('.'))) return false;
    if (row.type !== 'tree' && (row.type !== 'blob' || !/^100(?:644|755)$/.test(row.mode))) return false;
    const relative = row.path.slice(prefix.length);
    return query ? relative.normalize('NFKC').toLowerCase().includes(query) : !relative.includes('/');
  }).sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
  return {total:filtered.length,items:filtered.slice(offset,offset+limit).map(row=>({path:row.path,type:row.type==='tree'?'folder':'file',size:row.size??0,
    ...(row.type==='blob'?{url:archiveUrl(row.path,SITE)}:{})}))};
}

export function createArchiveServer({key, request, canWrite=true}) {
  if (typeof key!=='string' || !/^[A-Za-z0-9_-]{32,128}$/.test(key)) throw new Error('本地 API 密钥需要 32 至 128 位字母、数字、短横线或下划线');
  const credential=Buffer.from('Bearer '+key);
  const plans=new Map();
  let busy=false, preparing=false;
  const server=createServer(async (req,res)=>{
    try {
      const {port}=server.address();
      if (req.headers.host!==('127.0.0.1:'+port) || req.headers.origin) throw error(403,'请从本机 AI 客户端直接调用');
      const auth=Buffer.from(req.headers.authorization??'');
      if (auth.length!==credential.length || !timingSafeEqual(auth,credential)) throw error(401,'本地 API 密钥无效');
      if (!req.url?.startsWith('/') || req.url.startsWith('//')) throw error(400,'请求路径无效');
      const url=new URL(req.url,'http://127.0.0.1');
      if (req.method==='GET' && url.pathname==='/v1/health') return send(res,200,{status:'ready',canWrite});
      if (req.method==='GET' && url.pathname==='/v1/files') {
        const {headSha,tree}=await readArchiveSnapshot(request);
        return send(res,200,{revision:headSha,...listArchive(tree,url.searchParams)});
      }
      if (req.method==='POST' && url.pathname==='/v1/preview') {
        if (!canWrite) throw error(403,'服务以只读模式运行');
        if (preparing || plans.size>=4) throw error(429,'预览请求过多，请稍后重试');
        preparing=true;
        try {
          const input=await json(req);
          const {headSha,tree}=await readArchiveSnapshot(request);
          const next=operation(input,tree);
          try {planChange(tree,next,new Date().toISOString());}
          catch (failure) {throw error(400,failure.message);}
          const target=next.to??next.files?.[0]?.path??null;
          const affected = next.from ? tree.filter(row=>(row.path===next.from || row.path.startsWith(next.from+'/')) && !row.path.endsWith('/.gitkeep')).map(row=>row.path) : [target];
          const details={action:input.action,revision:headSha,source:next.from??null,target,
            affectedCount:affected.length,affectedPaths:affected.slice(0,100)};
          const id=randomBytes(24).toString('hex');
          const timer=setTimeout(()=>plans.delete(id),PLAN_TTL).unref();
          plans.set(id,{next,headSha,details,timer,expires:Date.now()+PLAN_TTL});
          return send(res,200,{previewId:id,expiresInSeconds:PLAN_TTL/1000,...details});
        } finally {preparing=false;}
      }
      if (req.method==='POST' && url.pathname==='/v1/discard') {
        const {previewId}=await json(req) ?? {};
        const plan=plans.get(previewId);
        if (plan) {clearTimeout(plan.timer);plans.delete(previewId);}
        return send(res,200,{discarded:!!plan});
      }
      if (req.method==='POST' && url.pathname==='/v1/apply') {
        if (!canWrite) throw error(403,'服务以只读模式运行');
        const body=await json(req);
        if (body?.confirm!==true) throw error(400,'请由操作者确认变更');
        const plan=plans.get(body.previewId);
        if (!plan || plan.expires<=Date.now()) throw error(409,'预览已过期或已使用，请重新预览');
        if (busy) throw error(409,'已有操作正在提交，请稍后重试');
        busy=true;
        clearTimeout(plan.timer);
        plans.delete(body.previewId);
        try {
          const commit=await publishChange(request,plan.next,'档案 API '+plan.details.action+' '+(plan.details.target??plan.details.source),undefined,plan.headSha);
          return send(res,200,{commit,...plan.details});
        } finally {busy=false;}
      }
      throw error(404,'找不到该接口');
    } catch (failure) {
      if (res.destroyed || res.headersSent) return;
      const status=Number.isInteger(failure.status)&&failure.status>=400&&failure.status<600?failure.status:502;
      send(res,status,{error:status===502?'请求未完成，请检查 GitHub 连接和仓库状态。':failure.message});
    }
  });
  server.on('close',()=>{for(const plan of plans.values())clearTimeout(plan.timer);plans.clear();});
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const {TIXI_API_KEY:key,TIXI_GITHUB_TOKEN:token,TIXI_API_PORT:configuredPort='4319'}=process.env;
    const port=Number(configuredPort);
    if (!Number.isInteger(port)||port<1||port>65535) throw new Error('API 端口无效');
    const server=createArchiveServer({key,request:githubClient(token),canWrite:!!token});
    server.on('error',failure=>{console.error('本地接口启动失败。'+failure.code);process.exitCode=1;});
    server.listen(port,'127.0.0.1',()=>console.log('http://127.0.0.1:'+port+'/v1 '+(token?'读写模式':'只读模式')));
  } catch (failure) {console.error(failure.message);process.exitCode=1;}
}
