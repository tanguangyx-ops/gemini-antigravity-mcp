import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const folder = path.dirname(fileURLToPath(import.meta.url));
const tools = JSON.parse(fs.readFileSync(path.join(folder,'tools.json'),'utf8'));
const prefix = 'gemini-stdio-v130/';
const files = {'agy-bridge.sh':path.join(folder,'../gemini-launch.sh')};
files[prefix+'start.mjs'] = path.join(folder,'start.mjs');
const source = path.join(folder,'../../src');
for (const file of fs.readdirSync(source).sort()) {
  if(file.endsWith('.mjs')) files[prefix+'src/'+file] = path.join(source,file);
}
const rows = Object.entries(files).map(([name,file]) => JSON.stringify(name)+':'+JSON.stringify(createHash('sha256').update(fs.readFileSync(file)).digest('hex')));
console.log('enum Fingerprint {\n static let tools: Set<String> = ' + JSON.stringify(tools) +
  '\n static let files: [String:String] = [' + rows.join(',\n') + ']\n}');
