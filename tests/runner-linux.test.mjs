import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createRunner} from '../runner/main.mjs';
test('Linux 命令在工作目录执行且返回退出码', {skip:process.platform==='win32'},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'xiaozhan-shell-'));
  const token='linux-test-token-at-least-24-chars';
  const server=createRunner({root,token});await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>new Promise(r=>server.close(r)));
  const response=await fetch('http://127.0.0.1:'+server.address().port+'/execute',{method:'POST',headers:{Authorization:'Bearer '+token},body:JSON.stringify({tool:'run_command',args:{command:"printf 'hello' > result.txt; printf 'done'; exit 7"}})});
  const result=await response.json();assert.equal(result.exitCode,7);assert.equal(result.output,'done');assert.equal(await fs.readFile(path.join(root,'result.txt'),'utf8'),'hello');
});
