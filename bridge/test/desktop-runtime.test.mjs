import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {buffer} from 'node:stream/consumers';
import {createDesktopRuntime,projectDesktopItem,readOnlyDesktopReader} from '../desktop-runtime.mjs';
import {chatFile} from '../chat-files.mjs';

const native='11111111-1111-4111-8111-111111111111';
const envelope=(text,id=randomUUID())=>({id,type:'functionCallOutput',namespace:'codex_app',name:'send_message_to_thread',output:`<codex_delegation><source_thread_id>${native}</source_thread_id><input>${text}</input></codex_delegation>`});
async function fixture(t,{fail=false,delayEcho=false,unrelated=false,nativeSummaryStatus,nativePages=false}={}){
 const root=mkdtempSync(path.join(tmpdir(),'desktop-runtime-')),uploads=path.join(root,'uploads');mkdirSync(uploads,{mode:0o700});
 const state={threads:new Map([[native,{id:native,status:{type:'notLoaded'},turns:[{id:'old',status:'completed',items:[{id:'old-input',type:'userMessage',content:[{type:'text',text:'Hello'}]}]}]}]]),reads:[],sends:0,creates:0,status:nativeSummaryStatus??'idle',queued:[]};
 const add=(id,text)=>state.threads.get(id).turns.push({id:randomUUID(),status:'completed',items:[envelope(text),{id:randomUUID(),type:'agentMessage',text:'Reply'}]});
 const options={stateDirectory:root,uploadDirectory:uploads,pollMs:10,ackAttempts:1,
 reader:{async call(method,params){
   state.reads.push(method);
   if (method==='model/list') return {data:[]};
   const thread=structuredClone(state.threads.get(params.threadId));
   if (method==='thread/read') return {thread};
   if (method==='thread/turns/list') {
     if (!nativePages) throw Object.assign(Error('requires paginated history'), {rpcCode:-32601});
     assert.equal(params.sortDirection, 'desc');
     assert.equal(params.itemsView, 'full');
     const turns = [...thread.turns].reverse();
     return {data:turns.slice(0,params.limit),nextCursor:turns.length>params.limit?'native-next':null};
   }
   assert.equal(method,'thread/items/list');
   const turn=thread.turns.find(turn=>turn.id===params.turnId);
   return {data:turn.items.map(item=>({turnId:turn.id,item})),nextCursor:null};
 }},
 tools:{async json(name,args){
   if(name==='list_threads')return {threads:nativeSummaryStatus===undefined?[]:[{kind:'codex',hostId:'local',id:native,status:nativeSummaryStatus,isUnread:true}]};
   assert.equal(name,'read_thread');
   assert.deepEqual(Object.keys(args).sort(), ['maxOutputCharsPerItem','threadId','turnLimit']);
   assert.ok([1,5].includes(args.turnLimit));
   assert.equal(args.maxOutputCharsPerItem,0);
   const status=typeof state.status==='string' ? {type:state.status} : state.status;
   return {thread:{status}};
 },async targetForCwd(){return {type:'projectless'};},async createChat(_target,prompt){state.creates++;if(fail)throw Error('timeout');const id=randomUUID();state.threads.set(id,{id,status:{type:'idle'},turns:[]});add(id,prompt);return id;},async tool(name,args){state.sends++;assert.equal(name,'send_message_to_thread');if(fail)throw Error('timeout');if(unrelated)state.threads.get(args.threadId).turns[0].items.push({id:randomUUID(),type:'commandExecution',command:'pwd'});if(delayEcho)state.queued.push(()=>add(args.threadId,args.prompt));else add(args.threadId,args.prompt);return {success:true};}},
 historyReader:()=>({data:[...state.threads.values()].map(t=>structuredClone(t)),nextCursor:null}),projectReader:()=>({projects:[],assignments:{}}),
 };const runtime=await createDesktopRuntime(options);
 t.after(()=>{runtime.close();rmSync(root,{recursive:true,force:true});});return {runtime,state,root,uploads,options};
}
const params=(receipt=randomUUID(),text='Hello')=>({threadId:native,clientUserMessageId:receipt,input:[{type:'text',text}]});
test('projects only typed Desktop envelopes without modifying the source',()=>{const item=envelope('Hello');assert.equal(projectDesktopItem(item).type,'userMessage');assert.equal(item.type,'functionCallOutput');assert.equal(projectDesktopItem({...item,namespace:'other'}).type,'functionCallOutput');});
test('independent reader denies all writer methods',()=>{let calls=0;const read=readOnlyDesktopReader({call(){calls++;}});for(const method of ['turn/start','thread/resume','thread/start','turn/interrupt'])assert.throws(()=>read(method,{}));assert.equal(calls,0);});
test('resume and history read never resume an independent writer',async t=>{const {runtime,state}=await fixture(t);await runtime.call('thread/resume',{threadId:native});await runtime.call('thread/turns/list',{threadId:native});assert.equal(state.sends,0);assert.deepEqual(state.reads,['thread/read','thread/turns/list','thread/read']);});
test('receipt binds only the new native input and dedupes the same request',async t=>{const {runtime,state}=await fixture(t);const p=params();const result=await runtime.call('turn/start',p);assert.equal(result.turn.items[0].clientUserMessageId,p.clientUserMessageId);const r=await runtime.call('thread/read',{threadId:native});assert.equal(r.thread.turns[0].items[0].clientUserMessageId,undefined);await runtime.call('turn/start',p);assert.equal(state.sends,1);});
test('concurrent duplicate requests invoke the native mutation once',async t=>{const {runtime,state}=await fixture(t);const p=params();await Promise.all([runtime.call('turn/start',p),runtime.call('turn/start',p)]);assert.equal(state.sends,1);});
test('late echo is reconciled after an empty ack; unrelated tool activity is not a turn ack',async t=>{const {runtime,state}=await fixture(t,{delayEcho:true,unrelated:true});const p=params();assert.deepEqual(await runtime.call('turn/start',p),{});state.queued.shift()();const r=await runtime.call('thread/read',{threadId:native});assert.equal(r.thread.turns.at(-1).items[0].clientUserMessageId,p.clientUserMessageId);});
test('identical deliberate inputs receive distinct durable receipts',async t=>{const {runtime}=await fixture(t);const a=params(),b=params();await runtime.call('turn/start',a);await runtime.call('turn/start',b);const r=await runtime.call('thread/read',{threadId:native});assert.equal(r.thread.turns[1].items[0].clientUserMessageId,a.clientUserMessageId);assert.equal(r.thread.turns[2].items[0].clientUserMessageId,b.clientUserMessageId);});
test('image native envelope is projected back to its original image input',async t=>{const {runtime,uploads}=await fixture(t);const file=path.join(uploads,randomUUID()+'.jpg');writeFileSync(file,'fixture',{mode:0o600});const p={...params(),input:[{type:'localImage',path:file},{type:'text',text:'Photo'}]};const result=await runtime.call('turn/start',p);assert.deepEqual(result.turn.items[0].content,p.input);});
test('ambiguous delivery never retries, even for the same receipt',async t=>{const {runtime,state}=await fixture(t,{fail:true});const p=params();for(let n=0;n<2;n++)await assert.rejects(runtime.call('turn/start',p),e=>e.rpcCode===-32098);assert.equal(state.sends,1);});
test('new native chat preserves its client alias and the first receipt across refresh',async t=>{const {runtime,state,root}=await fixture(t);const {thread}=await runtime.call('thread/start',{});const p={...params(),threadId:thread.id};await runtime.call('turn/start',p);const r=await runtime.call('thread/read',{threadId:thread.id});assert.equal(r.thread.id,thread.id);assert.equal(r.thread.turns[0].items[0].clientUserMessageId,p.clientUserMessageId);assert.equal(state.creates,1);const saved=JSON.parse(readFileSync(path.join(root,'desktop-aliases.json'),'utf8'));assert.ok(saved[thread.id].realId);});
test('policy and untrusted images fail before delivery',async t=>{const {runtime,state}=await fixture(t);await assert.rejects(runtime.call('turn/start',{...params(),sandbox:'danger-full-access'}));await assert.rejects(runtime.call('turn/start',{...params(),input:[{type:'localImage',path:'/etc/passwd'}]}));assert.equal(state.sends,0);});
test('native approval status survives when the independent reader reports notLoaded',async t=>{
  t.mock.timers.enable({apis:['Date']});
  const {runtime,state}=await fixture(t);
  const frames=[];
  runtime.broker.addClient('fixture',frame=>frames.push(frame));
  runtime.broker.clients.get('fixture').subscribed=true;
  state.status={type:'active',activeFlags:['waitingOnApproval']};
  const {thread}=await runtime.call('thread/read',{threadId:native});
  assert.deepEqual(thread.status,state.status);
  assert.deepEqual(runtime.broker.snapshot().pendingRequests,[]);

  state.status={type:'active',activeFlags:[]};
  t.mock.timers.tick(1600);
  for(let attempt=0;frames.length===0&&attempt<50;attempt++)
    await new Promise(resolve=>setTimeout(resolve,5));
  assert.deepEqual(frames.at(-1)?.message,{
    method:'thread/status/changed',params:{threadId:native,status:state.status},
  });
});
test('poll emits full projected messages and one completion',async t=>{const {runtime,state}=await fixture(t);const frames=[];runtime.broker.addClient('fixture',frame=>frames.push(frame));runtime.broker.clients.get('fixture').subscribed=true;await runtime.call('thread/read',{threadId:native});state.threads.get(native).turns.push({id:'new',status:'completed',items:[envelope('Phone')]});await new Promise(r=>setTimeout(r,60));const events=frames.filter(f=>f.type==='event').map(f=>f.message);assert.equal(events.filter(e=>e.method==='turn/completed').length,1);assert.ok(events.some(e=>e.method==='item/completed'&&e.params.item.type==='userMessage'));});

test('receipt and duplicate-delivery protection survive a companion restart',async t=>{const {runtime,state,options}=await fixture(t);const p=params();await runtime.call('turn/start',p);runtime.close();const restarted=await createDesktopRuntime(options);t.after(()=>restarted.close());await restarted.call('turn/start',p);assert.equal(state.sends,1);assert.equal((await restarted.call('thread/read',{threadId:native})).thread.turns[1].items[0].clientUserMessageId,p.clientUserMessageId);});
test('ambiguous native receipt is never resent after a companion restart',async t=>{const {runtime,state,options}=await fixture(t,{fail:true});const p=params();await assert.rejects(runtime.call('turn/start',p),e=>e.rpcCode===-32098);runtime.close();const restarted=await createDesktopRuntime(options);t.after(()=>restarted.close());await assert.rejects(restarted.call('turn/start',p),e=>e.rpcCode===-32098);assert.equal(state.sends,1);});

test('Desktop string and object statuses reach the project catalogue, events, and loaded-chat inventory', async t => {
  for (const nativeSummaryStatus of ['active', {type:'active'}]) {
    const {runtime}=await fixture(t,{nativeSummaryStatus});
    const frames=[];
    runtime.broker.addClient('fixture',frame=>frames.push(frame));
    runtime.broker.clients.get('fixture').subscribed=true;
    const history=await runtime.readHistory();
    assert.deepEqual(history.data[0].status,{type:'active'});
    assert.equal(history.data[0].isUnread,true);
    assert.deepEqual(await runtime.call('thread/loaded/list'),{data:[native]});
    assert.ok(frames.some(frame=>frame.message?.method==='thread/status/changed' &&
      frame.message.params.threadId===native && frame.message.params.status.type==='active'));
  }
});

test('recent Desktop polling announces approvals in an unopened chat and clears them after resolution',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  const {runtime,state}=await fixture(t,{nativeSummaryStatus:'active'});
  state.status={type:'active',activeFlags:['waitingOnApproval']};
  const statuses=[];
  runtime.broker.addClient('fixture',frame=>{
    if (frame.message?.method==='thread/status/changed') statuses.push(frame.message.params.status);
  });
  runtime.broker.clients.get('fixture').subscribed=true;
  const {data}=await runtime.readHistory();
  assert.deepEqual(data[0].status,state.status);
  assert.deepEqual(statuses.at(-1),state.status);
  assert.deepEqual(state.reads,[]);

  state.status={type:'active',activeFlags:[]};
  t.mock.timers.tick(4100);
  for(let attempt=0;statuses.length<3&&attempt<50;attempt++)
    await new Promise(resolve=>setTimeout(resolve,5));
  assert.deepEqual(statuses,[{type:'active'},{type:'active',activeFlags:['waitingOnApproval']},state.status]);
});

test('downloads a normalized file reference through the paginated Desktop reader', async t => {
  const {runtime,state,root}=await fixture(t);
  const {thread:alias}=await runtime.call('thread/start',{});
  assert.deepEqual(await runtime.call('thread/items/list',{threadId:alias.id}),{data:[],nextCursor:null});
  await runtime.call('turn/start',{...params(),threadId:alias.id});
  const nativeThread=state.threads.get([...state.threads.keys()].at(-1));
  const turn=nativeThread.turns[0], reply=turn.items.at(-1);
  nativeThread.historyMode='paginated';
  nativeThread.cwd=root;
  reply.text='[Report]( report.pdf )';
  const bytes=Buffer.from('%PDF-chat-file');
  writeFileSync(path.join(root,'report.pdf'), bytes);
  const ids={threadId:alias.id,turnId:turn.id,itemId:reply.id};
  const digest=createHash('sha256').update('report.pdf').digest('hex');
  for (const [input,byHash] of [[{source:'report.pdf'},false],[{file:digest},true]]) {
    const result=await chatFile(runtime,{...ids,...input},byHash);
    assert.equal(result.name,'report.pdf');
    assert.deepEqual(await buffer(result.chunks),bytes);
  }
  assert.ok(state.reads.includes('thread/items/list'));
  await assert.rejects(chatFile(runtime,{...ids,source:'other.pdf'}),{status:403});
});

test('mobile history fits a byte budget and keeps older turns stable while new turns arrive', async t => {
  const {runtime,state}=await fixture(t);
  const thread=state.threads.get(native);
  const makeTurn=(id,length)=>({id,status:'completed',items:[{id:'message-'+id,type:'agentMessage',text:'x'.repeat(length)}]});
  const largeOld=makeTurn('large-old',550_000);
  const first=makeTurn('first',200_000), second=makeTurn('second',200_000);
  const latest=makeTurn('latest',200_000);
  thread.turns=[largeOld,first,second,latest];
  const start=await runtime.call('thread/turns/list',{threadId:native,limit:20});
  assert.deepEqual(start.data,[latest,second]);
  assert.equal(start.nextCursor,'turn:second');
  thread.turns.push(makeTurn('new-arrival',1));
  const older=await runtime.call('thread/turns/list',{threadId:native,cursor:start.nextCursor});
  assert.deepEqual(older.data,[first]);
  assert.equal(older.nextCursor,'turn:first');
  const last=await runtime.call('thread/turns/list',{threadId:native,cursor:older.nextCursor});
  assert.deepEqual(last.data,[largeOld]);
  assert.equal(last.nextCursor,null);
  const legacy=await runtime.call('thread/turns/list',{threadId:native,cursor:'3',limit:1});
  assert.deepEqual(legacy.data,[first]);
});

test('opening a modern chat reads only the requested page and keeps live updates out of earlier history', async t => {
  const {runtime,state}=await fixture(t,{nativePages:true});
  const thread=state.threads.get(native), frames=[];
  thread.turns.push({id:'initial',status:'completed',items:[{id:'reply',type:'agentMessage',text:'Initial reply'}]});
  const page=await runtime.call('thread/turns/list',{threadId:native,limit:1});
  assert.deepEqual(page.data.map(turn=>turn.id),['initial']);
  assert.equal(page.nextCursor,'turn:initial');
  assert.deepEqual(state.reads,['thread/turns/list']);
  runtime.broker.addClient('fixture',frame=>frames.push(frame));
  runtime.broker.clients.get('fixture').subscribed=true;
  thread.turns.push({id:'next',status:'completed',items:[{id:'new',type:'agentMessage',text:'Live reply'}]});
  const deadline=Date.now()+700;
  const completions=()=>frames.filter(frame=>frame.message?.method==='item/completed');
  while (!completions().length && Date.now()<deadline) await new Promise(r=>setTimeout(r,10));
  assert.deepEqual(completions().map(frame=>frame.message.params.item.id),['new']);
  const older=await runtime.call('thread/turns/list',{threadId:native,cursor:page.nextCursor});
  assert.deepEqual(older.data.map(turn=>turn.id),['old']);
});
