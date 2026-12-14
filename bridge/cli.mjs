#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Broker } from './broker.mjs';
import { createHost, pairingToken } from './host.mjs';
import { realtimeProviderArgs } from './provider-gateway.mjs';

const real = process.env.CODEX_REAL_CLI_PATH ?? '/usr/lib/chatgpt/resources/codex';
if (resolve(real) === fileURLToPath(import.meta.url)) throw Error('Real CLI cannot be the bridge wrapper');
const args = process.argv.slice(2);
const isServer = args.includes('app-server') && !args.some(a => ['generate-ts', 'generate-json-schema', 'daemon', 'proxy', 'help'].includes(a));
if (!isServer) {
  const child = spawn(real, args, { stdio: 'inherit' });
  child.on('error', () => { process.stderr.write('Cannot start the configured Codex executable\n'); process.exitCode = 1; });
  child.on('exit', (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0); });
} else {
  const voiceEnabled = process.env.CODEX_DESKTOP_VOICE === '1';
  const codexHome = process.env.CODEX_HOME ?? join(homedir(), '.codex');
  const child = spawn(real, voiceEnabled ? [...args, ...realtimeProviderArgs(codexHome)] : args,
    { stdio: ['pipe', 'pipe', 'inherit'] });
  let mode = 'unknown', host, liveProjects = [];
  const emitDesktop = message => process.stdout.write(`${JSON.stringify(message)}\n`);
  const voiceRequests = new Map();
  let voiceRequestId = 0;
  function writeVoiceRequest(message) {
    if (child.stdin.destroyed) return false;
    const frame = `${JSON.stringify(message)}\n`;
    if (child.stdin.writableLength + Buffer.byteLength(frame) > 8 * 1024 * 1024) return false;
    child.stdin.write(frame);
    return true;
  }
  function callVoice(method, params) {
    return new Promise((resolve, reject) => {
      const id = `desktop-voice:${++voiceRequestId}`;
      const timeout = setTimeout(() => {
        voiceRequests.delete(id);
        reject(Error('Codex voice request timed out.'));
      }, 30000);
      voiceRequests.set(id, { resolve, reject, timeout });
      if (!writeVoiceRequest({ id, method, params })) {
        clearTimeout(timeout);
        voiceRequests.delete(id);
        reject(Error('Codex voice is temporarily unavailable.'));
      }
    });
  }
  const broker = new Broker({ upstream: message => child.stdin.write(`${JSON.stringify(message)}\n`), desktop: emitDesktop,
    realtimeCall: voiceEnabled ? callVoice : null,
    onResult: (method, result) => { if (method === 'project/list') {
      const map = new Map(liveProjects.map(p => [p.id, p])); for (const p of result.data ?? []) map.set(p.id, p); liveProjects = [...map.values()];
    } }, onNotification: message => { if (message.method === 'project/changed') liveProjects = []; } });
  const input = createInterface({ input: process.stdin });
  input.on('line', line => {
    let message; try { message = JSON.parse(line); } catch { child.stdin.write(`${line}\n`); return; }
    if (mode === 'unknown' && message.method === 'initialize') {
      mode = message.params?.clientInfo?.title === 'Codex Desktop' || message.params?.clientInfo?.name === 'codex_desktop' ? 'desktop' : 'auxiliary';
      if (mode === 'desktop') {
        try {
          const tokenPath = process.env.CODEX_BRIDGE_TOKEN_FILE ?? join(homedir(), '.local/share/custom-codex/pairing-token');
          const token = pairingToken(tokenPath);
          const port = Number(process.env.CODEX_BRIDGE_PORT ?? 8787);
          if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('Invalid port');
          host = createHost({ broker, token, port, backendPid: child.pid, liveProjects: () => liveProjects });
          host.listen().catch(() => process.stderr.write('Remote bridge unavailable: check port availability; desktop remains usable\n'));
        } catch { process.stderr.write('Remote bridge unavailable: check token ownership, permissions and port; desktop remains usable\n'); }
      }
    }
    if (mode === 'desktop') {
      if (voiceEnabled && message.method === 'initialize') {
        const params = message.params ?? {};
        message = { ...message, params: { ...params,
          capabilities: { ...params.capabilities, experimentalApi: true } } };
      }
      broker.accept('desktop', message);
    }
    else child.stdin.write(`${line}\n`);
  });
  const output = createInterface({ input: child.stdout });
  output.on('line', line => {
    if (mode !== 'desktop') { process.stdout.write(`${line}\n`); return; }
    try {
      const message = JSON.parse(line);
      if (typeof message?.id === 'string' && message.id.startsWith('desktop-voice:') && !message.method) {
        const request = voiceRequests.get(message.id);
        if (!request) return;
        voiceRequests.delete(message.id);
        clearTimeout(request.timeout);
        if (message.error) request.reject(Error('The Codex runtime rejected the voice request.'));
        else request.resolve(message.result);
        return;
      }
      broker.receive(message);
    } catch { process.stderr.write('Codex emitted an invalid protocol frame\n'); }
  });
  input.on('close', () => child.stdin.end());
  child.stdin.on('error', () => {});
  child.on('error', () => { process.stderr.write('Cannot start the configured Codex executable\n'); input.close(); host?.close(); process.exitCode = 1; });
  child.on('close', code => {
    for (const request of voiceRequests.values()) {
      clearTimeout(request.timeout);
      request.reject(Error('Codex app-server stopped.'));
    }
    voiceRequests.clear();
    input.close(); host?.close(); process.exitCode = code ?? 1;
  });
}
