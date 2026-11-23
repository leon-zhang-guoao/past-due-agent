import {spawn} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import {browserPath} from './browser.mjs';
await mkdir(new URL('./output/',import.meta.url),{recursive:true});
const child=spawn(process.execPath,['node_modules/hyperframes/dist/cli.js','check','--at','2.7,7.425,11.7,17.85,21.15,27.9,31.725,37.2,39.3,44.25','--json'],{cwd:new URL('./',import.meta.url),env:{...process.env,HYPERFRAMES_NO_TELEMETRY:'1',HYPERFRAMES_BROWSER_PATH:browserPath()}});
let output='';child.stdout.on('data',data=>output+=data);child.stderr.pipe(process.stderr);
child.on('close',async code=>{await writeFile(new URL('./output/hyperframes-check.json',import.meta.url),output);process.stdout.write(output);process.exitCode=code??1;});
