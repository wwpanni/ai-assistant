import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
const login=async(base,password)=>{const response=await fetch(base+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password})});assert.equal(response.status,200);return (await response.json()).token;};
import {createApp} from '../server/main.mjs';
import {createRunner,safePath} from '../runner/main.mjs';
const password='test-client-secret-123456789012345678';
const runnerToken='test-runner-secret-123456789012345678';
const listen=server=>new Promise(resolve=>server.listen(0,'127.0.0.1',()=>resolve('http://127.0.0.1:'+server.address().port)));
async function waitFor(fn){for(let i=0;i<150;i++){const value=await fn();if(value)return value;await new Promise(r=>setTimeout(r,20));}throw new Error('等待超时');}
test('认证、共享会话、流式工具审批、真实文件执行及持久化',async t=>{
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'xiaozhan-test-'));
  const root=path.join(dataDir,'workspace');await fs.mkdir(root);
  const runner=createRunner({root,token:runnerToken});const runnerUrl=await listen(runner);
  const captured=[];
  const model=http.createServer(async(req,res)=>{
    let text='';for await(const c of req)text+=c;const request=JSON.parse(text);captured.push(request);
    res.writeHead(200,{'content-type':'text/event-stream'});
    const hasTool=request.messages.some(m=>m.role==='tool');
    const delta=hasTool?{content:'已完成，文件已保存。'}:{tool_calls:[{index:0,id:'call-write',type:'function',function:{name:'write_file',arguments:JSON.stringify({path:'hello.txt',content:'你好，NAS！'})}}]};
    const payload='data: '+JSON.stringify({choices:[{delta}]})+'\n\ndata: [DONE]\n\n';
    const bytes=Buffer.from(payload);res.write(bytes.subarray(0,17));res.end(bytes.subarray(17));
  });const modelUrl=await listen(model);
  const app=createApp({dataDir,password,runnerUrl,runnerToken});const base=await listen(app.server);const token=await login(base,password);
  t.after(async()=>{await app.close();await new Promise(r=>runner.close(r));await new Promise(r=>model.close(r));});
  const api=async(route,method='GET',body)=>{const response=await fetch(base+route,{method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});return {status:response.status,data:await response.json()};};
  assert.equal((await fetch(base+'/api/sessions')).status,401);
  assert.equal((await api('/api/settings','PUT',{baseUrl:modelUrl+'/v1',model:'mock',apiKey:'not-leaked'})).status,200);
  assert.equal(JSON.stringify((await api('/api/settings')).data).includes('not-leaked'),false);
  const {data:session}=await api('/api/sessions','POST',{});
  const {data:started}=await api('/api/sessions/'+session.id+'/messages','POST',{content:'创建文件'});
  const approval=await waitFor(async()=>{const {data:r}=await api('/api/runs/'+started.runId);return r.status==='waiting_approval'?r.approval:null;});
  await assert.rejects(fs.stat(path.join(root,'hello.txt')));
  assert.equal((await api('/api/runs/'+started.runId+'/approval','POST',{approved:true,approvalId:'stale'})).status,409);
  assert.equal((await api('/api/runs/'+started.runId+'/approval','POST',{approved:true,approvalId:approval.id})).status,200);
  const finished=await waitFor(async()=>{const {data:r}=await api('/api/runs/'+started.runId);return r.status==='completed'?r:null;});
  assert.match(finished.output,/已完成/);
  assert.equal(await fs.readFile(path.join(root,'hello.txt'),'utf8'),'你好，NAS！');
  assert.equal(captured[1].messages.at(-1).role,'tool');
  const view=(await api('/api/sessions/'+session.id)).data;
  assert.equal(view.messages.at(-1).content,'已完成，文件已保存。');
  const disk=JSON.parse(await fs.readFile(path.join(dataDir,'state.json'),'utf8'));assert.equal(disk.runs[started.runId].status,'completed');
  const page=await fetch(base+'/');assert.equal(page.status,200);assert.match(await page.text(),/AI助手/);
  assert.equal((await fetch(base+'/app.js')).status,200);
  assert.equal((await fetch(base+'/.env')).status,404);
  assert.equal((await fetch(base+'/state.json')).status,404);
});
test('拒绝审批不执行工具，取消任务终止等待',async t=>{
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'xiaozhan-deny-'));
  let callCount=0;
  const model=http.createServer(async(req,res)=>{
    let text='';for await(const c of req)text+=c;const b=JSON.parse(text);
    const delta=b.messages.some(m=>m.role==='tool')?{content:'操作未执行'}:{tool_calls:[{index:0,id:'call-1',function:{name:'run_command',arguments:'{"command":"echo test"}'}}]};
    res.writeHead(200,{'content-type':'text/event-stream'});res.end('data: '+JSON.stringify({choices:[{delta}]})+'\n\n');
  });const modelUrl=await listen(model);
  const runner=http.createServer((req,res)=>{callCount++;res.end('{}');});const runnerUrl=await listen(runner);
  const app=createApp({dataDir,password,runnerUrl,runnerToken});const base=await listen(app.server);const token=await login(base,password);
  t.after(async()=>{await app.close();await new Promise(r=>model.close(r));await new Promise(r=>runner.close(r));});
  const api=async(route,method='GET',body)=>{const r=await fetch(base+route,{method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});return r.json();};
  await api('/api/settings','PUT',{baseUrl:modelUrl,model:'mock',apiKey:'test'});
  for(const action of ['deny','cancel']){
    const s=await api('/api/sessions','POST',{});
    let start;
    if(action==='deny'){
      const results=await Promise.all([api(`/api/sessions/${s.id}/messages`,'POST',{content:'运行命令'}),api(`/api/sessions/${s.id}/messages`,'POST',{content:'并发命令'})]);
      assert.equal(results.filter(r=>r.runId).length,1);assert.equal(results.filter(r=>r.error).length,1);start=results.find(r=>r.runId);
    }else start=await api(`/api/sessions/${s.id}/messages`,'POST',{content:'运行命令'});
    const approval=await waitFor(async()=>{const r=await api('/api/runs/'+start.runId);return r.approval;});
    const blocked=await api('/api/model','POST',{model:'other'});assert.match(blocked.error,/当前任务/);assert.equal(app.state.settings.model,'mock');
    const blockedSettings=await api('/api/settings','PUT',{baseUrl:modelUrl,model:'other'});assert.match(blockedSettings.error,/当前任务/);
    if(action==='deny')await api(`/api/runs/${start.runId}/approval`,'POST',{approved:false,approvalId:approval.id});else await api(`/api/runs/${start.runId}/cancel`,'POST',{});
    await waitFor(async()=>['completed','cancelled'].includes((await api('/api/runs/'+start.runId)).status));
  }
  assert.equal(callCount,0);
});
test('文件工具拒绝越界路径和符号链接',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'xiaozhan-path-'));
  await assert.rejects(safePath(root,'../secret'));
  await assert.rejects(safePath(root,path.resolve(root,'file')));
  assert.equal(await safePath(root,'docs/a.txt'),path.join(await fs.realpath(root),'docs/a.txt'));
  if(process.platform!=='win32'){await fs.symlink(os.tmpdir(),path.join(root,'link'));await assert.rejects(safePath(root,'link/secret'));}
});
