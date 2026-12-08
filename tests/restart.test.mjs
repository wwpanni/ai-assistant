import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createApp} from '../server/main.mjs';
test('重启将待批准任务标记为中断并补齐模型工具消息',async()=>{
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'xiaozhan-restart-'));
  const state={settings:{baseUrl:'https://example.com/v1',model:'test',apiKey:'secret'},sessions:[{id:'s',messages:[{role:'user',content:'test'},{role:'assistant',content:null,tool_calls:[{id:'c',type:'function',function:{name:'write_file',arguments:'{}'}}]}],runId:'r'}],runs:{r:{id:'r',status:'waiting_approval',approval:{id:'a'}}}};
  await fs.writeFile(path.join(dataDir,'state.json'),JSON.stringify(state));
  const app=createApp({dataDir,password:'a-long-enough-testing-password-123'});
  assert.equal(app.state.runs.r.status,'interrupted');assert.equal(app.state.runs.r.approval,undefined);
  assert.equal(app.state.sessions[0].messages.at(-1).tool_call_id,'c');
  const again=createApp({dataDir,password:'a-long-enough-testing-password-123'});assert.equal(again.state.sessions[0].messages.length,3);
});
