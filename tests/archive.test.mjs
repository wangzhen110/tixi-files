import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {archiveUrl, escapeHtml, normalizeCatalog, readTextPreview} from '../assets/archive.mjs';
import {planChange, publishChange, writePath} from '../assets/archive-write.mjs';

const now = '2026-12-03T08:00:00.000Z';
const tree = (path, sha) => ({path,sha,mode:'040000',type:'tree'});
const blob = (path, sha, size=1) => ({path,sha,size,mode:'100644',type:'blob'});
const snapshot = [tree('files','root'), tree('files/体系','a'), tree('files/体系/记录','b'),
  blob('files/体系/记录/表单.pdf','c'), tree('files/空目录','d'), blob('files/空目录/.gitkeep','e',0)];

test('accepts the published catalog format and encodes Chinese folder links', () => {
  const raw = JSON.parse(readFileSync(new URL('../catalog.json',import.meta.url),'utf8'));
  assert.deepEqual(normalizeCatalog(raw),{generatedAt:raw.generatedAt,items:raw.items.map(row=>({mt:'',...row}))});
  assert.equal(archiveUrl('files/体系/记录 1.pdf','https://example.test/tixi-files/'),
    'https://example.test/tixi-files/files/%E4%BD%93%E7%B3%BB/%E8%AE%B0%E5%BD%95%201.pdf');
  assert.equal(escapeHtml('表单 "A" & B'),'表单 &quot;A&quot; &amp; B');
});

test('rejects invalid archive paths, duplicate entries and absent parents', () => {
  assert.throws(()=>archiveUrl('files/../catalog.json'),/路径/);
  assert.throws(()=>writePath('files/AUX.txt'),/名称/);
  assert.throws(()=>normalizeCatalog({items:[{p:'files/a/b',t:'f'}]}),/上级/);
  assert.throws(()=>normalizeCatalog({items:[{p:'files/a',t:'d'},{p:'files/a',t:'d'}]}),/重复/);
});

test('renames a nested folder by reusing its tree and updating every index path', () => {
  const result=planChange(snapshot,{kind:'rename',from:'files/体系',to:'files/新体系',sha:'a'},now);
  assert.deepEqual(result.added,[tree('files/新体系','a')]);
  assert.deepEqual(result.deletion,[tree('files/体系',null)]);
  assert.deepEqual(result.items.map(x=>x.p),['files/新体系','files/新体系/记录','files/新体系/记录/表单.pdf','files/空目录']);
  assert.equal(result.items.find(x=>x.t==='f').mt,now);
});

test('deleting the last nested item retains its parent in the catalog', () => {
  const result=planChange(snapshot,{kind:'delete',from:'files/体系/记录',sha:'b'},now);
  assert.equal(result.added[0].path,'files/体系/.gitkeep');
  assert.deepEqual(result.items.map(x=>x.p),['files/体系','files/空目录']);
});

test('validates the full batch before preparing uploads', () => {
  const file = new File(['report'],'报告.txt');
  assert.throws(()=>planChange(snapshot,{kind:'mkdir',to:'files/体系'},now),/同名/);
  assert.throws(()=>planChange(snapshot,{kind:'upload',files:[{path:'files/a.txt',file},{path:'files/a.txt',file}]},now),/同名/);
  assert.throws(()=>planChange(snapshot,{kind:'upload',files:[{path:'files/报告.html',file}]},now),/类型/);
  assert.throws(()=>planChange(snapshot,{kind:'upload',files:[{path:'files/报告.txt',file:{name:'报告.txt',size:26*1024*1024}}]},now),/25 MB/);
  assert.throws(()=>planChange(snapshot,{kind:'rename',from:'files/体系',to:'files/新体系',sha:'old'},now),/修改/);
});

function fakeGitHub({headAfter, refError, blobError, truncated}={}) {
  const calls=[];
  let headReads=0;
  async function request(route,method='GET',body){
    calls.push({route,method,body});
    if(route==='/git/ref/heads/main')return {object:{sha:headReads++ ? headAfter ?? 'base' : 'base'}};
    if(route==='/git/commits/base')return {tree:{sha:'baseTree'}};
    if(route==='/git/trees/baseTree?recursive=1')return {tree:snapshot,truncated};
    if(route.startsWith('/contents/catalog.json'))throw Object.assign(new Error('Absent'),{status:404});
    if(route==='/git/blobs') {if(blobError)throw blobError;return {sha:'blob'};}
    if(route==='/git/trees')return {sha:'newTree'};
    if(route==='/git/commits')return {sha:'newCommit'};
    if(route==='/git/refs/heads/main') {if(refError)throw refError;return {object:{sha:'newCommit'}};}
    throw new Error('Unexpected mocked route '+route);
  }
  return {calls,request};
}

test('publishes the new files and catalog together with a single branch update', async () => {
  const client=fakeGitHub();
  const file=new File(['archive content'],'新增.txt');
  const change={kind:'upload',files:[{path:'files/新增.txt',file}]};
  assert.equal(await publishChange(client.request,change,'Add document'),'newCommit');
  assert.equal(client.calls.filter(r=>r.method==='PATCH').length,1);
  const entries=client.calls.find(r=>r.route==='/git/trees').body.tree;
  assert.equal(entries.find(r=>r.path==='files/新增.txt').sha,'blob');
  const catalog=JSON.parse(entries.find(r=>r.path==='catalog.json').content);
  assert.ok(catalog.items.some(r=>r.p==='files/新增.txt'&&r.s===15));
  assert.deepEqual(client.calls.at(-1).body,{sha:'newCommit',force:false});
});

test('does not publish after failed uploads or a truncated tree', async () => {
  const file = new File(['report'],'报告.txt');
  for (const options of [{blobError:new Error('Upload failed')},{truncated:true}]) {
    const client=fakeGitHub(options);
    await assert.rejects(publishChange(client.request,{kind:'upload',files:[{path:'files/报告.txt',file}]},'Upload'));
    assert.ok(!client.calls.some(r=>r.route==='/git/commits' || r.method==='PATCH'));
  }
});

test('surfaces concurrent changes and confirms a lost response only for its own commit', async () => {
  const conflict=new Error('Conflict');
  const fail=fakeGitHub({headAfter:'otherCommit',refError:conflict});
  await assert.rejects(publishChange(fail.request,{kind:'reindex'},'Refresh'),{message:'Conflict'});
  const confirmed=fakeGitHub({headAfter:'newCommit',refError:new Error('Connection interrupted')});
  assert.equal(await publishChange(confirmed.request,{kind:'reindex'},'Refresh'),'newCommit');
});

test('large text previews stop after the display limit', async () => {
  const data = 'a'.repeat(210000);
  const text = await readTextPreview('data:text/plain,'+data);
  assert.ok(text.startsWith('a'.repeat(200000)) && text.endsWith('（仅显示前 20 万字符）'));
});
