export const ROOT = 'files';
export const REPO = 'wangzhen110/tixi-files';
export const BRANCH = 'main';
export const API = 'https://api.github.com/repos/' + REPO;
export const RAW = 'https://raw.githubusercontent.com/' + REPO + '/' + BRANCH + '/';

export function validSegment(value) {
  return typeof value === 'string' && value.length > 0 && value !== '.' && value !== '..' &&
    !/[\x00-\x1f\x7f/\\]/.test(value) && !/[\uD800-\uDFFF]/u.test(value);
}

export function validPath(value) {
  return typeof value === 'string' && value.startsWith(ROOT + '/') && value.split('/').every(validSegment);
}

export const encodePath = value => value.split('/').map(encodeURIComponent).join('/');

export function archiveUrl(value, base = RAW) {
  if (!validPath(value)) throw new Error('文件路径不正确');
  return new URL(encodePath(value),base).href;
}

export function escapeHtml(value) {
  const entities = {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'};
  return String(value).replace(/[&<>"']/g, c => entities[c]);
}

export function normalizeCatalog(source) {
  if (!Array.isArray(source?.items)) throw new Error('目录索引格式不正确');
  const seen = new Set();
  const items = source.items.map(row => {
    if (!validPath(row?.p) || !['f','d'].includes(row.t) || seen.has(row.p)) {
      throw new Error('目录索引包含无效路径或重复条目');
    }
    seen.add(row.p);
    return {p:row.p,n:row.p.split('/').at(-1),t:row.t,
      s:Number.isSafeInteger(row.s) && row.s >= 0 ? row.s : 0,
      mt:typeof row.mt === 'string' && Number.isFinite(Date.parse(row.mt)) ? row.mt : ''};
  }).filter(row => row.n !== '.gitkeep');
  const directories = new Set(items.filter(row => row.t === 'd').map(row => row.p));
  if (items.some(row => {
    const parent = row.p.slice(0,row.p.lastIndexOf('/'));
    return parent !== ROOT && !directories.has(parent);
  })) throw new Error('目录索引缺少上级文件夹');
  return {generatedAt:typeof source.generatedAt === 'string' ? source.generatedAt : '',items};
}

export async function fetchArchive(url, {as, ...options} = {}, timeout = 12000) {
  const controller = new AbortController();
  const parent = options.signal;
  const abort = () => controller.abort(parent.reason);
  if (parent?.aborted) abort();
  else parent?.addEventListener('abort',abort,{once:true});
  const id = setTimeout(() => controller.abort(new Error('请求超时，请重试')), timeout);
  try {
    const response = await fetch(url, {...options,signal:controller.signal});
    const body = await (as === 'blob' ? response.blob() : response.text());
    return {response,body};
  } finally {clearTimeout(id);parent?.removeEventListener('abort',abort);}
}

export async function downloadFile(url, name) {
  const {response,body} = await fetchArchive(url,{as:'blob'},180000);
  if (!response.ok) throw new Error('HTTP '+response.status);
  const objectUrl = URL.createObjectURL(body);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl),30000);
}

export async function readTextPreview(url, signal) {
  const controller = new AbortController();
  const abort = () => controller.abort(signal.reason);
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort',abort,{once:true});
  const timeout = setTimeout(() => controller.abort(),12000);
  const decoder = new TextDecoder();
  const limit = 200000;
  let text = '', reader;
  try {
    const response = await fetch(url,{signal:controller.signal});
    if (!response.ok) throw new Error('HTTP '+response.status);
    if (!response.body) return '';
    reader = response.body.getReader();
    while (text.length <= limit) {
      const {value,done} = await reader.read();
      if (done) return text + decoder.decode();
      text += decoder.decode(value,{stream:true});
    }
    return text.slice(0,limit) + '\n\n……（仅显示前 20 万字符）';
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort',abort);
    if (reader) await reader.cancel().catch(()=>{});
  }
}
