import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import ffmpeg from 'ffmpeg-static';

const config = JSON.parse(await readFile(new URL('./narration.json', import.meta.url)));
const input = 'output/oma-architecture-45s-1080p60.mp4';
const output = 'output/oma-architecture-45s-1080p60-english-narration.mp4';
const duration = 45;
const filters = config.cues.map((cue, index) => {
  const delayMs = Math.round(cue.timelineStart * 1000);
  return `[1:a]atrim=start=${cue.sourceStart}:end=${cue.sourceEnd},asetpts=PTS-STARTPTS,adelay=${delayMs}:all=1[a${index}]`;
});
filters.push(
  `${config.cues.map((_, index) => `[a${index}]`).join('')}amix=inputs=${config.cues.length}:duration=longest:normalize=0,apad=whole_dur=${duration},atrim=0:${duration},loudnorm=I=-16:TP=-1.5:LRA=11,afade=t=in:st=0:d=0.12,afade=t=out:st=44.75:d=0.25[aout]`,
);
const args = [
  '-hide_banner', '-y', '-i', input, '-i', config.source,
  '-filter_complex', filters.join(';'),
  '-map', '0:v:0', '-map', '[aout]',
  '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000',
  '-t', String(duration), '-movflags', '+faststart', output,
];
const child = spawn(ffmpeg, args, { cwd: new URL('./', import.meta.url), stdio: 'inherit' });
child.on('exit', code => { process.exitCode = code ?? 1; });
