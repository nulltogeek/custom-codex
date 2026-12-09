import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {get} from 'node:http';
import {buffer} from 'node:stream/consumers';
import {gunzipSync} from 'node:zlib';
import {createAuthentication,passwordAccount} from '../auth.mjs';
import {Broker} from '../broker.mjs';
import {createHost} from '../host.mjs';
import {WebSocket} from 'ws';
test('ambiguous native delivery closes transport instead of reporting a definitive rejection',async()=>{
 let broker;broker=new Broker({upstream:request=>{broker.receive({id:request.id,error:{code:-32098,message:'Delivery uncertain'}});return true;},desktop(){}});broker.ready=true;broker.initResult={};
 const token='a'.repeat(43);const host=createHost({broker,token,port:0,runtimeMode:'desktop-companion'});const port=await host.listen();
 const peer=new WebSocket('ws://127.0.0.1:'+port+'/v1/rpc',{headers:{Authorization:'Bearer '+token}});const errors=[];peer.on('message',raw=>{const frame=JSON.parse(raw.toString());if(frame.error)errors.push(frame.error);});
 try{await once(peer,'open');const closing=once(peer,'close');peer.send(JSON.stringify({id:1,method:'turn/start',params:{threadId:'fixture',input:[{type:'text',text:'hello'}]}}));const [code]=await closing;assert.equal(code,1011);assert.deepEqual(errors,[]);}finally{peer.close();host.close();}
});

test('Desktop companion negotiates compression while preserving mobile history and catalogue contents', async t => {
  const result={data:Array.from({length:20},(_,index)=>({id:`turn-${index}`,summary:'Repeated history data.'.repeat(30)}))};
  const broker=new Broker({upstream:request=>{
    broker.receive({id:request.id,result});
    return true;
  },desktop(){}});
  broker.ready=true;
  broker.initResult={};
  const login={username:'owner',password:'companion test password'};
  const authentication=createAuthentication(passwordAccount(login.username,login.password));
  const context={broker,runtimeMode:'desktop-companion',
    readHistory:async()=>result,readProjects:async()=>({projects:result.data})};
  const host=createHost({...context,authentication,resolveRuntime:async()=>context,port:0});
  t.after(()=>host.close());
  const base='http://127.0.0.1:'+await host.listen();
  const response=await fetch(base+'/v1/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(login)});
  assert.equal(response.status,200);
  const headers={Authorization:'Bearer '+(await response.json()).token};

  for (const perMessageDeflate of [true,false]) {
    const peer=new WebSocket(base.replace('http','ws')+'/v1/rpc',{headers,perMessageDeflate});
    try {
      await once(peer,'open');
      assert.equal(peer.extensions,perMessageDeflate?'permessage-deflate':'');
      const received=once(peer,'message');
      peer.send(JSON.stringify({id:1,method:'thread/turns/list',params:{threadId:'fixture'}}));
      const [message]=await received;
      assert.deepEqual(JSON.parse(message).result,result);
    } finally {
      peer.close();
    }
  }

  async function catalogue(url, encoding) {
    const res=await new Promise((resolve,reject)=>{
      get(base+url,{headers:{...headers,'Accept-Encoding':encoding}},resolve).once('error',reject);
    });
    assert.equal(res.statusCode,200);
    assert.equal(res.headers.vary,'Accept-Encoding');
    return {headers:res.headers,body:await buffer(res)};
  }
  for (const url of ['/v1/history','/v1/projects']) {
    const identity=await catalogue(url,'gzip;q=0, *;q=1');
    assert.equal(identity.headers['content-encoding'],undefined);
    const zipped=await catalogue(url,'br, gzip');
    assert.equal(zipped.headers['content-encoding'],'gzip');
    assert.deepEqual(gunzipSync(zipped.body),identity.body);
    assert.ok(zipped.body.length<identity.body.length);
  }
});
