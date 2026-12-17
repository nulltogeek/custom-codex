#!/usr/bin/env node
import {homedir, userInfo} from 'node:os';
import {join, dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {isIP} from 'node:net';
import {startRuntime} from './standalone.mjs';
import {createDesktopTools} from './desktop-app-tools.mjs';
import {createDesktopRuntime} from './desktop-runtime.mjs';
import {selectedProvider} from './provider-gateway.mjs';
import {transcriptionProvider} from './dictation.mjs';
import {createHost} from './host.mjs';
import {createUserAuthentication} from './users.mjs';

/** Optional owner-only companion. The independent CLI is used exclusively for reads. */
export async function startDesktopCompanion({
  backendPath=process.env.CODEX_REAL_CLI_PATH ?? '/usr/lib/chatgpt/resources/codex',
  codexHome=process.env.CODEX_HOME ?? join(homedir(),'.codex'),
  accountFile=process.env.CODEX_LOGIN_ACCOUNT_FILE ?? join(homedir(),'.local/share/custom-codex-desktop/account.json'),
  initialLoginFile=process.env.CODEX_INITIAL_LOGIN_FILE ?? join(dirname(accountFile),'initial-login.json'),
  stateDirectory=process.env.CODEX_DESKTOP_STATE_DIRECTORY ?? join(dirname(accountFile),'desktop'),
  uploadDirectory=process.env.CODEX_UPLOAD_DIRECTORY ?? join(dirname(accountFile),'uploads'),
  webDirectory=process.env.CODEX_WEB_DIRECTORY,
  browserOrigin=process.env.CODEX_BROWSER_ORIGIN,
  port=Number(process.env.CODEX_BRIDGE_PORT ?? 8787), bindAddress=process.env.CODEX_BRIDGE_BIND ?? '127.0.0.1',
  username=process.env.CODEX_LOGIN_USERNAME ?? userInfo().username,
  callerThreadId=process.env.CODEX_DESKTOP_CALLER_THREAD_ID,
  defaultModel=process.env.CODEX_DESKTOP_DEFAULT_MODEL ?? '',
  defaultEffort=process.env.CODEX_DESKTOP_DEFAULT_EFFORT ?? '',
}={}) {
  if(!Number.isInteger(port)||port<0||port>65535||!isIP(bindAddress))throw Error('Invalid companion listen address');
  const tools=createDesktopTools({callerThreadId});
  // Fail before starting a reader if this Desktop version lacks the required control API.
  await tools.json('list_projects',{});
  let host,adapter,transcribe;
  try { transcribe=transcriptionProvider(selectedProvider(codexHome)); }
  catch { /* Desktop account sign-in can run without a provider API key. */ }
  const reader=await startRuntime({backendPath,codexHome,cwd:homedir(),onStopped:()=>{adapter?.close();host?.close();}});
  try {
    adapter=await createDesktopRuntime({reader,tools,codexHome,stateDirectory,uploadDirectory,defaultModel,defaultEffort});
    const auth=createUserAuthentication({accountFile,initialLoginFile,username,usersFile:join(dirname(accountFile),'desktop-users.json'),browserOrigin});
    // Native access is the signed-in operating-system owner's Desktop, never a tenant runtime.
    const authentication={...auth,signupEnabled:false,
      signup:async()=>{throw Object.assign(Error('Desktop companion is owner-only'),{status:403});}};
    host=createHost({...adapter,authentication,port,bindAddress,webDirectory,uploadDirectory,
      resolveRuntime:async session=>{
        if(session?.user?.id!=='owner')throw Object.assign(Error('Desktop companion is owner-only'),{status:403});
        return {...adapter,uploadDirectory,transcribe};
      }});
    const listeningPort=await host.listen();
    return {host,reader,adapter,port:listeningPort,bindAddress,async close(){host.close();adapter.close();await reader.close();}};
  }catch(error){host?.close();adapter?.close();await reader.close();throw error;}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    const runtime=await startDesktopCompanion();
    process.stdout.write(`Codex Desktop companion ready on ${runtime.bindAddress}:${runtime.port}\n`);
    for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>void runtime.close());
    await runtime.reader.exited;
  }catch(error){process.stderr.write(error.message+'\n');process.exitCode=1;}
}
