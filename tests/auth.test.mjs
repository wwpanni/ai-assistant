import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {createApp} from '../server/main.mjs';

const password='initial-password-123';
const changedPassword='changed-password-456';
const listen=server=>new Promise(resolve=>server.listen(0,'127.0.0.1',()=>resolve('http://127.0.0.1:'+server.address().port)));
async function request(base,route,{method='GET',body,token,headers={}}={}) {
  const response=await fetch(base+route,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),...headers},body:body===undefined?undefined:JSON.stringify(body)});
  return {status:response.status,data:await response.json()};
}
const login=(base,value=password)=>request(base,'/api/auth/login',{method:'POST',body:{password:value}});
async function fixture(t) {
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'xiaozhan-auth-'));
  let app=createApp({dataDir,password});
  let base=await listen(app.server);
  t.after(async()=>{await app.close();await fs.rm(dataDir,{recursive:true,force:true});});
  return {dataDir,get base(){return base;},async restart(options={}){await app.close();app=createApp({dataDir,...options});base=await listen(app.server);}};
}
function session(result) {
  assert.equal(result.status,200);
  assert.equal(typeof result.data.token,'string');
  assert.ok(result.data.token.length>=32);
  assert.equal(typeof result.data.expiresAt,'number');
  assert.ok(result.data.expiresAt>Date.now());
  return result.data.token;
}

test('首次启动要求 8 至 128 字符密码，旧 APP_TOKEN 不能引导认证',async t=>{
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'xiaozhan-bootstrap-'));
  const oldPassword=process.env.ADMIN_PASSWORD,oldToken=process.env.APP_TOKEN;
  delete process.env.ADMIN_PASSWORD;process.env.APP_TOKEN='old-static-token-123456789012345678';
  t.after(async()=>{if(oldPassword===undefined)delete process.env.ADMIN_PASSWORD;else process.env.ADMIN_PASSWORD=oldPassword;if(oldToken===undefined)delete process.env.APP_TOKEN;else process.env.APP_TOKEN=oldToken;await fs.rm(dataDir,{recursive:true,force:true});});
  for(const value of [undefined,'','1234567','x'.repeat(129)]) {
    assert.throws(()=>createApp({dataDir,password:value}),/8.*128/);
    await assert.rejects(fs.stat(path.join(dataDir,'auth.json')),{code:'ENOENT'});
  }
  assert.throws(()=>createApp({dataDir,token:process.env.APP_TOKEN}),/8.*128/);
  for(const value of ['12345678','x'.repeat(128)]) {
    const dir=path.join(dataDir,String(value.length));
    const app=createApp({dataDir:dir,password:value});const base=await listen(app.server);
    try {session(await login(base,value));} finally {await app.close();}
  }
});

test('登录校验密码，签发有期限会话，不接受密码、查询参数或旧令牌绕过',async t=>{
  const f=await fixture(t);
  for(const value of ['wrong-password',undefined,42])assert.equal((await request(f.base,'/api/auth/login',{method:'POST',body:{password:value}})).status,401);
  const token=session(await login(f.base));
  assert.deepEqual(await request(f.base,'/api/auth/me',{token}),{status:200,data:{authenticated:true}});
  const oldToken=process.env.APP_TOKEN;process.env.APP_TOKEN='legacy-token-123456789012345678';
  t.after(()=>{if(oldToken===undefined)delete process.env.APP_TOKEN;else process.env.APP_TOKEN=oldToken;});
  for(const supplied of [undefined,password,'invented-session-token',process.env.APP_TOKEN]) {
    assert.equal((await request(f.base,'/api/auth/me',{token:supplied})).status,401);
    assert.equal((await request(f.base,'/api/sessions',{token:supplied})).status,401);
    for (const [route,method] of [['/api/settings','GET'],['/api/settings','PUT'],['/api/models','POST'],['/api/model','POST'],['/api/sessions','POST'],['/api/sessions/private/messages','POST'],['/api/runs/private','GET']]) {
      assert.equal((await request(f.base,route,{method,token:supplied})).status,401,`${method} ${route} must require login`);
    }
  }
  assert.equal((await request(f.base,'/api/auth/me?token='+token)).status,401);
  assert.equal((await request(f.base,'/api/auth/me',{headers:{Authorization:token}})).status,401);
  assert.equal((await request(f.base,'/api/auth/password',{method:'PUT',body:{currentPassword:password,newPassword:changedPassword}})).status,401);
});

test('退出仅撤销当前会话',async t=>{
  const f=await fixture(t);const first=session(await login(f.base)),second=session(await login(f.base));
  assert.notEqual(first,second);
  assert.equal((await request(f.base,'/api/auth/logout',{method:'POST',token:first})).status,200);
  assert.equal((await request(f.base,'/api/auth/me',{token:first})).status,401);
  assert.equal((await request(f.base,'/api/auth/me',{token:second})).status,200);
  assert.equal((await request(f.base,'/api/auth/logout',{method:'POST',token:first})).status,401);
});

test('改密拒绝错误当前密码及无效长度且保留已有会话',async t=>{
  const f=await fixture(t);const token=session(await login(f.base));
  const change=body=>request(f.base,'/api/auth/password',{method:'PUT',token,body});
  assert.equal((await change({currentPassword:'wrong-password',newPassword:changedPassword})).status,401);
  for(const value of ['', '1234567','x'.repeat(129),undefined,12345678])assert.equal((await change({currentPassword:password,newPassword:value})).status,400);
  assert.equal((await request(f.base,'/api/auth/me',{token})).status,200);
  session(await login(f.base));
  assert.equal((await login(f.base,changedPassword)).status,401);
});

test('改密撤销所有旧会话，接受边界长度并返回新的会话',async t=>{
  const f=await fixture(t);let currentPassword=password;
  for(const newPassword of ['12345678','x'.repeat(128)]) {
    const first=session(await login(f.base,currentPassword)),second=session(await login(f.base,currentPassword));
    const replacement=session(await request(f.base,'/api/auth/password',{method:'PUT',token:first,body:{currentPassword,newPassword}}));
    assert.notEqual(replacement,first);assert.notEqual(replacement,second);
    for(const token of [first,second])assert.equal((await request(f.base,'/api/auth/me',{token})).status,401);
    assert.equal((await request(f.base,'/api/auth/me',{token:replacement})).status,200);
    assert.equal((await login(f.base,currentPassword)).status,401);
    session(await login(f.base,newPassword));currentPassword=newPassword;
  }
});

test('密码以带盐 scrypt 哈希持久化，重启保留改密、忽略引导环境变量并废弃会话',async t=>{
  const f=await fixture(t);const first=session(await login(f.base));
  const original=JSON.parse(await fs.readFile(path.join(f.dataDir,'auth.json'),'utf8'));
  const replacement=session(await request(f.base,'/api/auth/password',{method:'PUT',token:first,body:{currentPassword:password,newPassword:changedPassword}}));
  const raw=await fs.readFile(path.join(f.dataDir,'auth.json'),'utf8');const saved=JSON.parse(raw);
  assert.ok(!raw.includes(password));assert.ok(!raw.includes(changedPassword));assert.ok(!raw.includes(first));assert.ok(!raw.includes(replacement));
  assert.match(saved.salt,/^[a-f0-9]{64}$/);assert.match(saved.hash,/^[a-f0-9]{128}$/);
  assert.notEqual(saved.salt,original.salt);assert.notEqual(saved.hash,original.hash);
  assert.equal(crypto.scryptSync(changedPassword,saved.salt,64).toString('hex'),saved.hash);
  const old=process.env.ADMIN_PASSWORD;process.env.ADMIN_PASSWORD='different-bootstrap-password';
  t.after(()=>{if(old===undefined)delete process.env.ADMIN_PASSWORD;else process.env.ADMIN_PASSWORD=old;});
  await f.restart();
  assert.equal((await request(f.base,'/api/auth/me',{token:replacement})).status,401);
  assert.equal((await login(f.base,password)).status,401);
  assert.equal((await login(f.base,process.env.ADMIN_PASSWORD)).status,401);
  session(await login(f.base,changedPassword));
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(f.dataDir,'auth.json'),'utf8')),saved);
});

test('一分钟内十次错误密码后限流，窗口结束恢复登录',async t=>{
  const f=await fixture(t);let now=Date.now();t.mock.method(Date,'now',()=>now);
  for(let i=0;i<10;i++)assert.equal((await login(f.base,'wrong-password')).status,401);
  assert.equal((await login(f.base,'wrong-password')).status,429);
  assert.equal((await login(f.base)).status,429);
  now+=59_999;assert.equal((await login(f.base)).status,429);
  now+=1;session(await login(f.base));
});
