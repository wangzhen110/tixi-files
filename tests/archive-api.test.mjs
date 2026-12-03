import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { createArchiveServer } from '../tools/archive-api.mjs';

const key = 'synthetic_test_key_for_archive_api_0123456';
const tree = [
  {path:'files',type:'tree',mode:'040000',sha:'files-tree'},
  {path:'files/制度',type:'tree',mode:'040000',sha:'folder'},
  {path:'files/制度/说明.txt',type:'blob',mode:'100644',sha:'file',size:6},
  {path:'index.html',type:'blob',mode:'100644',sha:'site',size:10},
];

async function fixture(t, canWrite=true) {
  let head='base';
  const writes=[];
  async function request(route,method='GET',body) {
    if(method!=='GET')writes.push({route,method,body});
    if(route==='/git/ref/heads/main')return {object:{sha:head}};
    if(route.startsWith('/git/commits/'))return {tree:{sha:'tree'}};
    if(route==='/git/trees/tree?recursive=1')return {tree};
    if(route.startsWith('/contents/catalog.json'))throw Object.assign(new Error('Absent'),{status:404});
    if(route==='/git/blobs')return {sha:'newBlob'};
    if(route==='/git/trees')return {sha:'newTree'};
    if(route==='/git/commits')return {sha:'newCommit'};
    if(route==='/git/refs/heads/main') {head=body.sha;return {object:{sha:head}};}
    throw new Error('Unexpected mocked route '+route);
  }
  const server=createArchiveServer({key,request,canWrite});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise((resolve,reject)=>server.close(err=>err?reject(err):resolve())));
  const base='http://127.0.0.1:'+server.address().port+'/v1';
  async function call(path, body, extra={}) {
    const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json',...extra},body:body===undefined?undefined:JSON.stringify(body)});
    return [r.status,await r.json()];
  }
  return {call,writes,changeHead(){head='anotherCommit';}};
}

test('requires a local API key, rejects browser origins and restricts listing to archives',async t=>{
  const {call}=await fixture(t,false);
  assert.equal((await call('/health',undefined,{Authorization:'Bearer wrong'}))[0],401);
  assert.equal((await call('/health',undefined,{Origin:'https://example.test'}))[0],403);
  assert.deepEqual(await call('/health'),[200,{status:'ready',canWrite:false}]);
  const [status,result]=await call('/files?'+new URLSearchParams({q:'说明'}));
  assert.equal(status,200);
  assert.deepEqual(result.items.map(x=>x.path),['files/制度/说明.txt']);
  assert.equal((await call('/preview',{action:'delete',path:'files/制度/说明.txt'}))[0],403);
});

test('commits replacement and catalog together only after confirmation',async t=>{
  const {call,writes}=await fixture(t);
  const [status,preview]=await call('/preview',{action:'replace',path:'files/制度/说明.txt',contentBase64:'YWJjZA=='});
  assert.equal(status,200);
  assert.deepEqual(preview.affectedPaths,['files/制度/说明.txt']);
  assert.equal(writes.length,0);
  assert.equal((await call('/apply',{previewId:preview.previewId}))[0],400);
  assert.equal(writes.length,0);
  const [applied,result]=await call('/apply',{previewId:preview.previewId,confirm:true});
  assert.equal(applied,200);
  assert.equal(result.commit,'newCommit');
  const entries=writes.find(entry=>entry.route==='/git/trees').body.tree;
  assert.equal(entries.find(row=>row.path==='files/制度/说明.txt').sha,'newBlob');
  const indexed=JSON.parse(entries.find(row=>row.path==='catalog.json').content).items;
  assert.equal(indexed.find(row=>row.p==='files/制度/说明.txt').s,4);
  assert.equal(writes.filter(entry=>entry.method==='PATCH').length,1);
  assert.equal((await call('/apply',{previewId:preview.previewId,confirm:true}))[0],409);
});

test('rejects invalid scope and stale revisions, and discards unwanted plans',async t=>{
  const {call,writes,changeHead}=await fixture(t);
  assert.equal((await call('/preview',{action:'delete',path:'index.html'}))[0],400);
  const [,first]=await call('/preview',{action:'delete',path:'files/制度'});
  assert.equal(first.affectedCount,2);
  assert.deepEqual(await call('/discard',{previewId:first.previewId}),[200,{discarded:true}]);
  assert.equal((await call('/apply',{previewId:first.previewId,confirm:true}))[0],409);
  const [,second]=await call('/preview',{action:'rename',path:'files/制度',to:'files/资料'});
  changeHead();
  assert.equal((await call('/apply',{previewId:second.previewId,confirm:true}))[0],409);
  assert.equal(writes.length,0);
});

test('previews and submits folder moves and deletions as single commits',async t=>{
  for (const [action,to] of [['move','files/归档'],['delete',undefined]]) {
    const {call,writes}=await fixture(t);
    const [status,preview]=await call('/preview',{action,path:'files/制度',to});
    assert.equal(status,200);
    assert.deepEqual(preview.affectedPaths,['files/制度','files/制度/说明.txt']);
    assert.equal(writes.length,0);
    assert.equal((await call('/apply',{previewId:preview.previewId,confirm:true}))[0],200);
    const entries=writes.find(entry=>entry.route==='/git/trees').body.tree;
    assert.equal(entries.find(row=>row.path==='files/制度').sha,null);
    if (to) assert.equal(entries.find(row=>row.path===to).sha,'folder');
    const catalog=JSON.parse(entries.find(row=>row.path==='catalog.json').content);
    assert.deepEqual(catalog.items.map(row=>row.p),to?[to,to+'/说明.txt']:[]);
    assert.equal(writes.filter(entry=>entry.method==='PATCH').length,1);
  }
});
