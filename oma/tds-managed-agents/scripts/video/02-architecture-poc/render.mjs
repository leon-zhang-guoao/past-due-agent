import {spawn} from 'node:child_process';
import {mkdir} from 'node:fs/promises';
import ffmpeg from 'ffmpeg-static';
import ffprobe from '@ffprobe-installer/ffprobe';
import {browserPath} from './browser.mjs';
await mkdir(new URL('./output/',import.meta.url),{recursive:true});
const args=['node_modules/hyperframes/dist/cli.js','render','--fps','60','--quality','delivery','--workers','2','--output','output/oma-architecture-45s-1080p60.mp4'];
const child=spawn(process.execPath,args,{cwd:new URL('./',import.meta.url),stdio:'inherit',env:{...process.env,HYPERFRAMES_NO_TELEMETRY:'1',HYPERFRAMES_BROWSER_PATH:browserPath(),HYPERFRAMES_FFMPEG_PATH:ffmpeg,HYPERFRAMES_FFPROBE_PATH:ffprobe.path}});
child.on('exit',code=>process.exitCode=code??1);
