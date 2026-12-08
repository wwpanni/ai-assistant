import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

export async function safePath(root, relative){
  if(typeof relative!=='string'||!relative||path.isAbsolute(relative)||relative.includes('\0'))throw new Error('路径必须是工作目录内的相对路径');
  const base=await fs.realpath(root);const target=path.resolve(base,relative);
  if(target===base||!target.startsWith(base+path.sep))throw new Error('路径超出工作目录');
  let current=base;
  for(const part of path.relative(base,target).split(path.sep)){
    current=path.join(current,part);
    try{if((await fs.lstat(current)).isSymbolicLink())throw new Error('不允许通过符号链接访问文件');}catch(e){if(e.code!=='ENOENT')throw e;}
  }
  return target;
}
async function reapWorkspaceProcesses(){
  // This runner must be the only application in its dedicated PID namespace.
  if(process.platform!=='linux'||process.pid!==1)return;
  for(let pass=0;pass<4;pass++){
    const entries=await fs.readdir('/proc');let found=false;
    for(const entry of entries){
      const pid=Number(entry);if(!pid||pid===process.pid||pid===1)continue;
      try{const status=await fs.readFile(`/proc/${pid}/status`,'utf8');const uid=Number(status.match(/^Uid:\s+(\d+)/m)?.[1]);
        if(uid===process.getuid()){found=true;process.kill(pid,'SIGKILL');}
      }catch(e){if(!['ENOENT','ESRCH'].includes(e.code))throw e;}
    }
    if(!found)break;
  }
}
export function createRunner({root=process.env.WORKSPACE_DIR||'/workspace',token=process.env.RUNNER_TOKEN}={}){
  if(!token||token.length<24)throw new Error('RUNNER_TOKEN 至少 24 字符');
  let busy=false;
  return http.createServer(async(req,res)=>{
    const send=(code,data)=>{res.writeHead(code,{'Content-Type':'application/json'});res.end(JSON.stringify(data));};
    const supplied=Buffer.from(req.headers.authorization||'');const expected=Buffer.from('Bearer '+token);
    if(supplied.length!==expected.length||!crypto.timingSafeEqual(supplied,expected))return send(401,{error:'未授权'});
    if(req.method!=='POST'||req.url!=='/execute')return send(404,{error:'接口不存在'});
    if(busy)return send(409,{error:'执行环境忙碌'});
    busy=true;
    try{
      let raw='';for await(const chunk of req){raw+=chunk;if(Buffer.byteLength(raw)>1024*1024)throw new Error('请求过大');}
      const {tool,args}=JSON.parse(raw);let result;
      if(tool==='read_file'){
        const file=await safePath(root,args.path);const stat=await fs.stat(file);if(!stat.isFile()||stat.size>128*1024)throw new Error('只能读取不超过 128 KB 的普通文件');
        result={content:await fs.readFile(file,'utf8')};
      }else if(tool==='write_file'){
        if(typeof args.content!=='string'||Buffer.byteLength(args.content)>128*1024)throw new Error('写入内容必须小于 128 KB');
        const file=await safePath(root,args.path);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,args.content,'utf8');result={written:args.path,bytes:Buffer.byteLength(args.content)};
      }else if(tool==='run_command'){
        if(typeof args.command!=='string'||!args.command.trim()||args.command.length>10000)throw new Error('命令不能为空且必须小于 10000 字符');
        result=await new Promise((resolve,reject)=>{
          const child=spawn('/bin/sh',['-lc',args.command],{cwd:root,detached:true,env:{PATH:process.env.PATH,HOME:'/tmp',LANG:'C.UTF-8'},stdio:['ignore','pipe','pipe']});
          let output='',truncated=false,done=false,timedOut=false;
          const kill=()=>{try{process.kill(-child.pid,'SIGKILL');}catch{child.kill('SIGKILL');}};
          let cleanup=Promise.resolve();
          const stopAll=()=>{kill();cleanup=cleanup.then(()=>reapWorkspaceProcesses());cleanup.catch(()=>{});};
          const timer=setTimeout(()=>{timedOut=true;stopAll();},60000);
          const disconnect=()=>{if(!done)stopAll();};res.on('close',disconnect);
          child.on('exit',stopAll);
          const collect=chunk=>{if(output.length<32000)output+=chunk.toString().slice(0,32000-output.length);else truncated=true;};
          child.stdout.on('data',collect);child.stderr.on('data',collect);
          child.on('error',e=>{done=true;clearTimeout(timer);res.off('close',disconnect);reject(e);});
          child.on('close',(code,signal)=>{done=true;clearTimeout(timer);kill();res.off('close',disconnect);cleanup.then(()=>resolve({exitCode:code,signal,output,truncated,timedOut}),reject);});
        });
      }else throw new Error('不支持的工具');
      await reapWorkspaceProcesses();
      send(200,result);
    }catch(e){try{await reapWorkspaceProcesses();}catch{}if(!res.destroyed)send(400,{error:e.message});}finally{busy=false;}
  });
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))createRunner().listen(5081,'0.0.0.0',()=>console.log('执行容器已启动'));
