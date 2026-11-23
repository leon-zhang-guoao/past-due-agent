import {existsSync,readdirSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
export function browserPath(){
  if(process.env.HYPERFRAMES_BROWSER_PATH)return process.env.HYPERFRAMES_BROWSER_PATH;
  const cache=join(homedir(),'Library/Caches/ms-playwright');
  if(existsSync(cache))for(const dir of readdirSync(cache).filter(d=>d.startsWith('chromium_headless_shell-')).sort().reverse()){
    for(const platform of ['chrome-headless-shell-mac-arm64','chrome-headless-shell-mac-x64']){
      const path=join(cache,dir,platform,'chrome-headless-shell');if(existsSync(path))return path;
    }
  }
  const chrome='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  if(existsSync(chrome))return chrome;
  throw new Error('Set HYPERFRAMES_BROWSER_PATH to a Chromium executable.');
}
