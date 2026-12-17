import {createProjectCatalogue} from './desktop-projects.mjs';
import { randomUUID } from 'node:crypto';
import {homedir} from 'node:os';
import { readFileSync, writeFileSync, renameSync, mkdirSync, lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { Broker } from './broker.mjs';
import { MAX_BUFFERED_UPLOAD } from './uploads.mjs';
import { ReplyInbox } from './reply-inbox.mjs';
import { desktopChatList, desktopChatStatus, readDesktopChatOptions } from './desktop-chat-metadata.mjs';
import {readHistory as localHistory} from './host.mjs';
import {desktopMessageWithImages, isThreadId} from './desktop-app-tools.mjs';

export function projectDesktopItem(item) {
  if (item.type !== 'functionCallOutput' || item.namespace !== 'codex_app' || !['send_message_to_thread','create_thread'].includes(item.name) || typeof item.output !== 'string') return item;
  const match=/^<codex_delegation>\s*<source_thread_id>([0-9a-f-]{36})<\/source_thread_id>\s*<input>([\s\S]*)<\/input>\s*<\/codex_delegation>\s*$/u.exec(item.output);
  return match ? {id:item.id,type:'userMessage',content:[{type:'text',text:match[2]}],startedAtMs:item.startedAtMs,completedAtMs:item.completedAtMs} : item;
}
const failure=(message,code=-32601)=>Object.assign(new Error(message),{rpcCode:code});
const activeStatus=status=>['inProgress','in-progress','running'].includes(status) ? 'inProgress' : status;
const HISTORY_PAGE_BYTES = 512 * 1024;

function historyLimit(value) {
  return Number.isSafeInteger(value) ? Math.min(100, Math.max(1, value)) : 20;
}

function desktopHistoryPage(history, cursor, requestedLimit, hasOlder = false) {
  const turns = [...(history ?? [])].reverse();
  let offset = Number(cursor ?? 0);
  if (typeof cursor === 'string' && cursor.startsWith('turn:')) {
    const index = turns.findIndex(turn => turn.id === cursor.slice(5));
    if (index < 0) throw failure('Chat history changed. Reopen this chat to load earlier messages.', -32602);
    offset = index + 1;
  }
  if (!Number.isSafeInteger(offset) || offset < 0) throw failure('Invalid history cursor', -32602);

  const limit = historyLimit(requestedLimit);
  const data = [];
  let bytes = 0;
  for (const turn of turns.slice(offset, offset + limit)) {
    const size = Buffer.byteLength(JSON.stringify(turn));
    // Keep complete turns, including the newest turn if it alone exceeds the target.
    if (data.length && bytes + size > HISTORY_PAGE_BYTES) break;
    data.push(turn);
    bytes += size;
  }
  const last = data.at(-1);
  return { data, nextCursor: last && (hasOlder || offset + data.length < turns.length) ? `turn:${last.id}` : null };
}

const READ_METHODS = new Set(['thread/read','thread/list','thread/items/list','thread/turns/list','model/list','account/read','account/rateLimits/read']);
export function readOnlyDesktopReader(reader) {
  return (method,params) => {
    if (!READ_METHODS.has(method)) throw failure('Independent Desktop reader is read-only');
    return reader.call(method,params);
  };
}
export async function createDesktopRuntime({reader,tools,codexHome=path.join(homedir(),'.codex'),backendVersion='unknown',stateDirectory,uploadDirectory,pollMs=2000,ackAttempts=12,projectReader=createProjectCatalogue({home:codexHome,tools}),historyReader=localHistory, optionReader=readDesktopChatOptions, defaultModel='', defaultEffort=''}) {
  mkdirSync(stateDirectory,{recursive:true,mode:0o700});
  const aliasFile=path.join(stateDirectory,'desktop-aliases.json');
  let aliases={};try{aliases=JSON.parse(readFileSync(aliasFile,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
  const persist=()=>{const temp=aliasFile+'.new';writeFileSync(temp,JSON.stringify(aliases)+'\n',{mode:0o600});renameSync(temp,aliasFile);};
  const nativeId=id=>aliases[id]?.realId??id;
  const clientId=id=>Object.entries(aliases).find(([,v])=>v.realId===id)?.[0]??id;
  const receiptFile=path.join(stateDirectory,'desktop-receipts.json');
  let receipts={};try{receipts=JSON.parse(readFileSync(receiptFile,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
  const saveReceipts=()=>{const temp=receiptFile+'.new';writeFileSync(temp,JSON.stringify(receipts)+'\n',{mode:0o600});renameSync(temp,receiptFile);};
  const pendingSends=new Map(),statusCache=new Map();
  const recent=new Map();
  const completionFloor=Math.floor(Date.now()/1000);
  let lastCatalogue=0, cataloguePending;
  const checkedForCompletion=new Map();
  const inbox=new ReplyInbox(path.join(stateDirectory,'reply-inbox.sqlite'),
    params=>broker.event({method:'bridge/inboxChanged',params}));

  function saveCompletion(id, turn, title) {
    if (closed || turn.status!=='completed') return;
    inbox.complete(id, turn.id, title);
  }

  async function refreshRecent(force=false) {
    if (cataloguePending) return cataloguePending;
    if (!force && Date.now()-lastCatalogue<4000) return;
    lastCatalogue=Date.now();
    cataloguePending=(async()=>{
      const list=desktopChatList(await tools.json('list_threads',{mode:'recent',limit:50}));
      if(closed)return;
      const previous=new Map(recent);
      recent.clear();
      for(const row of list) {
        const id=clientId(row.id);
        const old=previous.get(id);
        // The list can say "active" without reporting the current approval flags.
        if (row.status?.type==='active' && old?.status?.type==='active' && !Array.isArray(row.status.activeFlags))
          row.status=old.status;
        recent.set(id,row);
        if(JSON.stringify(old?.status)!==JSON.stringify(row.status))
          emit('thread/status/changed',{threadId:id,status:row.status,title:row.title});
        if(old?.isUnread!==row.isUnread && typeof row.isUnread==='boolean')
          emit('bridge/desktopReadState',{threadId:id,isUnread:row.isUnread});
      }
      for(const [id,old] of previous) if(old.status?.type==='active'&&!recent.has(id))
        emit('thread/status/changed',{threadId:id,status:{type:'idle'}});
      // Fetch only changed or active chats. The native summary supplies completion time
      // even when the independent reader has not loaded the conversation.
      const changed=list.filter(row=>{
        const before=previous.get(clientId(row.id));
        return row.status?.type==='active'||before?.status?.type==='active'||
          (row.updatedAt>=completionFloor && checkedForCompletion.get(row.id)!==row.updatedAt);
      });
      await Promise.allSettled(changed.map(async row=>{
        const detail=await tools.json('read_thread',{threadId:row.id,turnLimit:5,maxOutputCharsPerItem:0});
        if (closed) return;
        const id=clientId(row.id);
        const status=desktopChatStatus(detail.thread?.status);
        if (recent.get(id)===row && status && JSON.stringify(status)!==JSON.stringify(row.status)) {
          row.status=status;
          emit('thread/status/changed',{threadId:id,status,title:row.title});
        }
        for(const turn of (detail.turns??[]).slice().reverse())
          if(turn.completedAt>=completionFloor) saveCompletion(id,turn,row.title);
        if(checkedForCompletion.size>=256)checkedForCompletion.delete(checkedForCompletion.keys().next().value);
        checkedForCompletion.set(row.id,row.updatedAt);
      }));
    })().catch(()=>{}).finally(()=>{cataloguePending=null;});
    return cataloguePending;
  }

  function chatOptions(id, thread={}, response={}) {
    const saved=optionReader(codexHome,nativeId(id));
    const model=thread.model||response.model||saved.model;
    const effort=thread.reasoningEffort||response.reasoningEffort||saved.reasoningEffort;
    return {
      ...(model||defaultModel?{model:model||defaultModel}:{}),
      ...(effort||(!model&&defaultEffort)?{reasoningEffort:effort||defaultEffort}:{}),
    };
  }
  const readerCall=readOnlyDesktopReader(reader);
  let closed=false,polling=false;
  const watched=new Map(),snapshots=new Map();
  async function nativeStatus(id){
    const cached=statusCache.get(id);
    if(cached&&Date.now()-cached.at<1500)return cached.value;
    if(cached?.pending)return cached.pending;
    const pending=tools.json('read_thread',{threadId:nativeId(id),turnLimit:1,maxOutputCharsPerItem:0}).then(r=>{
      const value=desktopChatStatus(r.thread?.status);
      if(!value||typeof value.type!=='string')throw failure('Desktop status is unavailable');
      statusCache.set(id,{at:Date.now(),value});return value;
    }).catch(error=>{statusCache.delete(id);throw error;});
    statusCache.set(id,{...cached,pending});return pending;
  }
  function reconcile(id,thread){
    const candidates=Object.entries(receipts).filter(([,r])=>r.threadId===id);
    const used=new Set(Object.values(receipts).map(r=>r.itemId).filter(Boolean));
    let changed=false;
    for(const turn of thread.turns??[])for(let n=0;n<(turn.items??[]).length;n++){
      const item=turn.items[n];if(item.type!=='userMessage')continue;
      const text=(item.content??[]).filter(p=>p.type==='text').map(p=>p.text??'').join('\n');
      const pair=candidates.find(([,r])=>r.itemId===item.id)??(!used.has(item.id)&&candidates.find(([,r])=>!r.itemId&&!r.beforeIds.includes(item.id)&&r.prompt===text));
      if(!pair)continue;
      const [key,r]=pair;
      if(!r.itemId){r.itemId=item.id;r.turnId=turn.id;r.state='accepted';r.beforeIds=[];used.add(item.id);changed=true;}
      turn.items[n]={...item,clientUserMessageId:key,content:r.input};
    }
    if(changed)saveReceipts();return thread;
  }
  function normalize(thread,id=clientId(thread.id)){
    const copy={...thread,id};
    if(copy.turns)copy.turns=copy.turns.map(turn=>({...turn,status:activeStatus(turn.status),items:(turn.items??[]).map(projectDesktopItem)}));
    if(copy.status?.type==='notLoaded')copy.status={type:'idle'};
    return reconcile(id,copy);
  }
  async function readHistory(archived=false,cursor=null,searchTerm=''){
    if (!lastCatalogue) await refreshRecent();
    const history=await historyReader(codexHome,archived,cursor,searchTerm);
    return {...history,data:history.data.map(row=>{
      const thread=normalize(row), live=recent.get(thread.id);
      return live ? {...thread,status:live.status??thread.status,isUnread:live.isUnread} : thread;
    })};
  }
  async function readProjects(){const original=await projectReader(codexHome);const result={...original,assignments:{...original.assignments}};for(const [id,a] of Object.entries(aliases))if(a.realId&&result.assignments[a.realId]){result.assignments[id]=result.assignments[a.realId];delete result.assignments[a.realId];}return result;}
  function watchThread(id, snapshot) {
    watched.delete(id);
    watched.set(id, Date.now());
    if (watched.size > 6) {
      const oldest = watched.keys().next().value;
      watched.delete(oldest);
      snapshots.delete(oldest);
    }
    snapshots.set(id, snapshot);
  }

  async function readNewestTurns(id, limit) {
    const realId = nativeId(id);
    if (!isThreadId(realId)) throw failure('Invalid chat id', -32602);
    if (aliases[id] && !aliases[id].realId) return { data: [], nextCursor: null };
    let page;
    try {
      page = await readerCall('thread/turns/list', {
        threadId: realId, limit: historyLimit(limit), itemsView: 'full', sortDirection: 'desc',
      });
    } catch (error) {
      // Older CLI readers still expose the whole transcript through thread/read.
      if (error.rpcCode === -32601 ||
          /requires paginated history|unknown method|unknown variant|not supported|unsupported|not materialized|no rollout/i.test(error.message)) return null;
      throw error;
    }
    const thread = normalize({ id, turns: [...page.data].reverse(), status: await nativeStatus(id) }, id);
    watchThread(id, { ...thread, watchFloor: page.nextCursor ? thread.turns[0]?.id : undefined });
    return desktopHistoryPage(thread.turns, null, limit, Boolean(page.nextCursor));
  }

  async function read(id,includeTurns=true,watch=true){
    if(aliases[id]&&!aliases[id].realId){const d=aliases[id];return {thread:{id,preview:'',createdAt:d.createdAt,updatedAt:d.createdAt,cwd:d.cwd??'',status:{type:'idle'},turns:[]},model:d.model??null};}
    if(!isThreadId(nativeId(id)))throw failure('Invalid chat id',-32602);
    const response=await readerCall('thread/read',{threadId:nativeId(id),includeTurns});
    response.thread=normalize(response.thread,id);
    response.thread.status=await nativeStatus(id);
    Object.assign(response.thread,chatOptions(id,response.thread,response));
    const unread=recent.get(id)?.isUnread;
    if(typeof unread==='boolean') response.thread.isUnread=unread;
    if (watch && includeTurns) watchThread(id, response.thread);
    return response;
  }
  const emit=(method,params)=>broker.receive({method,params});
  function diff(id,before,after){
    const turns=new Map((before?.turns??[]).map(t=>[t.id,t]));
    for(const turn of after.turns??[]){const old=turns.get(turn.id);if(old?.status!=='inProgress'&&turn.status==='inProgress')emit('turn/started',{threadId:id,turn:{...turn,items:[]}});const items=new Map((old?.items??[]).map(i=>[i.id,i]));for(const item of turn.items??[])if(JSON.stringify(items.get(item.id))!==JSON.stringify(item))emit('item/completed',{threadId:id,turnId:turn.id,item});if(turn.status==='completed'&&(!old||old.status!=='completed')){
      saveCompletion(id,turn,after.name||recent.get(id)?.title);
      emit('turn/completed',{threadId:id,turn});
    }}
    if(JSON.stringify(before?.status)!==JSON.stringify(after.status))emit('thread/status/changed',{threadId:id,status:after.status??{type:'idle'}});
  }
  function prompt(input){const texts=[],images=[];for(const part of input??[]){if(part.type==='text')texts.push(part.text??'');else if(part.type==='localImage'){
    const filename=path.basename(part.path??'');const file=path.resolve(part.path??'');const root=realpathSync(uploadDirectory);const stat=lstatSync(file);
    if(path.dirname(file)!==root||stat.isSymbolicLink()||!stat.isFile()||stat.uid!==process.getuid()||(stat.mode&0o077)!==0||!stat.size||stat.size>MAX_BUFFERED_UPLOAD||!/^[0-9a-f-]{36}(\.[A-Za-z0-9]{1,12})?$/.test(filename))throw failure('Choose an image uploaded to this session',-32602);images.push({filename,path:file});
  }else throw failure('This Desktop companion supports text and uploaded images',-32602);}
    const value=desktopMessageWithImages(texts.join('\n'),images);if(!value.trim())throw failure('Enter a message',-32602);return value;
  }
  function checkOptions(params){if(params.sandbox||params.sandboxPolicy||params.approvalPolicy||params.approvalsReviewer||params.collaborationMode?.settings?.developer_instructions)throw failure('Change permissions or conversation mode in Desktop; this connection preserves its current policy',-32602);}
  async function send(id,params){
    checkOptions(params);const text=prompt(params.input);const draft=aliases[id];
    const receiptId=params.clientUserMessageId;
    if(receiptId!==undefined&&!isThreadId(receiptId))throw failure('Invalid client message id',-32602);
    const known=receiptId&&receipts[receiptId];
    if(known){if(known.threadId!==id||known.prompt!==text)throw failure('Client message id was reused',-32602);if(known.state==='accepted')return {};throw failure('Delivery is uncertain; check the chat before sending again',-32098);}
    const before=(await read(id,true,false)).thread;
    if(receiptId){receipts[receiptId]={threadId:id,prompt:text,input:params.input,beforeIds:(before.turns??[]).flatMap(t=>(t.items??[]).map(i=>i.id)),state:'submitting'};saveReceipts();}
    try{
      if(draft&&!draft.realId){if(draft.state!=='draft')throw failure('Check Desktop before retrying the first message; it was not resent',-32098);draft.state='submitting';persist();
        const model=params.model||draft.model||defaultModel;
        const effort=params.effort||(model && model===defaultModel ? defaultEffort : '');
        draft.realId=await tools.createChat(await tools.targetForCwd(draft.cwd),text,model||undefined,effort||undefined);
        draft.state='created';persist();
      }else{
        const saved=optionReader(codexHome,nativeId(id));
        const model=params.model||(!saved.model?defaultModel:'');
        const thinking=params.effort||(!params.model&&!saved.model?defaultEffort:'');
        const args={threadId:nativeId(id),prompt:text,...(model?{model}:{}),...(thinking?{thinking}:{})};
        await tools.tool('send_message_to_thread',args);
      }
    }catch(error){if(receiptId){receipts[receiptId].state='uncertain';saveReceipts();}if(draft&&!draft.realId){draft.state='uncertain';persist();}if(error.rpcCode)throw error;throw failure('Delivery is uncertain; check the Desktop conversation before sending again',-32098);}
    if(receiptId){receipts[receiptId].state='accepted';saveReceipts();}
    statusCache.delete(id);watched.set(id,Date.now());
    // Wait for the native writer's new turn, without starting or resuming another writer.
    for(let n=0;n<ackAttempts;n++){
      let after;try{after=(await read(id,true,false)).thread;}catch{return {}; }
      const seen=new Set((before.turns??[]).flatMap(t=>(t.items??[]).map(i=>i.id)));
      const matching=after.turns?.find(t=>(t.items??[]).some(i=>i.type==='userMessage'&&!seen.has(i.id)&&(receiptId?i.clientUserMessageId===receiptId:(i.content??[]).filter(p=>p.type==='text').map(p=>p.text??'').join('\n')===text)));
      if(matching){
        diff(id,before,after);snapshots.set(id,after);return {turn:matching};
      }
      await new Promise(r=>setTimeout(r,250));
    }
    // Native accepted the delivery. An empty ack cannot be mistaken for a fake completed turn.
    return {};
  }
  async function call(method,params={}){
    const id=params.threadId;
    switch(method){
      case 'initialize': return {userAgent:'Custom Codex Desktop companion'};
      case 'thread/list':return readHistory(params.archived===true,params.cursor??null,params.searchTerm??'');
      case 'model/list':return readerCall('model/list',params);
      case 'thread/loaded/list':{
        await refreshRecent();
        return {data:[...recent].filter(([,row])=>row.status?.type==='active').map(([id])=>id)};
      }
      case 'thread/archive':
      case 'thread/unarchive':{
        if(!isThreadId(nativeId(id))||(aliases[id]&&!aliases[id].realId))
          throw failure('Choose an existing Desktop chat',-32602);
        const archived=method==='thread/archive';
        if(archived&&(await nativeStatus(id)).type==='active')
          throw failure('Wait for this chat to finish before archiving it',-32602);
        await tools.tool('set_thread_archived',{threadId:nativeId(id),source:'codex',hostId:'local',archived});
        recent.delete(id);lastCatalogue=0;
        if(archived){watched.delete(id);snapshots.delete(id);}
        return {};
      }
      case 'thread/readState':{
        if(!isThreadId(nativeId(id))||(aliases[id]&&!aliases[id].realId))return {};
        const serial=inbox.serial(id);
        await tools.tool('set_thread_read_state',{threadId:nativeId(id),source:'codex',hostId:'local',read:true});
        const current=recent.get(id);
        if(current)recent.set(id,{...current,isUnread:false});
        if(serial)inbox.read(id,serial);
        emit('bridge/desktopReadState',{threadId:id,isUnread:false});
        return {};
      }
      case 'thread/read':return read(id,params.includeTurns!==false);
      case 'thread/resume':checkOptions(params);return read(id,!params.excludeTurns);
      case 'thread/items/list': {
        const realId = nativeId(id);
        if (!isThreadId(realId)) throw failure('Invalid chat id', -32602);
        if (aliases[id] && !aliases[id].realId) return { data: [], nextCursor: null };
        const page = await readerCall(method, { ...params, threadId: realId });
        return { ...page, data: page.data.map(row => ({ ...row, item: projectDesktopItem(row.item) })) };
      }
      case 'thread/turns/list': {
        if (params.cursor == null) {
          const page = await readNewestTurns(id, params.limit);
          if (page) return page;
        }
        const {thread} = await read(id, true);
        return desktopHistoryPage(thread.turns, params.cursor, params.limit);
      }
      case 'thread/start':{checkOptions(params);const id=randomUUID();const projects=await readProjects();const project=params.projectId?projects.projects.find(p=>p.id===params.projectId):null;const cwd=params.cwd??project?.rootPaths?.[0];if(params.projectId&&!project)throw failure('Choose a saved Desktop project',-32602);aliases[id]={state:'draft',createdAt:Math.floor(Date.now()/1000),...(cwd?{cwd}:{}),...(params.model?{model:params.model}:{})};persist();return read(id,true);}
      case 'turn/start':{
        const key=params.clientUserMessageId;
        if(key&&pendingSends.has(key)){const existing=pendingSends.get(key);if(existing.signature!==JSON.stringify(params))throw failure('Client message id was reused',-32602);return existing.pending;}
        const pending=send(id,params);
        if(key)pendingSends.set(key,{pending,signature:JSON.stringify(params)});
        try{return await pending;}finally{if(key)pendingSends.delete(key);}
      }
      case 'account/read':return {account:null,requiresOpenaiAuth:false};
      case 'account/rateLimits/read':return {rateLimits:null,rateLimitsByLimitId:{}};
      default:throw failure('Use Desktop for this control; native history and message delivery are available here');
    }
  }
  const broker=new Broker({inbox,upstream(message){Promise.resolve(call(message.method,message.params)).then(result=>broker.receive({id:message.id,result}),error=>broker.receive({id:message.id,error:{code:error.rpcCode??-32002,message:error.message}}));return true;},desktop(){}});
  broker.initResult={userAgent:'Custom Codex Desktop companion'};broker.ready=true;broker.desktopNotificationSeen=true;
  const timer = setInterval(async () => {
    if (closed || polling) return;
    polling = true;
    try {
      await refreshRecent();
      if (!broker.clients.size) return;
      for (const id of [...watched.keys()]) {
        if (closed) break;
        const before = snapshots.get(id);
        try {
          const {thread: after} = await read(id, true, false);
          if (closed || !watched.has(id) || snapshots.get(id) !== before) continue;
          if (before) {
            const floor = before.watchFloor
              ? (after.turns ?? []).findIndex(turn => turn.id === before.watchFloor)
              : 0;
            // The first page only seeded recent turns. Earlier history isn't a live update.
            if (floor >= 0) diff(id, before, floor > 0 ? { ...after, turns: after.turns.slice(floor) } : after);
          }
          snapshots.set(id, after);
        } catch {
          // Keep the last valid snapshot during transient reader errors.
        }
      }
    } finally {
      polling = false;
    }
  }, pollMs);
  timer.unref();
  return {broker,call,readHistory,readProjects,codexHome,backendVersion,runtimeMode:'desktop-companion',backendPid:process.pid,capabilities:{desktopDirectFollowups:true,desktopReadState:true,desktopDefaultModel:defaultModel,desktopDefaultEffort:defaultEffort},close(){if(closed)return;closed=true;clearInterval(timer);broker.ready=false;inbox.close();}};
}
