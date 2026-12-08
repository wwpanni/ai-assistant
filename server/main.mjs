import http from 'node:http';
import { createAuth } from './auth.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const tools = [
  {type:'function',function:{name:'read_file',description:'读取工作目录内的 UTF-8 文件',parameters:{type:'object',properties:{path:{type:'string'}},required:['path'],additionalProperties:false}}},
  {type:'function',function:{name:'write_file',description:'写入或覆盖工作目录内 UTF-8 文件，需用户批准',parameters:{type:'object',properties:{path:{type:'string'},content:{type:'string'}},required:['path','content'],additionalProperties:false}}},
  {type:'function',function:{name:'run_command',description:'在隔离 Linux 工作容器的 /workspace 执行 shell 命令。需要用户批准。容器无互联网。',parameters:{type:'object',properties:{command:{type:'string'}},required:['command'],additionalProperties:false}}}
];
const system = '你是AI助手，一个通用 AI 助手。默认用中文自然交流，根据用户需要协助答疑、写作、学习、规划、编程、图片理解和任务执行。直接回应当前问题，不要把话题默认限定为设备管理、服务器或部署环境，也不要在普通对话中反复介绍运行环境或工具限制。图片理解以实际收到的图片为依据。需要操作文件或执行命令时，可使用工具处理 /workspace 工作目录；每次工具调用都需要人工批准。只把工具实际返回的结果当作执行证据，不得声称已执行未执行的操作。执行工具位于无互联网的隔离 Linux 容器，不能直接控制用户的 Windows 或 Android 桌面；仅在这些限制影响当前请求时简要说明。命令必须围绕用户任务，避免无关修改。';
const id = () => crypto.randomUUID();
const cleanError = e => e?.name === 'AbortError' ? '任务已取消或请求超时' : String(e?.message || e).slice(0,500);
function reply(res, code, data) { res.writeHead(code, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}); res.end(JSON.stringify(data)); }
async function body(req,limit=1024*1024) {
  const chunks=[];let size=0;
  for await (const chunk of req) { size+=chunk.length;if(size>limit)throw new Error('请求内容过大，请减少图片数量或大小');chunks.push(chunk); }
  const text=Buffer.concat(chunks).toString('utf8');return text ? JSON.parse(text) : {};
}
export function imageContent(content,images=[]){
  if(typeof content!=='string'||content.length>32000)throw new Error('文字不能超过 32000 字符');
  if(!Array.isArray(images)||images.length>4)throw new Error('每条消息最多上传 4 张图片');
  if(!content.trim()&&!images.length)throw new Error('请输入文字或选择图片');
  if(!images.length)return content;
  const parts=content.trim()?[{type:'text',text:content}]:[];
  for(const image of images){
    if(typeof image?.dataUrl!=='string'||image.dataUrl.length>5600000)throw new Error('单张图片不能超过 4 MB');
    const match=image.dataUrl.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/);
    if(!match)throw new Error('仅支持 PNG、JPEG、WebP 图片');
    const bytes=Buffer.from(match[2],'base64');
    if(!bytes.length||bytes.length>4*1024*1024||bytes.toString('base64')!==match[2])throw new Error('图片数据无效或超过 4 MB');
    const valid=match[1]==='image/png'?bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):match[1]==='image/jpeg'?bytes[0]===255&&bytes[1]===216&&bytes[2]===255:bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP';
    if(!valid)throw new Error('图片内容与格式不符，请重新选择图片');
    parts.push({type:'image_url',image_url:{url:image.dataUrl}});
  }
  return parts;
}
export function createApp(options={}) {
  const dataDir = options.dataDir || process.env.DATA_DIR || path.resolve('data');
  const initialPassword = options.password ?? process.env.ADMIN_PASSWORD;
  const runnerUrl = options.runnerUrl || process.env.RUNNER_URL;
  const runnerToken = options.runnerToken || process.env.RUNNER_TOKEN;
  fs.mkdirSync(dataDir,{recursive:true,mode:0o700});
  const auth = createAuth(dataDir, initialPassword);
  const imageDir=path.join(dataDir,'images');fs.mkdirSync(imageDir,{recursive:true,mode:0o700});
  function hydrate(content){
    if(!Array.isArray(content))return content;
    return content.map(part=>{
      if(part.type!=='stored_image')return part;
      if(!/^[a-f0-9]{64}$/.test(part.id)||!['image/png','image/jpeg','image/webp'].includes(part.mime))throw new Error('存储图片引用无效');
      return {type:'image_url',image_url:{url:`data:${part.mime};base64,${fs.readFileSync(path.join(imageDir,part.id)).toString('base64')}`}};
    });
  }
  function persistContent(content){
    if(!Array.isArray(content))return content;
    return content.map(part=>{
      if(part.type!=='image_url')return part;
      const [header,encoded]=part.image_url.url.split(',');const bytes=Buffer.from(encoded,'base64');
      const key=crypto.createHash('sha256').update(bytes).digest('hex');
      fs.writeFileSync(path.join(imageDir,key),bytes,{mode:0o600});
      return {type:'stored_image',id:key,mime:header.slice(5,-7)};
    });
  }
  const stateFile = path.join(dataDir,'state.json');
  let state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile,'utf8')) : {settings:{baseUrl:'https://api.openai.com/v1',model:'',apiKey:''},sessions:[],runs:{}};
  const controls = new Map();
  function save(){ const tmp=stateFile+'.tmp'; fs.writeFileSync(tmp,JSON.stringify(state),{mode:0o600}); fs.renameSync(tmp,stateFile); }
  for(const run of Object.values(state.runs)) if(['running','waiting_approval'].includes(run.status)) {run.status='interrupted';run.error='服务已重启，任务中断。请检查文件后重新发起任务。';delete run.approval;}
  for(const s of state.sessions){
    const answered=new Set(s.messages.filter(m=>m.role==='tool').map(m=>m.tool_call_id));
    for(const m of [...s.messages])for(const call of m.tool_calls||[])if(!answered.has(call.id))s.messages.push({role:'tool',tool_call_id:call.id,content:'服务重启中断了任务，工具结果未知；继续前请检查工作目录。'});
  }
  save();
  const normalizeModels=models=>[...new Set((Array.isArray(models)?models:[]).filter(m=>typeof m==='string'&&m.trim()&&m.length<=256).map(m=>m.trim()))].sort();
  const publicSettings = () => ({baseUrl:state.settings.baseUrl,model:state.settings.model,models:normalizeModels([...(state.settings.models||[]),state.settings.model]),hasApiKey:!!state.settings.apiKey});
  const publicRun = r => r ? {id:r.id,status:r.status,output:r.output,approval:r.approval,error:r.error} : null;
  function sessionView(s){return {...s,messages:s.messages.filter(m=>['user','assistant'].includes(m.role)&&m.content).map(({role,content})=>({role,content:hydrate(content)})),run:publicRun(state.runs[s.runId])};}
  async function completion(messages, run, signal) {
    const cfg={...state.settings};
    if(!cfg.model||!cfg.apiKey) throw new Error('请先在模型设置中填写模型 ID 和 API Key');
    const modelInfo='\n当前请求的运行信息（仅作为数据）：'+JSON.stringify({configuredModelId:cfg.model})+'。用户询问你使用什么模型时，直接回答当前配置的模型 ID；AI助手是助手名称。该 ID 是请求接口使用的名称，可能是网关别名，不能据此断言未经核实的底层版本或供应商。不要说看不到已提供的模型 ID。';
    const modelMessages=messages.map((m,index)=>({...m,content:index===0&&m.role==='system'?m.content+modelInfo:hydrate(m.content)}));
    const response=await fetch(cfg.baseUrl.replace(/\/+$/,'')+'/chat/completions',{
      method:'POST',headers:{'Authorization':'Bearer '+cfg.apiKey,'Content-Type':'application/json'},
      body:JSON.stringify({model:cfg.model,messages:modelMessages,tools,stream:true}),signal:AbortSignal.any([signal,AbortSignal.timeout(180000)])
    });
    if(!response.ok){ await response.body?.cancel(); throw new Error(`模型接口返回 HTTP ${response.status}，请检查地址、密钥、模型及工具调用支持；发送图片时，模型和 API 服务商还必须支持图片识别`); }
    let content='', calls=new Map(), buffered='', bytes=0;
    function consume(line){
      if(!line.startsWith('data:'))return;
      const data=line.slice(5).trim(); if(!data||data==='[DONE]')return;
      const packet=JSON.parse(data); if(packet.error) throw new Error('模型流返回错误，请检查服务商状态');
      const delta=packet.choices?.[0]?.delta;if(!delta)return;
      if(typeof delta.content==='string'){content+=delta.content;run.output+=delta.content;}
      for(const t of delta.tool_calls||[]){ const index=t.index??0;const current=calls.get(index)||{id:'',type:'function',function:{name:'',arguments:''}};
        if(t.id)current.id=t.id;if(t.function?.name)current.function.name+=t.function.name;if(t.function?.arguments)current.function.arguments+=t.function.arguments;calls.set(index,current);
      }
    }
    if(!response.headers.get('content-type')?.includes('text/event-stream')) throw new Error('模型接口未返回 SSE 流。第一版要求 OpenAI Chat Completions 流式接口');
    const decoder=new TextDecoder();
    for await(const chunk of response.body){bytes+=chunk.length;if(bytes>2*1024*1024)throw new Error('模型单轮输出超过 2 MB 限制');buffered+=decoder.decode(chunk,{stream:true});let newline;while((newline=buffered.indexOf('\n'))>=0){consume(buffered.slice(0,newline).replace(/\r$/,''));buffered=buffered.slice(newline+1);}}
    buffered+=decoder.decode();if(buffered.trim())consume(buffered);
    return {role:'assistant',content:content||null,...(calls.size?{tool_calls:[...calls.values()].map(t=>({...t,id:t.id||id()}))}:{})};
  }
  async function approval(run,control,tool,args){
    if(control.abort.signal.aborted)throw new DOMException('Canceled','AbortError');
    run.status='waiting_approval';run.approval={id:id(),tool,args};save();
    const accepted=await new Promise((resolve,reject)=>{
      let timer;
      const cancel=()=>{clearTimeout(timer);reject(new DOMException('Canceled','AbortError'));};
      control.abort.signal.addEventListener('abort',cancel,{once:true});
      control.answer=value=>{clearTimeout(timer);control.abort.signal.removeEventListener('abort',cancel);resolve(value);};
      timer=setTimeout(()=>control.answer(false),30*60*1000);timer.unref();
    });
    control.answer=null;delete run.approval;run.status='running';save();return accepted;
  }
  async function execute(tool,args,signal){
    if(!runnerUrl||!runnerToken)throw new Error('执行容器未配置，无法使用工具');
    const r=await fetch(runnerUrl+'/execute',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+runnerToken},body:JSON.stringify({tool,args}),signal:AbortSignal.any([signal,AbortSignal.timeout(70000)])});
    const result=await r.json();if(!r.ok)throw new Error(result.error||'工具执行失败');return JSON.stringify(result);
  }
  async function runTask(s,run,control){
    try{
      for(let round=0;round<12;round++){
        control.abort.signal.throwIfAborted();
        const answer=await completion([{role:'system',content:system},...s.messages],run,control.abort.signal);
        control.abort.signal.throwIfAborted();s.messages.push(answer);save();
        if(!answer.tool_calls?.length){run.status='completed';break;}
        for(const call of answer.tool_calls){
          control.abort.signal.throwIfAborted();
          let result;
          try{
            if(!tools.some(t=>t.function.name===call.function.name))throw new Error('未知工具');
            const args=JSON.parse(call.function.arguments);
            const accepted=await approval(run,control,call.function.name,args);
            result=accepted?await execute(call.function.name,args,control.abort.signal):JSON.stringify({error:'用户拒绝或审批已过期，未执行'});
          }catch(e){if(control.abort.signal.aborted)throw e;result=JSON.stringify({error:cleanError(e)});}
          s.messages.push({role:'tool',tool_call_id:call.id,content:result.slice(0,40000)});save();
        }
        run.output+='\n';
      }
      if(run.status==='running'){run.status='failed';run.error='已达到 12 轮工具调用上限，请确认结果后继续';}
    }catch(e){run.status=control.abort.signal.aborted?'cancelled':'failed';run.error=cleanError(e);
      // Complete every outstanding tool-call pair so the next turn stays valid.
      const answered=new Set(s.messages.filter(m=>m.role==='tool').map(m=>m.tool_call_id));
      for(const m of [...s.messages])for(const call of m.tool_calls||[])if(!answered.has(call.id))s.messages.push({role:'tool',tool_call_id:call.id,content:'任务中断；工具结果未知，请检查工作目录后继续。'});
    }finally{delete run.approval;s.updatedAt=new Date().toISOString();controls.delete(run.id);save();}
  }
  const server=http.createServer(async(req,res)=>{
    res.setHeader('Access-Control-Allow-Origin','*');res.setHeader('Access-Control-Allow-Headers','Authorization, Content-Type');res.setHeader('Access-Control-Allow-Methods','GET,POST,PUT,OPTIONS');
    res.setHeader('X-Content-Type-Options','nosniff');
    if(req.method==='OPTIONS'){res.writeHead(204);res.end();return;}
    const url=new URL(req.url,'http://localhost');const route=url.pathname;
    try{
      if(route==='/api/health')return reply(res,200,{ok:true,version:'0.2.0'});
      if(route.startsWith('/api/')){
        if(route==='/api/auth/login'&&req.method==='POST'){
          const b=await body(req,4096);const result=auth.login(b.password);return reply(res,result.status,result.data);
        }
        const sessionToken=auth.authenticate(req.headers.authorization);
        if(!sessionToken)return reply(res,401,{error:'登录已过期，请重新输入密码登录'});
        if(route==='/api/auth/me'&&req.method==='GET')return reply(res,200,{authenticated:true});
        if(route==='/api/auth/logout'&&req.method==='POST'){auth.logout(sessionToken);return reply(res,200,{ok:true});}
        if(route==='/api/auth/password'&&req.method==='PUT'){
          const b=await body(req,4096);
          if(!auth.authenticate(req.headers.authorization))return reply(res,401,{error:'登录已过期，请重新登录'});
          const result=auth.change(b.currentPassword,b.newPassword);return reply(res,result.status,result.data);
        }
        if(route==='/api/models'&&req.method==='POST'){
          const b=await body(req);const baseUrl=typeof b.baseUrl==='string'?b.baseUrl.trim():state.settings.baseUrl;
          const address=new URL(baseUrl);if(!['http:','https:'].includes(address.protocol)||address.username||address.password||address.search||address.hash)throw new Error('模型地址必须是无账号、查询参数的 HTTP(S) URL');
          const apiKey=typeof b.apiKey==='string'&&b.apiKey?b.apiKey:state.settings.apiKey;
          const settingsSnapshot=state.settings;
          const headers={Accept:'application/json'};if(apiKey)headers.Authorization='Bearer '+apiKey;
          const upstream=await fetch(baseUrl.replace(/\/+$/,'')+'/models',{headers,signal:AbortSignal.timeout(15000),redirect:'error'});
          if(!upstream.ok){await upstream.body?.cancel();throw new Error(`获取模型列表失败（HTTP ${upstream.status}），请检查地址和密钥，也可以手动输入模型 ID`);}
          const result=await body(upstream.body,2*1024*1024);
          if(!Array.isArray(result.data))throw new Error('接口未返回兼容的模型列表，请手动输入模型 ID');
          const models=[...new Set(result.data.map(m=>m?.id).filter(m=>typeof m==='string'&&m.length>0&&m.length<=256))].sort();
          if(state.settings===settingsSnapshot&&baseUrl.replace(/\/+$/,'')===state.settings.baseUrl&&apiKey===state.settings.apiKey){state.settings.models=models;save();}
          return reply(res,200,{models});
        }
        if(route==='/api/model'&&req.method==='POST'){
          const b=await body(req);
          if(controls.size)return reply(res,409,{error:'请等待当前任务结束或取消后再切换模型'});
          if(typeof b.model!=='string'||!b.model.trim()||b.model.length>256)throw new Error('请输入有效的模型 ID');
          state.settings={...state.settings,model:b.model.trim(),models:normalizeModels([...(state.settings.models||[]),b.model])};save();return reply(res,200,publicSettings());
        }
        if(route==='/api/settings'){
          if(req.method==='GET')return reply(res,200,publicSettings());
          if(req.method==='PUT'){
            const b=await body(req);const address=new URL(b.baseUrl);if(!['http:','https:'].includes(address.protocol)||address.username||address.password||address.search||address.hash)throw new Error('模型地址必须是无账号、查询参数的 HTTP(S) URL');
            if(typeof b.model!=='string'||!b.model.trim())throw new Error('模型 ID 不能为空');
            if(controls.size)return reply(res,409,{error:'请等待当前任务结束或取消后再修改模型设置'});
            const baseUrl=b.baseUrl.replace(/\/+$/,'');
            const models=normalizeModels([...(Array.isArray(b.models)?b.models:baseUrl===state.settings.baseUrl?(state.settings.models||[]):[]),b.model]);
            state.settings={baseUrl,model:b.model.trim(),models,apiKey:typeof b.apiKey==='string'&&b.apiKey?b.apiKey:state.settings.apiKey};save();return reply(res,200,publicSettings());
          }
        }
        if(route==='/api/sessions'){
          if(req.method==='GET')return reply(res,200,state.sessions.map(({id,title,updatedAt})=>({id,title,updatedAt})).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)));
          if(req.method==='POST'){const b=await body(req);const s={id:id(),title:String(b.title||'新对话').slice(0,80),updatedAt:new Date().toISOString(),messages:[],runId:null};state.sessions.push(s);save();return reply(res,201,sessionView(s));}
        }
        const sm=route.match(/^\/api\/sessions\/([^/]+)(\/messages)?$/);
        if(sm){const s=state.sessions.find(s=>s.id===sm[1]);if(!s)return reply(res,404,{error:'对话不存在'});
          if(req.method==='GET'&&!sm[2])return reply(res,200,sessionView(s));
          if(req.method==='POST'&&sm[2]){
            if(controls.size)return reply(res,409,{error:'第一版同一时间只运行一个任务，请先完成或取消当前任务'});
            const b=await body(req,23*1024*1024);const content=imageContent(b.content??'',b.images);
            if(s.messages.length>=300)throw new Error('当前对话过长，请新建对话');
            if(controls.size)return reply(res,409,{error:'已有任务正在运行，请先完成或取消当前任务'});
            const existingImages=s.messages.reduce((count,m)=>count+(Array.isArray(m.content)?m.content.filter(p=>['stored_image','image_url'].includes(p.type)).length:0),0);
            if(existingImages+(b.images?.length||0)>12)throw new Error('每个对话最多 12 张图片，请新建对话以控制模型上下文大小');
            s.messages.push({role:'user',content:persistContent(content)});if(s.title==='新对话')s.title=b.content?.trim()?b.content.slice(0,30):'图片对话';s.updatedAt=new Date().toISOString();
            const run={id:id(),status:'running',output:'',sessionId:s.id};state.runs[run.id]=run;s.runId=run.id;const control={abort:new AbortController(),answer:null};controls.set(run.id,control);save();
            reply(res,202,{runId:run.id});void runTask(s,run,control);return;
          }
        }
        const rm=route.match(/^\/api\/runs\/([^/]+)(\/(approval|cancel))?$/);
        if(rm){const run=state.runs[rm[1]];if(!run)return reply(res,404,{error:'任务不存在'});const c=controls.get(run.id);
          if(req.method==='GET'&&!rm[2])return reply(res,200,publicRun(run));
          if(req.method==='POST'&&rm[3]==='approval'){
            if(!c?.answer||run.status!=='waiting_approval')return reply(res,409,{error:'此审批已处理或已过期'});
            const b=await body(req);if(typeof b.approved!=='boolean')throw new Error('approved 必须为布尔值');
            if(b.approvalId!==run.approval.id)return reply(res,409,{error:'审批已变化，请刷新'});
            const answer=c.answer;c.answer=null;answer(b.approved);return reply(res,200,{ok:true});
          }
          if(req.method==='POST'&&rm[3]==='cancel'){c?.abort.abort();return reply(res,200,{ok:true});}
        }
        return reply(res,404,{error:'接口不存在'});
      }
      if(req.method!=='GET')return reply(res,405,{error:'不支持此方法'});
      const assets={'/':'index.html','/index.html':'index.html','/app.js':'app.js','/styles.css':'styles.css'};
      const name=assets[route];if(!name)return reply(res,404,{error:'页面不存在'});
      const file=path.join(here,'../web',name);if(!fs.existsSync(file))return reply(res,404,{error:'客户端尚未构建'});
      res.writeHead(200,{'Content-Type':name.endsWith('.html')?'text/html; charset=utf-8':name.endsWith('.js')?'text/javascript; charset=utf-8':'text/css; charset=utf-8','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self' http: https:; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"});fs.createReadStream(file).pipe(res);
    }catch(e){reply(res,400,{error:cleanError(e)});}
  });
  return {server,close:async()=>{for(const c of controls.values())c.abort.abort();await new Promise(resolve=>server.close(resolve));},state};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const app=createApp();app.server.listen(Number(process.env.PORT||5080),'0.0.0.0',()=>console.log('AI助手已启动，端口 '+(process.env.PORT||5080)));
}
