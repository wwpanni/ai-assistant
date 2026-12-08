import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
const login=async(base,password)=>{const response=await fetch(base+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password})});assert.equal(response.status,200);return (await response.json()).token;};
import {createApp,imageContent} from '../server/main.mjs';
const dataUrl='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=';
const listen=s=>new Promise(r=>s.listen(0,'127.0.0.1',()=>r('http://127.0.0.1:'+s.address().port)));
test('图片格式、数量、体积校验及纯图片消息',()=>{
  assert.equal(imageContent('',[{dataUrl}])[0].image_url.url,dataUrl);
  assert.equal(imageContent('文字'),'文字');
  assert.throws(()=>imageContent('',[]));assert.throws(()=>imageContent('x',Array(5).fill({dataUrl})));
  for(const url of ['https://example.com/a.png','data:image/svg+xml;base64,PHN2Zz4=','data:image/png;base64,aGVsbG8='])assert.throws(()=>imageContent('x',[{dataUrl:url}]));
  assert.throws(()=>imageContent('x',[{dataUrl:'data:image/png;base64,'+Buffer.alloc(4*1024*1024+1).toString('base64')}]));
});
test('图片经认证上传、传递模型、磁盘分离保存及重启历史恢复',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'xiaozhan-images-'));const password='image-test-token-1234567890123456';let captured;
  const model=http.createServer(async(req,res)=>{let raw='';for await(const c of req)raw+=c;captured=JSON.parse(raw);res.writeHead(200,{'content-type':'text/event-stream'});res.end('data: '+JSON.stringify({choices:[{delta:{content:'看到了图片'}}]})+'\n\ndata: [DONE]\n\n');});const modelUrl=await listen(model);
  let app=createApp({dataDir:dir,password});let base=await listen(app.server);let token=await login(base,password);
  t.after(async()=>{await app.close();await new Promise(r=>model.close(r));});
  const api=async(route,method='GET',body)=>{const r=await fetch(base+route,{method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});return {status:r.status,data:await r.json()};};
  await api('/api/settings','PUT',{baseUrl:modelUrl,model:'vision-test',apiKey:'secret'});
  const {data:s}=await api('/api/sessions','POST',{});
  assert.equal((await fetch(base+'/api/sessions/'+s.id+'/messages',{method:'POST',body:JSON.stringify({images:[{dataUrl}]})})).status,401);
  const sent=await api('/api/sessions/'+s.id+'/messages','POST',{content:'',images:[{dataUrl}]});assert.equal(sent.status,202);
  for(let i=0;i<100;i++){const r=await api('/api/runs/'+sent.data.runId);if(r.data.status==='completed')break;await new Promise(r=>setTimeout(r,10));}
  assert.equal((await api('/api/runs/'+sent.data.runId)).data.status,'completed');
  assert.equal(captured.messages.at(-1).content[0].image_url.url,dataUrl);
  assert.ok(captured.messages[0].content.includes('"configuredModelId":"vision-test"'));
  assert.ok(!captured.messages[0].content.includes('secret'));
  const disk=await fs.readFile(path.join(dir,'state.json'),'utf8');assert.ok(!disk.includes('base64'));assert.ok(disk.includes('stored_image'));assert.equal((await fs.readdir(path.join(dir,'images'))).length,1);
  await app.close();app=createApp({dataDir:dir,password});base=await listen(app.server);token=await login(base,password);
  const view=(await api('/api/sessions/'+s.id)).data;assert.equal(view.messages[0].content[0].image_url.url,dataUrl);assert.equal(view.title,'图片对话');
  assert.equal((await fetch(base+'/images/'+JSON.parse(disk).sessions[0].messages[0].content[0].id)).status,404);
  const invalid=await api('/api/sessions/'+s.id+'/messages','POST',{content:'x',images:[{dataUrl:'data:image/png;base64,aGVsbG8='}]});assert.equal(invalid.status,400);
  assert.equal((await api('/api/sessions/'+s.id)).data.messages.length,2);
  // Exercise request sizes above the former 1 MiB body cap without decoding images.
  const large=Buffer.alloc(1100000);Buffer.from(dataUrl.split(',')[1],'base64').copy(large);
  const largeUrl='data:image/png;base64,'+large.toString('base64');
  await api('/api/settings','PUT',{baseUrl:modelUrl,model:'vision-new',apiKey:''});
  const upload=await api('/api/sessions/'+s.id+'/messages','POST',{content:'大图片',images:[{dataUrl:largeUrl}]});assert.equal(upload.status,202);
  for(let i=0;i<100;i++){const r=await api('/api/runs/'+upload.data.runId);if(r.data.status==='completed')break;await new Promise(r=>setTimeout(r,10));}
  assert.equal(captured.messages.at(-1).content[1].image_url.url,largeUrl);
  assert.equal(captured.model,'vision-new');assert.ok(captured.messages[0].content.includes('"configuredModelId":"vision-new"'));assert.ok(!captured.messages[0].content.includes('vision-test'));
});
