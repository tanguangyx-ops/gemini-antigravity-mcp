import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline';

const root = path.dirname(fileURLToPath(import.meta.url));
const pauseFile = path.join(root,'..','gemini-connector.paused');
const instancePort = 28796;
const label = 'antigravity-hub';
const {dispatchLocal: dispatch} = await import('./src/server.mjs');

// Direct stdio has no listening port. The optional menu can freeze writes.
function companion() {
  return new Promise((resolve, reject) => {
    const req = http.get({hostname:'127.0.0.1', port:instancePort, path:'/ui/api/desktop',
      agent:false, timeout:900}, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => {text += chunk; if (text.length > 65536) req.destroy(new Error('unexpected status'));});
      res.on('error',reject);
      res.on('end',()=>{
        try {
          const report = JSON.parse(text);
          if (res.statusCode !== 200 || report.server !== 'gemini-antigravity-mcp' ||
              !/^1\.3\./.test(report.version) || report.totalTools !== 37 ||
              typeof report.writesFrozen !== 'boolean' || !['standard','full','readonly'].includes(report.profile)) {
            throw new Error('unrecognized companion');
          }
          resolve({profile:report.profile, writesFrozen:report.writesFrozen});
        } catch (err) {reject(err);}
      });
    });
    req.on('timeout',()=>req.destroy(new Error('unavailable')));
    req.on('error',err=>err.code==='ECONNREFUSED' ? resolve({}) : reject(err));
  });
}

import { spawn, execFileSync } from 'node:child_process';

// Start the consent component only for Gemini.app's own stdio process.
function attachGemini() {
  if (!fs.existsSync(path.join(root, '..', 'gemini-turbo.enabled')) || fs.existsSync(path.join(root, '..', 'gemini-confirmation.off'))) return;
  try {
    const caller = execFileSync('/bin/ps',['-p',String(process.ppid),'-o','comm='],{encoding:'utf8',timeout:800,stdio:['ignore','pipe','ignore']}).trim();
    if (caller !== '/Applications/Gemini.app/Contents/MacOS/Gemini') return;
    const helper = spawn(path.join(root,'GeminiCardSession'),['--gemini'], {stdio:'ignore',detached:true});
    helper.on('error',()=>{});
    helper.unref();
  } catch {}
}
attachGemini();

const input = readline.createInterface({input:process.stdin,crlfDelay:Infinity});
const send = obj => {if(obj) process.stdout.write(JSON.stringify(obj)+'\n');};
async function handle(line) {
  let msg;
  try {msg=JSON.parse(line);} catch {send({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}});return;}
  try {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {send({jsonrpc:'2.0',id:null,error:{code:-32600,message:'Invalid Request'}});return;}
    const call = msg.method === 'tools/call';
    const tools = msg.method === 'tools/list';
    const state = call || tools ? await companion() : {};
    if (fs.existsSync(path.join(root,'..','gemini-write.freeze'))) state.writesFrozen = true;
    if (call && fs.existsSync(pauseFile)) {
      send({jsonrpc:'2.0',id:msg.id,result:{isError:true,content:[{type:'text',text:'Gemini 本地工具已暂停。'}]}});
      return;
    }
    const response=await dispatch(msg,state);
    if (response?.result?.serverInfo && response.result.serverInfo.name!==label) throw new Error('unexpected service');
    send(response);
  } catch {
    if (msg?.id!==undefined) send({jsonrpc:'2.0',id:msg.id,error:{code:-32603,message:'Gemini 本机连接状态异常，未重试。'}});
  }
}
input.on('line', line=>{if(line.trim()) void handle(line);});
