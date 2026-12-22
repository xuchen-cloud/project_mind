import { test } from 'node:test';
import assert from 'node:assert/strict';
import { occurrences } from '../scripts/scheduled-tasks-time.mjs';
test('every two days follows local calendar and skips missing DST time', () => {
 const rule={kind:'days',interval:2,startDate:'2026-03-06',time:'02:30'};
 assert.deepEqual(occurrences(rule,'America/New_York','2026-03-07T00:00:00Z'),{latest:'2026-03-06T07:30:00.000Z',next:'2026-03-10T06:30:00.000Z'});
});
test('every two weeks anchors ISO weekdays to the start week',()=>{
 assert.deepEqual(occurrences({kind:'weeks',interval:2,startDate:'2026-10-21',time:'09:00',weekdays:[1,5]},'Asia/Shanghai','2026-10-30T12:00:00Z'),{latest:'2026-10-23T01:00:00.000Z',next:'2026-11-02T01:00:00.000Z'});
});
test('monthly day 31 skips shorter months',()=>{
 assert.deepEqual(occurrences({kind:'monthly',startDate:'2026-01-01',time:'09:00',dayOfMonth:31},'UTC','2026-02-20T00:00:00Z'),{latest:'2026-01-31T09:00:00.000Z',next:'2026-03-31T09:00:00.000Z'});
});
test('DST overlap happens once at the first instant',()=>{
 assert.deepEqual(occurrences({kind:'days',interval:1,startDate:'2026-10-31',time:'01:30'},'America/New_York','2026-11-01T06:00:00Z'),{latest:'2026-11-01T05:30:00.000Z',next:'2026-11-02T06:30:00.000Z'});
});
test('weekdays skip weekends and hourly recurrence uses elapsed duration',()=>{
 assert.deepEqual(occurrences({kind:'weekdays',startDate:'2026-10-23',time:'09:00'},'UTC','2026-10-24T12:00:00Z'),{latest:'2026-10-23T09:00:00.000Z',next:'2026-10-26T09:00:00.000Z'});
 assert.deepEqual(occurrences({kind:'hours',interval:24,startDate:'2026-03-07',time:'09:00'},'America/New_York','2026-03-08T14:30:00Z'),{latest:'2026-03-08T14:00:00.000Z',next:'2026-03-09T14:00:00.000Z'});
});
test('hourly start in a DST gap skips the nonexistent occurrence',()=>{
 assert.deepEqual(occurrences({kind:'hours',interval:1,startDate:'2026-03-08',time:'02:30'},'America/New_York','2026-03-08T07:00:00Z'),{latest:null,next:'2026-03-08T07:30:00.000Z'});
});

import { validateTaskInput, validateStore, requestIdentity } from '../scripts/scheduled-tasks-schema.mjs';
test('schedule boundaries reject unknown rule and task fields and corrupt stored state',()=>{
 const input={title:'Fixture',prompt:'Do work',sessionId:'session-fixture',enabled:true,rule:{kind:'days',interval:1,startDate:'2026-10-24',time:'09:00'}};
 assert.throws(()=>validateTaskInput({...input,timeZone:'UTC'}));
 assert.throws(()=>validateTaskInput({...input,rule:{...input.rule,weekdays:[1]}}));
 const task={...input,id:'task-fixture',timeZone:'UTC',nextRunAt:'2026-10-25T09:00:00.000Z',lastRunAt:null,lastError:null};
 assert.doesNotThrow(()=>validateStore({version:1,tasks:[task]}));
 assert.throws(()=>validateStore({version:1,tasks:[{...task,nextRunAt:'tomorrow'}]}));
 assert.throws(()=>validateStore({version:1,tasks:[{...task,timeZone:'invalid/timezone'}]}));
 assert.throws(()=>validateStore({version:1,tasks:[{...task,pending:{at:task.nextRunAt,message:{id:'fixture',role:'assistant',source:{kind:'schedule'},content:[]}}}]}));
 assert.equal(requestIdentity('req:2026-10-24'),true);
 assert.equal(requestIdentity('中'.repeat(43)),false);
});

import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { installScheduledTasks } from '../scripts/scheduled-tasks.mjs';
test('shared schedules only bind workspace Sessions and do not enumerate project histories',async t=>{
 const home=await mkdtemp(path.join(tmpdir(),'mind-schedule-shared-'));t.after(()=>rm(home,{recursive:true,force:true}));
 const routes=[],cleanups=[],resolved=[];
 const workspace={kind:'workspace',id:'ws',directory:'/workspace'};
 const registry={workspace,async forSession(id){resolved.push(id);if(id==='workspace-session')return workspace;if(id==='project-session')return{kind:'project',id:7,directory:'/workspace/project'};throw new Error('Unknown Session');}};
 const ctx={workspaceRegistry:{archivedSessionIds:[]},agents:{withoutInitiator:fn=>fn()},sessionController:{list(){throw new Error('Unscoped list would hydrate unrelated project histories');}},connection:{fetch:{register:route=>routes.push(route)}},effect:fn=>cleanups.push(fn())};
 t.after(async()=>{for(const cleanup of cleanups)await cleanup();});
 await installScheduledTasks(ctx,registry,home);
 const call=async sessionId=>{
  const request={operation:'create',task:{title:'Scheduled scope',prompt:'Do work',sessionId,enabled:false,rule:{kind:'days',interval:1,startDate:'2026-10-25',time:'09:00'}}};
  const response=await routes[0].fetch(new Request('http://local/api/mind/schedules',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({type:'client-request',rpcId:'test',method:'mind/schedules',payload:{args:{request}}})}));
  return(await response.json()).result;
 };
 assert.equal((await call('workspace-session')).ok,true);
 assert.equal((await call('project-session')).ok,false);
 assert.equal((await call('missing-session')).ok,false);
 assert.deepEqual(resolved,['workspace-session','project-session','missing-session']);
});

import { previewOccurrences } from '../scripts/scheduled-tasks-time.mjs';
import { classifyScheduleError } from '../scripts/scheduled-tasks.mjs';
test('preview returns five calendar occurrences with local offsets',()=>{
 const preview=previewOccurrences({kind:'days',interval:1,startDate:'2026-03-07',time:'02:30'},'America/New_York',Date.parse('2026-03-07T00:00:00Z'));
 assert.equal(preview.occurrences.length,5);
 assert.equal(preview.occurrences[0].local,'2026-03-07T02:30:00-05:00');
 assert.equal(preview.occurrences[1].local,'2026-03-09T02:30:00-04:00');
 const monthly=previewOccurrences({kind:'monthly',startDate:'2026-01-01',time:'09:00',dayOfMonth:31},'UTC',Date.parse('2026-02-01T00:00:00Z'));
 assert.deepEqual(monthly.occurrences.map(o=>o.at.slice(5,10)),['03-31','05-31','07-31','08-31','10-31']);
 const weeks=previewOccurrences({kind:'weeks',interval:2,startDate:'2026-10-21',time:'09:00',weekdays:[1,5]},'UTC',Date.parse('2026-10-23T10:00:00Z'));
 assert.equal(weeks.occurrences[0].at,'2026-11-02T09:00:00.000Z');
 assert.throws(()=>previewOccurrences({kind:'unknown'},'UTC',Date.now()));
});
test('schedule errors classify validation and private runtime failures',()=>{
 assert.equal(classifyScheduleError(new Error('Invalid schedule rule')).code,'INVALID_ARGUMENT');
 assert.equal(classifyScheduleError(new Error('Scheduled task not found')).code,'NOT_FOUND');
 assert.equal(classifyScheduleError(Object.assign(new Error('secret'),{code:'MODEL_UNAVAILABLE'})).retryable,false);
 assert.equal(classifyScheduleError(new Error('当前会话模型不可用，请选择可用模型')).code,'MODEL_UNAVAILABLE');
 assert.equal(classifyScheduleError(new Error('Schedule request identity was reused with different content')).code,'IDEMPOTENCY_CONFLICT');
 assert.deepEqual(classifyScheduleError(new Error('secret/path/token')),{code:'RUNTIME_UNAVAILABLE',message:'Scheduled task runtime is unavailable',retryable:false});
 assert.equal(classifyScheduleError(Object.assign(new Error('timeout'),{code:'ETIMEDOUT'})).retryable,true);
});
test('receipt survives restart and remains compact after task edits',async t=>{
 const home=await mkdtemp(path.join(tmpdir(),'mind-schedule-receipt-'));t.after(()=>rm(home,{recursive:true,force:true}));
 const routes=[],cleanups=[];
 const workspace={kind:'workspace',id:'ws',directory:'/workspace'};
 const ctx={workspaceRegistry:{archivedSessionIds:[]},agents:{withoutInitiator:fn=>fn()},connection:{fetch:{register:r=>routes.push(r)}},effect:fn=>cleanups.push(fn())};
 const registry={workspace,forSession:async()=>workspace};
 const call=async request=>(await(await routes.at(-1).fetch(new Request('http://local/api/mind/schedules',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({type:'client-request',rpcId:'fixture',method:'mind/schedules',payload:{args:{request}}})}))).json()).result;
 await installScheduledTasks(ctx,registry,home);
 const task={title:'fixture',prompt:'private prompt',sessionId:'fixture-session',enabled:false,rule:{kind:'days',interval:1,startDate:'2026-01-01',time:'09:00'}};
 const created=await call({operation:'create',requestId:'create-fixture',task});assert.equal(created.ok,true);
 assert.equal(created.value.creationRequestId,'create-fixture');assert.ok(created.value.createdAt);
 await cleanups.pop()();await installScheduledTasks(ctx,registry,home);
 const before=await readFile(path.join(home,'scheduled-tasks.json'),'utf8');
 const preview=await call({operation:'preview',rule:task.rule});assert.equal(preview.value.occurrences.length,5);
 const receipt=await call({operation:'receipt',requestId:'create-fixture'});
 assert.equal(await readFile(path.join(home,'scheduled-tasks.json'),'utf8'),before);
 assert.deepEqual(receipt.value,{requestId:'create-fixture',taskId:created.value.id,status:'persisted',operation:'create'});
 assert.deepEqual((await call({operation:'create',requestId:'create-fixture',task})).value,created.value);
 assert.equal((await call({operation:'create',requestId:'create-fixture',task:{...task,title:'changed'}})).error.code,'IDEMPOTENCY_CONFLICT');
 const edited=await call({operation:'update',id:created.value.id,requestId:'update-fixture',task:{...task,title:'edited',enabled:true}});
 assert.equal(edited.value.creationRequestId,'create-fixture');
 assert.equal(edited.value.lastMutationRequestId,'update-fixture');
 assert.equal(edited.value.createdAt,created.value.createdAt);
 assert.equal(Date.parse(edited.value.nextRunAtLocal),Date.parse(edited.value.nextRunAt));
 assert.deepEqual((await call({operation:'receipt',requestId:'create-fixture'})).value,receipt.value);
 const saved=JSON.parse(await readFile(path.join(home,'scheduled-tasks.json'),'utf8'));
 validateStore(saved);
 saved.requests['create-fixture'].status='delivered';
 assert.throws(()=>validateStore(saved));
 for(const cleanup of cleanups)await cleanup();
});
test('offline scheduled delivery preserves planned business date and actual execution time',async t=>{
 const home=await mkdtemp(path.join(tmpdir(),'mind-schedule-delivery-'));t.after(()=>rm(home,{recursive:true,force:true}));
 const {writeFile}=await import('node:fs/promises');
 const now=Date.now(), yesterday=new Date(now-86400000).toISOString().slice(0,10);
 const rule={kind:'days',interval:1,startDate:yesterday,time:'00:00'};
 const planned=occurrences(rule,'UTC',now).latest;
 const task={id:'legacy',title:'fixture',prompt:'Record scheduled date',sessionId:'fixture-session',enabled:true,rule,timeZone:'UTC',nextRunAt:planned,lastRunAt:null,lastError:null};
 await writeFile(path.join(home,'scheduled-tasks.json'),JSON.stringify({version:1,tasks:[task]}));
 const cleanups=[],messages=[];const workspace={kind:'workspace',id:'ws',directory:home};
 const ctx={workspaceRegistry:{archivedSessionIds:[]},agents:{withoutInitiator:fn=>fn()},connection:{fetch:{register(){}}},effect:fn=>cleanups.push(fn()),sessionController:{resolveAgent:async()=>({agent:{session:{},followup:m=>messages.push(m)}})},sessions:{flush:async()=>true},sessionQuery:{observeSession:async()=>({header:{cwd:home},events:[],[Symbol.dispose](){}})}};
 await installScheduledTasks(ctx,{workspace,forSession:async()=>workspace},home);
 for(const cleanup of cleanups)await cleanup();
 assert.equal(messages.length,1);
 const text=messages[0].content[0].text;
 const context=JSON.parse(text.split('执行上下文：')[1].split('\n')[0]);
 assert.equal(context.scheduledAt,planned);assert.equal(context.businessDate,planned.slice(0,10));assert.equal(context.timeZone,'UTC');assert.ok(Date.parse(context.executedAt)>=now);
});
