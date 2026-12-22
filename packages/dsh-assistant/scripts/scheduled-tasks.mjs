import { inspectSession } from './session-inventory.mjs';
import path from 'node:path';
import { normalizeDirectory } from './context-directory.mjs';
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { clientRequestSchema } from '@deepseek-ai/dsh-client-connection';
import { exact, requestIdentity, validateTaskInput, validateStore } from './scheduled-tasks-schema.mjs';
import { localInstant, previewOccurrences, occurrences } from './scheduled-tasks-time.mjs';

function executionContext(task,scheduledAt) {
 const executedAt=new Date().toISOString();
 const businessDate=localInstant(scheduledAt??executedAt,task.timeZone).slice(0,10);
 return JSON.stringify({scheduledAt,executedAt,timeZone:task.timeZone,businessDate});
}

export async function installScheduledTasks(ctx, context, home) {
 const registry=typeof context.forSession==='function'?context:undefined;
 context=registry?registry.workspace:context;
 if(context.kind!=='workspace')return;
 const file=path.join(home,'scheduled-tasks.json');
 let tasks=[],requests={};
 try {const saved=validateStore(JSON.parse(await readFile(file,'utf8')));tasks=saved.tasks;requests=saved.requests??{};}
 catch(error){if(error.code!=='ENOENT')throw error;}
 let chain=Promise.resolve(),timer,closed=false;
 const serial=fn=>{const run=chain.then(fn);chain=run.catch(()=>{});return run;};
 const save=async()=>{await mkdir(home,{recursive:true});const temporary=`${file}.${randomUUID()}.tmp`;await writeFile(temporary,JSON.stringify({version:1,tasks,requests})+'\n',{mode:0o600});await rename(temporary,file);};
 const view=task=>{const {pending,...value}=task;return structuredClone({...value,createdAt:value.createdAt??null,creationRequestId:value.creationRequestId??null,lastMutationRequestId:value.lastMutationRequestId??null,nextRunAtLocal:value.nextRunAt?localInstant(value.nextRunAt,value.timeZone):null});};
 const owner=async id=>{
  if(typeof id!=='string'||!id||id.length>128||!(/^[\w-]+$/.test(id)))throw new Error('Invalid scheduled Session');
  if(ctx.workspaceRegistry.archivedSessionIds.includes(id))throw new Error('Scheduled Session belongs to another context or was removed');
  if(registry){
   const owner=await registry.forSession(id);
   if(owner.kind!=='workspace'||owner.id!==context.id)throw new Error('Scheduled Session belongs to another context or was removed');
  }else if(!(await ctx.sessionController.list({cwd:context.directory})).items.some(row=>row.sessionId===id&&normalizeDirectory(row.cwd)===normalizeDirectory(context.directory)))throw new Error('Scheduled Session belongs to another context or was removed');
 };
 const input=async task=>{
  validateTaskInput(task);await owner(task.sessionId);
  return {title:task.title.trim(),prompt:task.prompt,sessionId:task.sessionId,rule:structuredClone(task.rule),enabled:task.enabled};
 };
 const arm=()=>{
  clearTimeout(timer);if(closed)return;
  const times=tasks.filter(t=>t.enabled&&t.nextRunAt).map(t=>Date.parse(t.nextRunAt));
  if(!times.length)return;
  timer=setTimeout(()=>{void serial(()=>ctx.agents.withoutInitiator(drive)).catch(error=>ctx.logger.error(`Scheduled tasks: ${String(error)}`));},Math.max(1,Math.min(2147483647,Math.min(...times)-Date.now())));
 };
 async function drive(){
  for(const task of tasks){
   if(closed)break;if(!task.enabled||!task.nextRunAt||Date.parse(task.nextRunAt)>Date.now())continue;
   const occurrence=occurrences(task.rule,task.timeZone,Date.now());
   const at=task.pending?.at??occurrence.latest;
   if(!at){task.nextRunAt=occurrence.next;continue;}
   try{
    await owner(task.sessionId);
    const resolved=await ctx.sessionController.resolveAgent(task.sessionId);if('error'in resolved)throw resolved.error;
    ctx.mindModelAvailability?.(resolved.agent);
    await owner(task.sessionId);
    if(closed)break;
    if(!task.pending){task.pending={at,message:createUserMessage({content:[{type:'text',text:`定时任务：${task.title}\n计划时间：${at}\n执行上下文：${executionContext(task,at)}\n\n${task.prompt}`}],source:{kind:'schedule'}})};await save();}
    const inspection=await inspectSession(ctx,task.sessionId);
    if(!inspection.events.some(event=>event.type==='user/message'&&event.data.id===task.pending.message.id))resolved.agent.followup(task.pending.message);
    if(!await ctx.sessions.flush(resolved.agent.session))throw new Error('Session persistence did not acknowledge scheduled message');
    task.lastRunAt=at;task.lastError=null;delete task.pending;
   }catch(error){task.lastError=String(error.message??error);}
   task.nextRunAt=occurrences(task.rule,task.timeZone,Date.now()).next;
   await save();
  }
  arm();
 }
 const manage=async request=>{
  if(request?.operation==='preview')return previewOccurrences(request.rule,Intl.DateTimeFormat().resolvedOptions().timeZone,Date.now());
  if(request?.operation==='receipt'){
   const {requestId}=request;
   if(!requestIdentity(requestId))throw new Error('Invalid schedule request identity');
   if(!Object.hasOwn(requests,requestId))throw new Error('Schedule receipt not found');
   const receipt=requests[requestId];
   return {requestId,taskId:receipt.taskId??receipt.value?.id??null,status:receipt.status??'persisted',operation:receipt.operation??null};
  }
  if(request?.operation==='list')return tasks.map(view);
  if(request?.operation==='delete'){
   const index=tasks.findIndex(t=>t.id===request.id);if(index<0)throw new Error('Scheduled task not found');tasks.splice(index,1);return null;
  }
  if(request?.operation==='run'){
   const task=tasks.find(t=>t.id===request.id);if(!task)throw new Error('Scheduled task not found');
   // The message identity survives a lost response or a crash between Session
   // persistence and receipt persistence. The same manual request only queues once.
   const messageId='schedule-run-'+createHash('sha256').update(JSON.stringify([context.id,task.id,request.requestId])).digest('hex');
   await ctx.agents.withoutInitiator(async()=>{
    await owner(task.sessionId);
    const resolved=await ctx.sessionController.resolveAgent(task.sessionId);if('error'in resolved)throw resolved.error;
    ctx.mindModelAvailability?.(resolved.agent);
    await owner(task.sessionId);if(closed)throw new Error('Scheduled tasks are stopping');
    const inspection=await inspectSession(ctx,task.sessionId);
    if(!inspection.events.some(event=>event.type==='user/message'&&event.data.id===messageId)){
     const message=createUserMessage({content:[{type:'text',text:`定时任务：${task.title}\n立即执行\n执行上下文：${executionContext(task,null)}\n\n${task.prompt}`}],source:{kind:'schedule'}});
     resolved.agent.followup(Object.freeze({...message,id:messageId}));
    }
    if(!await ctx.sessions.flush(resolved.agent.session))throw new Error('Session persistence did not acknowledge scheduled message');
   });
   task.lastMutationRequestId=request.requestId;
   task.lastRunAt=new Date().toISOString();task.lastError=null;
   return view(task);
  }
  if(!['create','update'].includes(request?.operation))throw new Error('Invalid scheduled task operation');
  const value=await input(request.task);const zone=Intl.DateTimeFormat().resolvedOptions().timeZone;
  const old=request.operation==='update'?tasks.find(t=>t.id===request.id):null;
  if(request.operation==='update'&&!old)throw new Error('Scheduled task not found');
  if(old&&old.sessionId!==value.sessionId)throw new Error('Scheduled task Session binding cannot change');
  const occurrence=occurrences(value.rule,zone,Date.now());
  const task={...value,createdAt:old?.createdAt??(old?null:new Date().toISOString()),creationRequestId:old?old.creationRequestId??null:request.requestId??null,lastMutationRequestId:request.requestId??null,id:old?.id??randomUUID(),timeZone:zone,nextRunAt:value.enabled?occurrence.next:null,lastRunAt:old?.lastRunAt??null,lastError:null};
  // An edit of content must not redeliver an occurrence already completed.
  if(task.nextRunAt&&task.lastRunAt&&task.nextRunAt<=task.lastRunAt)task.nextRunAt=occurrence.next;
  if(old)tasks[tasks.indexOf(old)]=task;else tasks.push(task);
  return view(task);
 };
 const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
 const dispatch=async body=>{
  const fields={preview:['operation','rule'],receipt:['operation','requestId'],list:['operation'],create:['operation','task','requestId'],update:['operation','id','task','requestId'],delete:['operation','id','requestId'],run:['operation','id','requestId']};
  exact(body,fields[body?.operation]??[]);
  if(['list','preview','receipt'].includes(body?.operation))return manage(body);
  const {requestId,...payload}=body??{};
  if((requestId!==undefined||body.operation==='run')&&!requestIdentity(requestId))throw new Error('Invalid schedule request identity');
  const hash=createHash('sha256').update(JSON.stringify(canonical(payload))).digest('hex');
  if(requestId&&Object.hasOwn(requests,requestId)){
   const receipt=requests[requestId];if(receipt.hash!==hash)throw new Error('Schedule request identity was reused with different content');return receipt.value;
  }
  const previous=structuredClone(tasks);
  try{
   const value=await manage(body);
   if(requestId)Object.defineProperty(requests,requestId,{value:{hash,value,taskId:value?.id??body.id??null,operation:body.operation,status:body.operation==='run'?'delivered':'persisted'},enumerable:true,configurable:true,writable:true});
   await save();arm();return value;
  }catch(error){tasks=previous;if(requestId)delete requests[requestId];throw error;}
 };
 ctx.connection.fetch.register({path:'/api/mind/schedules',methods:['POST'],requestBody:'buffered',async fetch(request){
  if(request.headers.get('content-type')?.split(';',1)[0]?.trim().toLowerCase()!=='application/json')return new Response('invalid content type',{status:415});
  let frame;try{frame=clientRequestSchema.parse(await request.json());}catch{return new Response('invalid request',{status:400});}
  if(frame.method!=='mind/schedules')return new Response('invalid method',{status:400});
  let result;try{result={ok:true,value:await serial(()=>dispatch(frame.payload?.args?.request))};}catch(error){result={ok:false,error:{...classifyScheduleError(error),details:{}}};}
  return Response.json({type:'server-response',rpcId:frame.rpcId,result});
 }});
 ctx.effect(()=>()=>{closed=true;clearTimeout(timer);return chain;});
 await serial(()=>ctx.agents.withoutInitiator(drive));
}

export function classifyScheduleError(error) {
 const message=String(error?.message??error);
 if(['INVALID_ARGUMENT','SCOPE_DENIED','NOT_FOUND','MODEL_UNAVAILABLE','PERMISSION_DENIED','IDEMPOTENCY_CONFLICT'].includes(error?.code))return {code:error.code,message: error.code==='MODEL_UNAVAILABLE'?'Scheduled Session model is unavailable':'Scheduled task request was rejected',retryable:false};
 if(message==='当前会话模型不可用，请选择可用模型')return {code:'MODEL_UNAVAILABLE',message:'Scheduled Session model is unavailable',retryable:false};
 if(message.includes('reused with different'))return {code:'IDEMPOTENCY_CONFLICT',message:'Schedule request identity was reused with different content',retryable:false};
 if(message==='Scheduled task not found'||message==='Schedule receipt not found')return {code:'NOT_FOUND',message,retryable:false};
 if(message.includes('another context')||message.includes('binding cannot change'))return {code:'SCOPE_DENIED',message:'Schedule scope or Session binding is not permitted',retryable:false};
 if(message.startsWith('Invalid ')||error instanceof RangeError||error instanceof TypeError)return {code:'INVALID_ARGUMENT',message:'Invalid scheduled task request',retryable:false};
 const retryable=['ECONNRESET','ETIMEDOUT','EAGAIN','RUN_BUSY','TIMED_OUT','RUNTIME_UNAVAILABLE'].includes(error?.code)
  ||message==='Scheduled tasks are stopping'||message==='Session persistence did not acknowledge scheduled message';
 return {code:'RUNTIME_UNAVAILABLE',message:'Scheduled task runtime is unavailable',retryable};
}
