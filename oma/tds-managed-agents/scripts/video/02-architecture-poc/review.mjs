import puppeteer from 'puppeteer-core';
import {mkdir,writeFile,readFile} from 'node:fs/promises';
import {browserPath} from './browser.mjs';
const output=new URL('./output/',import.meta.url);
await mkdir(new URL('./output/keyframes/',import.meta.url),{recursive:true});
const browser=await puppeteer.launch({executablePath:browserPath(),headless:true,args:['--disable-background-timer-throttling','--disable-renderer-backgrounding'],defaultViewport:{width:1920,height:1080,deviceScaleFactor:1}});
try{
const page=await browser.newPage();const runtimeErrors=[];
page.on('pageerror',e=>runtimeErrors.push(e.message));
page.on('requestfailed',r=>runtimeErrors.push(r.url()+': '+r.failure()?.errorText));
await page.goto('http://127.0.0.1:3042/index.html',{waitUntil:'networkidle0'});
await page.waitForFunction(()=>window.OMA?.duration===45);
const samples=Array.from({length:91},(_,i)=>Math.min(i*.5,44.983333));
for(const t of [3.15,3.8,4.4,9.85,10.4,15.85,16.4,22.85,23.4,27.35,27.9].map(t=>t*1.5))samples.push(t);
const findings=[];
for(const t of samples){
await page.evaluate(t=>window.OMA.seek(t),t);
await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
const issues=await page.evaluate(t=>{
const issues=[];const box=el=>{const b=el.getBoundingClientRect();return {x:b.x,y:b.y,right:b.right,bottom:b.bottom,w:b.width,h:b.height}};
const shot=window.OMA.storyboard.find(s=>t>=s.start&&t<s.end)||window.OMA.storyboard.at(-1);
for(const n of window.OMA.architecture.nodes){
const node=document.getElementById('node-'+n.id);const card=box(node.querySelector('rect'));
for(const el of node.querySelectorAll('text')){const b=box(el);if(b.x<card.x+6||b.right>card.right-6||b.y<card.y+6||b.bottom>card.bottom-6)issues.push({type:'node-text-overflow',node:n.id,text:el.textContent,b,card});}
if(t>7.425&&t>shot.start+1.44&&(!shot.focus.length||shot.focus.includes(n.id))){if(card.x<20||card.right>1900||card.y<205||card.bottom>920)issues.push({type:'focused-node-cropped',node:n.id,card,shot:shot.id});}
}
const labels=[...document.querySelectorAll('.node text')].filter(el=>+getComputedStyle(el.closest('.node')).opacity>.3);
for(let a=0;a<labels.length;a++)for(let b=a+1;b<labels.length;b++){
const x=box(labels[a]),y=box(labels[b]);
if(Math.min(x.right,y.right)-Math.max(x.x,y.x)>2&&Math.min(x.bottom,y.bottom)-Math.max(x.y,y.y)>2)issues.push({type:'node-label-overlap',labels:[labels[a].textContent,labels[b].textContent]});
}
// SVG-only anchors are a documented blind spot in HyperFrames' HTML connector audit.
// Verify the declared source/target and actual path endpoints directly in SVG coordinates.
for(const edge of window.OMA.architecture.edges){
const path=document.getElementById('flow-'+edge.id),length=path.getTotalLength();
for(const [nodeId,point] of [[edge.from,path.getPointAtLength(0)],[edge.to,path.getPointAtLength(length)]]){
const n=window.OMA.architecture.nodes.find(n=>n.id===nodeId);
if(point.x<n.x-2||point.x>n.x+n.w+2||point.y<n.y-2||point.y>n.y+n.h+2)issues.push({type:'connector-endpoint-mismatch',edge:edge.id,node:nodeId});
}
}
const active=[...document.querySelectorAll('.shot-heading')].filter(el=>+getComputedStyle(el).opacity>.8);
for(const el of active)for(const text of el.querySelectorAll('p')){const b=box(text);if(text.scrollWidth>text.clientWidth+2||b.right>1842)issues.push({type:'heading-overflow',text:text.textContent});}
const legend=box(document.getElementById('legend')),note=box(document.getElementById('footnote'));
if(legend.right>note.x-18)issues.push({type:'legend-footnote-overlap',legend,note});
return issues;
},t);findings.push(...issues.map(i=>({...i,time:t})));
}
const proofTimes=[1.8,4.95,7.8,11.9,14.1,18.6,21.15,24.8,26.2,29.5].map(t=>Number((t*1.5).toFixed(3)));
for(const t of proofTimes){await page.evaluate(t=>window.OMA.seek(t),t);await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));await page.screenshot({path:new URL(`./output/keyframes/frame-${String(t).replace('.','-')}.png`,import.meta.url).pathname});}
// Random seek order must match a fresh direct seek pixel for pixel.
await page.evaluate(()=>window.OMA.seek(27.9));const first=await page.screenshot();
for(const t of [44.25,2.7,35.1,11.7,27.9])await page.evaluate(t=>window.OMA.seek(t),t);
const repeated=await page.screenshot();const deterministic=first.equals(repeated);
if(!deterministic)findings.push({type:'seek-order-pixel-mismatch'});
const graph=JSON.parse(await readFile(new URL('./architecture.json',import.meta.url)));
const ids=new Set(graph.nodes.map(n=>n.id));const semantic=[];
for(const edge of graph.edges){if(!ids.has(edge.from)||!ids.has(edge.to)||!edge.evidence)semantic.push(edge.id);}
const report={sampleCount:samples.length,keyframes:proofTimes,runtimeErrors,findings,semanticUnresolved:semantic,seekOrderDeterministic:deterministic,scope:graph.scope};
await writeFile(new URL('review.json',output),JSON.stringify(report,null,2));
console.log(JSON.stringify({samples:samples.length,keyframes:proofTimes.length,runtimeErrors:runtimeErrors.length,findings:findings.length,deterministic},null,2));
if(findings.length||runtimeErrors.length||semantic.length)process.exitCode=1;
}finally{await browser.close();}
