// Isolated native CLI fixture: real schedule dispatcher and inventory projection.
import http from 'node:http';
import path from 'node:path';
import { installScheduledTasks } from '../../scripts/scheduled-tasks.mjs';
import { sessionInventory } from '../../scripts/session-inventory.mjs';
const home=process.argv[2];
if(!home||!path.isAbsolute(home))throw new Error('Absolute HOME_PATH required');
const workspace={kind:'workspace',id:'fixture-workspace',directory:home};
const routes=new Map(),cleanups=[];
const ctx={workspaceRegistry:{archivedSessionIds:[]},agents:{withoutInitiator:fn=>fn()},connection:{fetch:{register:r=>routes.set(r.path,r)}},effect:fn=>cleanups.push(fn()),logger:console};
await installScheduledTasks(ctx,{workspace,async forSession(id){if(id!=='fixture-session')throw Object.assign(new Error('Session unavailable'),{code:'SCOPE_DENIED'});return workspace;}},home);
const sessions={list:async()=>({items:[{sessionId:'fixture-session',cwd:home,title:'Fixture Session',updatedAt:'2026-01-01T00:00:00Z'}]}),inspect:async()=>({meta:{cwd:home,createdAt:'2026-01-01T00:00:00Z'},events:[]})};
const server=http.createServer(async(req,res)=>{
 try{
  const url=new URL(req.url,'http://localhost');
  if(req.method==='GET'&&url.searchParams.get('token')==='fixture'){res.writeHead(303,{'set-cookie':'fixture=authorized; Path=/; HttpOnly',location:'/'});res.end();return;}
  if(!req.headers.cookie?.includes('fixture=authorized')){res.writeHead(401);res.end();return;}
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  const request=new Request(url,{method:req.method,headers:req.headers,body:Buffer.concat(chunks)});
  let response;
  if(url.pathname==='/api/mind/session/inventory'){
   const frame=await request.json();const {input,authorization}=frame.payload.args.request;
   let value;try{value={page:await sessionInventory(sessions,workspace,input,authorization)};}catch(error){value={error:{code:error.code??'RUNTIME_UNAVAILABLE',message:error.message,retryable:false}};}
   response=Response.json({type:'server-response',rpcId:frame.rpcId,result:{ok:true,value}});
  }else {const route=routes.get(url.pathname);response=route?await route.fetch(request):new Response('missing',{status:404});}
  res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));
 }catch(error){res.writeHead(500);res.end(String(error));}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
console.log(`http://127.0.0.1:${server.address().port}/`);
process.stdin.resume();process.stdin.on('end',async()=>{for(const cleanup of cleanups)await cleanup();server.close();});
