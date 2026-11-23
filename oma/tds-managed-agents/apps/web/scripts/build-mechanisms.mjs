import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const HERE = join(SCRIPT_DIR, '..', 'public', 'mechanisms');
const GALLERY_CONTEXT = 'website';
const SKILL_DIR = process.env.ANATOMY_SKILL_DIR || join(homedir(), '.codex', 'skills', 'anatomy');
const k = await import(join(SKILL_DIR, 'kit', 'iso-kit.mjs'));
const { kitScript } = await import(join(SKILL_DIR, 'scripts', 'inline-kit.mjs'));
const W = 760, H = 500;
const PLATE = { x: -166, y: -95, w: 332, d: 190, r: 9 };
const P = k.fitProjection(
  [...k.boxCorners(PLATE, -20, 0), [-160, -85, 104], [155, 82, 104]],
  W, H, { pad: 33, azimuth: 43, elevation: 34 },
);
const at = p => k.iso(p, P);
const S = (paths, tone = 'mid', opts = {}) => k.solidSvg(paths, { tone, ...opts });
const B = (x, y, w, d, z, h, tone = 'mid', r = 2, bevel = .5) => S(k.slabOf({ x, y, w, d, r }, z, h, P, 5, bevel), tone);
const C = (x, y, r, z, h, tone = 'mid', opts = {}) => S(k.cylinder(x, y, r, z, h, P, 40, .4), tone, opts);
const L = (a, b, tone = 'lo', free) => k.lineSvg(k.lineOnTop(a, b, a[2], P), { tone, free });
const ring = (x, y, r, z, tone = 'lo') => k.lineSvg(k.ring(x, y, r, z, P, 36), { tone });
const dots = (points, size = .52, tone = 'mid') => k.dotsSvg(points.map(at), { size, tone });
const wrap = (part, body) => `<g data-part="${part}">${body}</g>`;
const show = (part, body) => `<g data-part="${part}" opacity="0">${body}</g>`;
const bolt = (x, y, z = 0) => ring(x, y, 1.9, z) + dots([[x, y, z]], .36);

function base() {
  const b = [];
  b.push(`<path class="iso-halo" d="${k.haloOf(PLATE, -20, 13, P)}"/>`);
  for (const [x, y] of k.corners(PLATE, 23)) {
    b.push(C(x, y, 7, -20, 2, 'lo'));
    b.push(C(x, y, 5.7, -18, 5, 'mid'));
  }
  b.push(S(k.slabOf(PLATE, -13, 13, P, 8, 1.3), 'mid'));
  b.push(k.lineSvg(k.planOutline(k.insetPlan(PLATE, 5), 0, P), { tone: 'lo' }));
  for (const [x, y] of k.corners(PLATE, 12)) b.push(bolt(x, y));
  for (const y of [-58, 41]) {
    b.push(B(-139, y, 278, 5, 0, 3, 'lo', 1));
    for (const x of [-132, -66, 0, 66, 132]) b.push(bolt(x, y + 2, 3));
  }
  for (const x of [-145, 139]) b.push(B(x, -62, 6, 115, 0, 5, 'mid', 1));
  b.push(B(-139, 70, 100, 11, 0, .7, 'lo', 1));
  const ticks = k.topTicks(-134, -45, 5, 2, 71, .7, [2, 4], P);
  b.push(k.lineSvg(ticks.minor, { tone: 'lo' }));
  b.push(k.lineSvg(ticks.major, { tone: 'mid' }));
  b.push(B(53, 67, 82, 16, 0, 1, 'lo', 1));
  b.push(k.lineSvg(k.planOutline({ x: 56, y: 70, w: 76, d: 10, r: .6 }, 1, P), { tone: 'faint' }));
  b.push(dots([[59, 72, 1], [129, 72, 1]], .43));
  for (let i = 0; i < 5; i++) b.push(B(-152 + i * 6, -91, 2, 10, 0, .6, 'lo', .3));
  return b.join('');
}

function spool(x, y, z = 20, r = 20, side = 'left') {
  const out = [C(x, y, r + 2, z, 2, 'lo'), C(x, y, r, z + 2, 5, 'mid')];
  out.push(`<g class="iso-dots" data-tone="lo">${[0, 1, 2, 3].map(i => {
    const a = i * Math.PI / 2;
    const q = at([x + Math.cos(a) * r * .53, y + Math.sin(a) * r * .53, z + 7.2]);
    return `<circle data-spool-dot="${side}" data-dot-index="${i}" cx="${q[0]}" cy="${q[1]}" r="1.2"/>`;
  }).join('')}</g>`);
  out.push(C(x, y, 5.3, z + 7, 2.2, 'hi'));
  out.push(ring(x, y, 2.4, z + 9.2, 'lo'));
  return out.join('');
}

function lamp(x, y, z = 0) {
  return C(x, y, 6.7, z, 2.2, 'lo') + C(x, y, 4.4, z + 2.2, 5, 'hi') + ring(x, y, 3.1, z + 7.2);
}

function recorder() {
  const b = [wrap('chassis',base())];
  // The two spools, paper transport, print head, viewing window and fault lever
  // make the event log recognizable as a real tape recording mechanism.
  b.push(wrap('event-tape',B(-135, -43, 260, 52, 0, 7, 'lo', 4)+B(-86, -27, 162, 23, 7, 2, 'hi', 1)+B(-83, -24, 156, 17, 9, .5, 'hi', 1)));
  b.push(wrap('left-spool',C(-111, -15, 25, 7, 10, 'mid')+spool(-111, -15, 17, 22, 'left')));
  b.push(wrap('right-spool',C(102, -15, 25, 7, 10, 'mid')+spool(102, -15, 17, 22, 'right')));
  b.push(B(-139, -29, 25, 27, 7, 10, 'mid', 2));
  b.push(B(-136, -25, 18, 19, 17, .7, 'lo', 1));
  const cells = [0, 1, 2, 3].map(i => show(`event-${i + 1}`,
    B(-126, -24, 25, 18, 9.6, 1.6, 'hi', 1) +
    B(-122, -20, 17, 10, 11.2, .5, 'lo', .7) +
    dots([[-119, -17, 11.7], [-113, -17, 11.7], [-107, -17, 11.7], [-116, -12, 11.7]], .72, 'hi')));
  b.push(...cells);
  for (const x of [-73, -50, -27, -4, 19, 42, 65]) {
    b.push(B(x, -29, 2.2, 3.5, 9, .5, 'lo', .4));
    b.push(B(x, -7, 2.2, 3.5, 9, .5, 'lo', .4));
  }
  for (const x of [-84, 75]) b.push(C(x, -15, 7, 7, 7, 'mid'));
  b.push(B(-5, -39, 28, 40, 9, 9, 'mid', 2));
  b.push(B(-1, -36, 20, 34, 18, 5, 'hi', 1));
  b.push(wrap('write-head', C(9, -19, 5, 23, 16, 'hi', { lit: true }) + C(9, -19, 7, 39, 3, 'mid')));
  b.push(show('read-head', C(50, -19, 5, 23, 16, 'hi', { lit: true }) + C(50, -19, 7, 39, 3, 'mid')));
  b.push(B(-133, 34, 88, 25, 0, 13, 'mid', 2));
  b.push(B(-129, 38, 79, 16, 13, 1, 'lo', 1));
  for (let i = 0; i < 6; i++) b.push(B(-124 + i * 11, 39, 6, 12, 14, 1, 'hi', .6));
  const display=[B(46, 34, 89, 25, 0, 19, 'mid', 3),B(51, 39, 79, 15, 19, 1, 'lo', 1)];
  for (let i = 0; i < 5; i++) display.push(B(55 + i * 14, 43, 8, 7, 20, .8, 'hi', .7));
  display.push(show('display-user', B(55, 43, 8, 7, 20.8, 1, 'hi', .7)));
  display.push(show('display-tool', B(69, 43, 8, 7, 20.8, 1, 'hi', .7)));
  display.push(show('display-recovery', B(111, 43, 8, 7, 20.8, 1, 'hi', .7)));
  b.push(wrap('event-display',display.join('')));
  b.push(B(130, 42, 10, 12, 0, 8, 'mid', 1));
  b.push(lamp(116, 47, 20));
  for (const x of [-28, -3, 22]) b.push(lamp(x, 51, 0));
  b.push(B(-39, 41, 72, 22, 0, 2, 'lo', 2));
  b.push(C(-3, 52, 11, 2, 5, 'mid'));
  b.push(ring(-3, 52, 7, 7));
  b.push(B(11, 51, 18, 3.3, 2, 5, 'mid', .8));
  b.push(wrap('fault-plunger', C(-3, 52, 5, 7, 29, 'mid') + C(-3, 52, 9, 36, 5, 'hi', { lit: true }) + ring(-3, 52, 6, 41, 'lo')));
  b.push(show('fault', B(74, 43, 48, 11, 20.7, .6, 'lo', .7) + dots([[79, 48, 21.3], [91, 48, 21.3], [103, 48, 21.3]], .7, 'hi')));
  b.push(show('recovered', C(116, 47, 4.6, 27.2, 1, 'hi', { lit: true })));
  return k.figureSvg({ width: W, height: H, label: '精密事件记录机。纸带、卷盘、刻录头、状态灯展示 OMA 会话事件的持久化与恢复。', body: b });
}

function vault() {
  const b = [wrap('chassis',base())];
  // Sandbox cage at left, sealed safe at rear, proxy press at the centre,
  // service port at right. The credential stays enclosed throughout.
  const cage=[B(-138, -43, 94, 75, 0, 5, 'lo', 3)];
  for (const [x, y] of [[-133, -38], [-51, -38], [-133, 24], [-51, 24]]) cage.push(C(x, y, 3.7, 5, 46, 'mid'));
  cage.push(B(-133, -38, 82, 5, 51, 4, 'mid', 1),B(-133, 20, 82, 5, 51, 4, 'mid', 1),B(-133, -38, 5, 63, 51, 4, 'mid', 1),B(-56, -38, 5, 63, 51, 4, 'mid', 1));
  b.push(wrap('sandbox-cage',cage.join('')));
  const terminal=[B(-121, -26, 58, 43, 5, 6, 'hi', 2),B(-110, -12, 37, 16, 11, 3, 'mid', 1)];
  for (const x of [-104, -91, -78]) terminal.push(B(x, -9, 8, 5, 14, .6, 'lo', .5));
  terminal.push(C(-65, -4, 5, 11, 8, 'hi'));
  b.push(wrap('request-terminal',terminal.join('')));
  const safe=[B(-36, -88, 72, 77, 0, 56, 'mid', 4),B(-31, -83, 62, 68, 56, 5, 'hi', 3),B(-30, -84, 60, 4, 14, 35, 'lo', 1),B(-30, -19, 60, 4, 14, 35, 'lo', 1)];
  for (const x of [-23, 23]) for (const z of [15, 48]) safe.push(C(x, -12, 3.2, z, 2, 'hi'));
  safe.push(C(-15, -45, 18, 61, 5, 'hi'));
  for (const r of [5, 12, 16]) safe.push(ring(-15, -45, r, 66));
  for (const angle of [0, 90, 180, 270]) {
    const a = angle * Math.PI / 180;
    safe.push(C(-15 + Math.cos(a) * 11, -45 + Math.sin(a) * 11, 2.6, 66, 2, 'lo'));
  }
  safe.push(C(22, -45, 10.5, 61, 2, 'mid'),C(22, -45, 8, 63, 1, 'lo'));
  safe.push(wrap('secret', C(22, -45, 5.5, 64, .4, 'hi', { lit: true })));
  safe.push(ring(22, -45, 7.5, 64, 'hi'));
  b.push(wrap('vault-safe',safe.join('')));
  const proxy=[B(47, -28, 71, 50, 0, 13, 'lo', 3),B(52, -23, 61, 40, 13, 5, 'mid', 2),C(81, -3, 20, 18, 4, 'hi'),C(81, -3, 12, 22, 2, 'mid'),ring(81, -3, 9, 24)];
  for (const a of [0, 60, 120, 180, 240, 300]) {
    const rad = a * Math.PI / 180;
    proxy.push(C(81 + 15 * Math.cos(rad), -3 + 15 * Math.sin(rad), 2, 22, 2, 'lo'));
  }
  b.push(wrap('proxy-turntable',proxy.join('')));
  b.push(B(-50, -10, 29, 13, 0, 3, 'mid', 1));
  b.push(B(25, -10, 32, 13, 0, 3, 'mid', 1));
  b.push(B(111, -10, 35, 13, 0, 3, 'mid', 1));
  b.push(B(-130, 32, 274, 5, 0, 3, 'lo', 1));
  for (const x of [-120, -48, 24, 96, 137]) b.push(B(x, 28, 4, 15, 3, 4, 'mid', 1));
  b.push(wrap('request', B(-79, -10, 18, 14, 13, 8, 'hi', 2) + C(-70, -3, 5, 21, 2.2, 'hi', { lit: true })));
  b.push(wrap('proxy-gate', B(42, -17, 9, 27, 3, 27, 'hi', 1) + B(40, -18, 13, 29, 30, 3, 'mid', 1)));
  b.push(wrap('service-port',B(128, -18, 18, 28, 3, 15, 'mid', 2)+B(132, -13, 10, 18, 18, 3, 'hi', 1)+C(137, -4, 4.5, 21, 5, 'hi')));
  b.push(show('stamp', C(81, -3, 11, 24, 9, 'hi', { lit: true }) + C(81, -3, 5, 33, 3, 'mid')));
  b.push(show('response', B(122, 28, 20, 15, 7, 8, 'hi', 2) + C(132, 35, 5, 15, 2, 'hi', { lit: true })));
  for (const x of [-113, -100, -87, 57, 70, 83]) b.push(B(x, 44, 7, 18, 0, 1, 'lo', .5));
  b.push(B(-118, 41, 40, 24, 0, 3, 'mid', 2));
  b.push(B(51, 41, 44, 24, 0, 3, 'mid', 2));
  return k.figureSvg({ width: W, height: H, label: '隔离沙箱、密封保险柜和出站转接台。请求经过代理，凭据留在沙箱外。', body: b });
}

function harness() {
  const b = [wrap('chassis',base())];
  // Shared bench, event reel, sandbox and tool rack surround one socket.
  // The two strategy cassettes are selected before a new session starts.
  const recorderDeck=[B(-137, -34, 79, 65, 0, 10, 'mid', 3),B(-132, -29, 69, 55, 10, 2, 'lo', 2),C(-97, -1, 24, 12, 4, 'hi')];
  for (const r of [18, 12]) recorderDeck.push(ring(-97, -1, r, 16));
  for (const x of [-123, -111, -99, -87, -75]) recorderDeck.push(B(x, 22, 4, 8, 12, .7, 'lo', .5));
  b.push(wrap('shared-recorder',recorderDeck.join('')));
  const socket=[B(-46, -39, 91, 75, 0, 12, 'mid', 4),B(-41, -34, 81, 65, 12, 3, 'lo', 3),B(-22, -13, 43, 36, 15, 10, 'hi', 2),B(-18, -9, 35, 28, 25, 2, 'lo', 1)];
  for (const x of [-34, 34]) for (const y of [-26, 27]) socket.push(C(x, y, 4.3, 15, 5, 'mid'));
  for (const x of [-7, 7]) socket.push(B(x - 2, 13, 4, 5, 27, 4, 'hi', .5));
  b.push(wrap('harness-socket',socket.join('')));
  const rack=[B(55, -38, 74, 64, 0, 6, 'lo', 3)];
  for (const x of [61, 79, 97, 115]) {
    rack.push(B(x, -30, 12, 51, 6, 19, 'mid', 1));
    rack.push(B(x + 2, -27, 8, 20, 25, 1, 'hi', .5));
    rack.push(C(x + 6, 15, 3, 25, 3, 'hi'));
  }
  rack.push(B(66, 39, 65, 26, 0, 3, 'mid', 2));
  for (const x of [71, 86, 101, 116]) rack.push(C(x, 52, 4.8, 3, 5, 'lo'));
  b.push(wrap('shared-tool-rack',rack.join('')));
  b.push(B(-35, 46, 80, 16, 0, 3, 'mid', 1));
  for (const x of [-28, -16, -4, 8, 20, 32]) b.push(B(x, 49, 5, 10, 3, .7, 'lo', .5));
  b.push(B(-36, -60, 36, 19, 0, 7, 'lo', 2));
  b.push(B(5, -60, 36, 19, 0, 7, 'lo', 2));
  for (const x of [-30, -21, -12, 11, 20, 29]) b.push(B(x, -56, 4, 11, 7, 1, 'hi', .5));
  const cassette = (x, y, kind) => B(x, y, 36, 19, 8, 10, 'hi', 2) +
    B(x + 3, y + 3, 30, 13, 18, 1.3, 'lo', 1) +
    (kind === 'research'
      ? C(x + 18, y + 9.5, 6.2, 19.3, 3, 'hi', { lit: true }) + ring(x + 18, y + 9.5, 4.5, 22.3)
      : [3, 11, 19].map(dx => B(x + dx, y + 5, 6, 9, 19.3, 2.4, 'hi', .7)).join('')) +
    dots([[x + 4, y + 3, 19.3], [x + 32, y + 3, 19.3], [x + 4, y + 16, 19.3], [x + 32, y + 16, 19.3]], .5);
  b.push(wrap('research-cassette', cassette(-36, -60, 'research')));
  b.push(wrap('coding-cassette', cassette(5, -60, 'coding')));
  b.push(show('session', B(-122, -10, 44, 18, 16, 1.4, 'hi', 1) + B(-117, -6, 34, 10, 17.4, .6, 'lo', .7) + dots([[-111, -2, 18], [-102, -2, 18], [-93, -2, 18]], .7)));
  b.push(B(59, -37, 68, 4, 26, 3, 'mid', 1));
  b.push(wrap('tool-carriage', B(83, -36, 18, 24, 29, 8, 'hi', 2) + C(92, -24, 5, 37, 4, 'hi', { lit: true })));
  b.push(show('result-card', B(91, 41, 38, 18, 8, 1.2, 'hi', 1) + dots([[98, 47, 9.2], [108, 47, 9.2], [118, 47, 9.2]], .65)));
  b.push(show('research-tool', C(85, 15, 4.1, 28, 1.5, 'hi', { lit: true })));
  b.push(show('coding-tool', C(121, 15, 4.1, 28, 1.5, 'hi', { lit: true })));
  return k.figureSvg({ width: W, height: H, label: '可插拔控制机芯装入共用工作台。事件记录器、工具架和沙箱固定；新会话使用所选策略。', body: b });
}

// Figure 04 is an open factory press, not another instrument on a common plate.
// Two independent roller lanes make the old and new Session populations visible
// at once. A one-notch ticket is v1; the two-notch ticket is v2.
const P_PRESS = k.fitProjection(
  [...k.boxCorners({ x: -166, y: -96, w: 332, d: 190, r: 4 }, -18, 0), [-154, -88, 118], [153, 85, 118]],
  W, H, { pad: 27, azimuth: 39, elevation: 34 },
);
function versionPress() {
  const Bp=(x,y,w,d,z,h,t='mid',r=2)=>S(k.slabOf({x,y,w,d,r},z,h,P_PRESS,5,.6),t);
  const Cp=(x,y,r,z,h,t='mid',lit=false)=>S(k.cylinder(x,y,r,z,h,P_PRESS,36,.4),t,{lit});
  const Rp=(x,y,r,z,t='lo')=>k.lineSvg(k.ring(x,y,r,z,P_PRESS,36),{tone:t});
  const Dp=(pts,size=.5)=>k.dotsSvg(pts.map(p=>k.iso(p,P_PRESS)),{size,tone:'mid'});
  const b=[];
  // Exposed steel roller beds, driven shafts, bearing blocks and feet.
  for(const [lane,y] of [['old',-55],['new',27]]){
    const rail=[];
    for(const x of [-150,-103,-56,-9,38,85,132]){
      rail.push(Bp(x,y,7,47,-15,17,'lo',2));
      rail.push(Bp(x+1,y+4,5,7,2,4,'mid',1));
      rail.push(Bp(x+1,y+36,5,7,2,4,'mid',1));
    }
    rail.push(Bp(-155,y,304,47,0,6,'mid',4));
    rail.push(Bp(-151,y+5,296,37,6,2,'lo',3));
    for(let i=0;i<12;i++){
      const x=-145+i*25;
      rail.push(Cp(x,y+23,7,8,2,'hi'));
      rail.push(Rp(x,y+23,5,10));
    }
    rail.push(Bp(-156,y-3,306,4,9,6,'hi',1));
    rail.push(Bp(-156,y+46,306,4,9,6,'hi',1));
    for(const x of [-145,-68,9,86,139])rail.push(Dp([[x,y-1,15],[x,y+49,15]],.68));
    b.push(wrap(lane+'-lane',rail.join('')));
  }
  // Rear blueprint roller and the rack that holds the next die.
  const blueprint=[Bp(-126,-91,92,27,0,10,'lo',3)];
  for(const x of [-116,-47])blueprint.push(Bp(x,-88,7,21,10,23,'mid',2));
  blueprint.push(Cp(-81,-77,17,30,5,'hi'),Rp(-81,-77,12,35),Bp(-111,-78,63,22,11,1.2,'hi',1));
  for(const y of [-74,-66])blueprint.push(Bp(-103,y,46,1.2,12.2,.5,'lo',.3));
  b.push(wrap('blueprint-roll',blueprint.join('')));
  const rack=[Bp(86,-42,66,39,0,16,'lo',3),Bp(92,-36,54,28,16,4,'mid',2)];
  for(const x of [98,111,124,137])rack.push(Bp(x,-34,4,24,20,2,'hi',.5));
  b.push(wrap('die-rack',rack.join('')));
  // A finished v1 ticket remains on its own line when the new die is published.
  b.push(wrap('old-ticket', Bp(-130,-47,33,29,11,2.5,'hi',2)+Bp(-124,-42,23,18,13.5,.7,'lo',1)+Cp(-116,-33,2.6,14.2,1,'hi',true)));
  b.push(show('new-ticket', Bp(-130,35,33,29,11,2.5,'hi',2)+Bp(-124,40,23,18,13.5,.7,'lo',1)+show('new-stamp',Cp(-118,48,2.6,14.2,1,'hi',true)+Cp(-109,48,2.6,14.2,1,'hi',true))));
  // Four cast pillars carry the crossbeam; the hydraulic head is a real press.
  const frame=[];
  for(const [x,y] of [[-16,11],[51,11],[-16,78],[51,78]]){
    frame.push(Cp(x,y,8,0,5,'lo'));
    frame.push(Cp(x,y,5.5,5,64,'mid'));
    frame.push(Rp(x,y,6.5,69));
  }
  frame.push(Bp(-22,6,82,79,68,11,'mid',5),Bp(-16,12,70,67,79,3,'hi',3),Cp(20,44,19,82,16,'mid'),Rp(20,44,14,98));
  for(const a of [0,90,180,270]){
    const r=a*Math.PI/180;frame.push(Cp(20+13*Math.cos(r),44+13*Math.sin(r),2.5,98,2,'hi'));
  }
  b.push(wrap('press-frame',frame.join('')));
  b.push(wrap('press-head', Cp(20,44,10,52,29,'hi')+Bp(2,26,36,36,43,10,'mid',3)+Bp(6,30,28,28,39,4,'hi',2)));
  // The replacement die travels from the tool rack into the press head.
  b.push(wrap('die-v2', Bp(102,-24,34,27,29,10,'hi',2)+Bp(106,-20,26,19,39,2,'mid',1)+Cp(112,-11,2.7,41,1,'hi',true)+Cp(125,-11,2.7,41,1,'hi',true)));
  for(const x of [-7,47])b.push(Bp(x,86,12,6,0,18,'mid',1));
  b.push(Bp(-8,86,66,8,18,2,'hi',1));
  for(const x of [1,14,27,40,53])b.push(Cp(x,90,3.5,20,3,'lo'));
  b.push(show('publish-light',Cp(53,90,2.7,23,2,'hi',true)));
  return k.figureSvg({width:W,height:H,label:'双层滚轮生产线与蓝图冲压机。带单刻痕的旧会话卡留在 v1 线；v2 冲模安装后，新会话卡在另一条线上获得双刻痕。',body:b});
}

// Figure 05 is an isolated laboratory enclosure with a suspended hood, tool
// rack and a separate Environment cartridge. The Agent-selected tool travels
// through the hatch only after sandbox-backed execution is required.
const P_LAB = k.fitProjection(
  [...k.boxCorners({ x: -166, y: -100, w: 332, d: 200, r: 6 }, -18, 0), [-155,-85,157],[150,92,157]],
  W,H,{pad:27,azimuth:51,elevation:39},
);
function sandboxLab() {
  const Bl=(x,y,w,d,z,h,t='mid',r=2)=>S(k.slabOf({x,y,w,d,r},z,h,P_LAB,5,.6),t);
  const Cl=(x,y,r,z,h,t='mid',lit=false)=>S(k.cylinder(x,y,r,z,h,P_LAB,36,.4),t,{lit});
  const Rl=(x,y,r,z,t='lo')=>k.lineSvg(k.ring(x,y,r,z,P_LAB,40),{tone:t});
  const Dl=(pts,size=.5)=>k.dotsSvg(pts.map(p=>k.iso(p,P_LAB)),{size,tone:'mid'});
  const b=[];
  // A raised circular isolation well, sealed rim, feet, table and clamps.
  const well=[];
  for(const [x,y] of [[-62,-60],[65,-60],[-62,72],[65,72]])well.push(Cl(x,y,8,-17,19,'lo'));
  well.push(Cl(0,6,83,-1,8,'lo'),Cl(0,6,76,7,8,'mid'),Rl(0,6,70,15),Rl(0,6,63,15,'mid'));
  for(const a of [0,60,120,180,240,300]){
    const r=a*Math.PI/180;well.push(Cl(67*Math.cos(r),6+67*Math.sin(r),2.2,15,2,'hi'));
  }
  b.push(wrap('isolation-well',well.join('')));
  const table=[Bl(-42,-28,84,67,15,8,'hi',5),Bl(-37,-22,74,56,23,1,'lo',3)];
  for(const x of [-31,27])for(const y of [-16,27])table.push(Cl(x,y,4,24,6,'mid'));
  table.push(Bl(-18,-11,36,33,24,5,'mid',3));
  for(const x of [-11,0,11])table.push(Bl(x,-3,5,16,29,2,'hi',1));
  b.push(wrap('worktable',table.join('')));
  // Tall slides carry a solid, gasketed hood that lowers around the work area.
  const rails=[];
  for(const [x,y] of [[-63,-57],[60,-57],[-63,70],[60,70]]){
    rails.push(Cl(x,y,7,8,7,'lo'));
    rails.push(Cl(x,y,4.5,15,129,'mid'));
    rails.push(Rl(x,y,5.2,144));
  }
  b.push(wrap('hood-rails',rails.join('')));
  b.push(wrap('hood',
    Bl(-59,-53,116,114,85,8,'mid',5)+
    Bl(-54,-48,106,104,93,3,'hi',4)+
    Bl(-59,-53,8,114,28,58,'hi',2)+Bl(49,-53,8,114,28,58,'hi',2)+
    Bl(-51,-53,100,7,28,58,'hi',2)+Bl(-51,54,100,7,28,58,'hi',2)+
    Bl(-48,-50,94,2,33,48,'lo',1)+Bl(-48,54,94,2,33,48,'lo',1)+
    Rl(0,6,15,96,'hi')+Cl(0,6,9,96,4,'hi',true)));
  // The Environment module is a physical drawer with vents and status wells.
  const dock=[Bl(-145,49,93,37,0,8,'lo',4),Bl(-141,52,87,31,8,2,'mid',3)];
  for(const x of [-130,-109,-88,-67])dock.push(Bl(x,52,4,30,10,3,'hi',1));
  b.push(wrap('environment-dock',dock.join('')));
  b.push(wrap('environment-cartridge',Bl(-135,57,51,23,14,13,'hi',3)+Bl(-130,61,41,15,27,2,'mid',2)+[0,1,2,3,4].map(i=>Bl(-127+i*7,65,3,8,29,1,'hi',.5)).join('')+Cl(-92,68,3.2,29,2,'hi',true)));
  // Tool permissions are configured separately: visible selectable tools sit
  // in a rack, while the module above supplies the execution environment.
  const rack=[Bl(94,-72,57,95,0,10,'lo',4),Bl(98,-68,49,87,10,3,'mid',3)];
  for(const x of [103,117,131]){
    rack.push(Bl(x,-61,9,65,13,4,'hi',1));
    for(const y of [-52,-25,2])rack.push(Cl(x+4.5,y,2.3,17,3,'mid'));
  }
  rack.push(Bl(102,25,45,17,0,8,'mid',2));
  for(const x of [109,121,133])rack.push(Cl(x,33,3,8,4,'lo'));
  b.push(wrap('agent-tool-rack',rack.join('')));
  b.push(wrap('tool-head',Bl(105,-45,24,24,22,14,'hi',3)+Cl(117,-33,5,36,8,'mid')+Cl(117,-33,2.5,44,4,'hi',true)));
  // A call token enters the chamber, then an output slip exits the clean tray.
  b.push(wrap('request-tray',Bl(-146,-30,99,25,0,8,'lo',3)+Bl(-140,-25,86,15,8,2,'mid',2)));
  b.push(wrap('tool-request',Bl(-137,-24,25,13,11,5,'hi',2)+Cl(-124,-17,2.5,16,2,'hi',true)));
  b.push(wrap('result-tray',Bl(47,55,98,24,0,8,'lo',3)+Bl(52,59,90,16,8,2,'mid',2)));
  b.push(show('tool-result',Bl(39,60,31,14,11,3,'hi',2)+Dl([[46,65,14],[55,65,14],[64,65,14]],.75)));
  for(const [x,y] of [[-55,-43],[54,-43],[-55,51],[54,51]])b.push(Cl(x,y,3.4,24,5,'mid'));
  b.push(show('ready-ring',Cl(0,6,11,98,1,'hi',true)));
  return k.figureSvg({width:W,height:H,label:'隔离实验舱由顶盖、密封圈、工具架和独立环境模块组成。沙箱执行工具首次被请求时顶盖下降，环境模块插入，再由工具头执行。',body:b});
}

const pages = [
  {
    id: 'session-recorder', number: '01', title: '会话记录机', eyebrow: 'DURABLE SESSIONS', variant:'recorder',
    summary: '会话事件先持久化，再实时展示。运行中断后，下一条用户消息让新机芯读取已有记录。',
    phases: ['等待消息', '消息已写入', '工具事件已写入', '运行中断', '等待下一条消息', '读取历史并继续'],
    actions: [
      '卷盘待命，纸带还没有事件卡。',
      '消息卡滑到刻录头下，观察窗随后亮起。',
      '工具卡沿同一条纸带前进并留下记录。',
      '故障闸杆落下，刻录头抬起，纸带留在原处。',
      '机器停止，已写入的卡片仍留在纸带上。',
      '新的读取头下降，再接收下一条消息卡。',
    ],
    explanations: [
      '没有记录时，尚无可恢复的会话历史。',
      '事件先写入持久日志，再实时展示给用户。',
      '工具使用也是会话历史的一部分。',
      '运行实例会中断，已持久化的事件不会随它消失。',
      '会话回到 idle，等待新的用户输入。',
      '下一条用户消息触发新运行实例读取保存的历史。',
    ],
    machine: recorder(),
    hint: '点击装置或拖动时间轴 · ← → 单步 · 空格暂停 · R 重播',
    metric: phase => `已写入事件 ${[0, 1, 2, 3, 3, 4][phase]} 条 · 状态 ${['idle','running','running','error','idle','running'][phase]}`,
  },
  {
    id: 'vault-proxy', number: '02', title: '凭据转接台', eyebrow: 'VAULT · OUTBOUND PROXY', variant:'vault',
    summary: '沙箱只发出请求。出站代理按目标匹配 Vault 凭据，在转发时注入认证信息。',
    phases: ['沙箱待命', '请求送出', '代理匹配', '认证压印', '服务返回'],
    actions: [
      '凭据锁在后方保险柜，沙箱内只有请求终端。',
      '请求胶囊离开隔离舱，沿导轨驶向代理。',
      '代理闸门升起，匹配目标服务。',
      '压印头在代理边界完成认证转发。',
      '回应胶囊沿另一条导轨回到沙箱。',
    ],
    explanations: [
      'Vault 原始凭据不放进这个沙箱。',
      '沙箱只知道目标，不携带 Vault 原始凭据。',
      '出站代理选择这个目标适用的凭据。',
      '认证信息只在代理转发边界加入。',
      '沙箱得到结果，原始凭据仍在外部。',
    ],
    machine: vault(),
    hint: '点击装置或拖动时间轴 · ← → 单步 · 空格暂停 · R 重播',
    metric: phase => `沙箱内 Vault 凭据 0 · ${['待请求','请求发出','已匹配目标','已加入认证','收到响应'][phase]}`,
  },
  {
    id: 'harness-bench', number: '03', title: 'Harness 工作台', eyebrow: 'PLUGGABLE HARNESS', variant:'harness',
    summary: '平台准备事件、工具和执行环境；Harness 决定如何构建上下文、调用模型和安排步骤。',
    phases: ['工作台就绪', '选择策略', '机芯装入', '创建新会话', '执行工具步骤'],
    actions: [
      '两枚机芯停在侧边，事件记录器和工具架已经就绪。',
      '所选机芯从停放位升起。',
      '机芯移入中央插座并落下锁定。',
      '新会话卡片送到已装入的机芯。',
      '工作头驶向所选工具，输出结果卡。',
    ],
    explanations: [
      '事件、工具和沙箱由 OMA 平台提供。',
      '研究与编码 Harness 可以采取不同策略。',
      '更换策略不需要重造平台设施。',
      '新会话绑定所选配置；已有会话保持原快照。',
      'Harness 决定步骤，平台提供并记录工具执行。',
    ],
    machine: harness(),
    hint: '选研究／编码 · 点击装置或拖动时间轴 · ← → · 空格 · R',
    metric: (phase, mode) => `策略 ${mode === 'research' ? '研究' : '编码'} · ${['平台就绪','已选择','已装入','新会话','工具运行'][phase]}`,
  },
  {
    id:'version-press',number:'04',title:'Agent 版本与会话快照',eyebrow:'VERSIONED BY SESSION',variant:'press',projection:P_PRESS,
    summary:'一台蓝图冲压机、两条并行生产线：发布 Agent v2 后，已有会话仍持有 v1 配置；之后创建的新会话领取 v2。',
    phases:['v1 已发布','已有会话领取 v1','发布 Agent v2','新会话领取 v2','两种快照并存'],
    actions:[
      '单刻痕的 v1 卡在旧会话生产线入口。',
      '旧会话卡沿上方滚轮线驶向出口，印记保持不变。',
      '双刻痕的 v2 冲模从侧架移入冲压头。',
      '新会话卡进入下方生产线，冲压头落下留下 v2 双刻痕。',
      '两张卡分别抵达出口：旧卡单刻痕，新卡双刻痕。',
    ],
    explanations:[
      'Agent v1 是当前可用于创建会话的配置。',
      '会话创建时绑定一个具体的 Agent 版本与配置快照。',
      '发布 v2 会改变后续新会话的默认版本。',
      '新会话绑定 v2；已存在的会话不会被追改。',
      '同一个 Agent 的 v1 与 v2 会话可以同时存在。',
    ],
    machine:versionPress(),
    hint:'点击冲压机或选步骤 · ← → 单步 · 空格暂停 · R 重播',
    metric:i=>`Agent ${i<2?'v1':'v2'} · 已有会话 v1 · 新会话 ${i<3?'—':'v2'}`,
  },
  {
    id:'sandbox-lab',number:'05',title:'沙箱与环境',eyebrow:'ON-DEMAND EXECUTION',variant:'lab',projection:P_LAB,
    summary:'隔离实验舱按需启用：Agent 配置限定可调用的工具；Environment 提供依赖、网络规则与执行资源。',
    phases:['环境已选','会话开始','首次沙箱工具调用','实验舱就绪','工具执行完成'],
    actions:[
      '环境模块和工具架各就各位，实验舱顶盖仍悬起。',
      '会话开始推理，舱内还没有执行动作。',
      '第一次需要沙箱的工具请求卡滑入入口。',
      '顶盖下降形成隔离舱，环境模块插入底座。',
      '工具头进入舱内工作，结果卡沿清洁托盘送出。',
    ],
    explanations:[
      'Agent 的工具策略与 Environment 的执行配置是两层设置。',
      '单纯开始会话，不必为了沙箱工具创建执行舱。',
      '第一次需要沙箱执行的工具调用触发按需准备。',
      'Environment 决定依赖、网络和资源；Agent 决定哪些工具可调用。',
      '工具在隔离环境中执行，结果回到会话。',
    ],
    machine:sandboxLab(),
    hint:'点击实验舱或选步骤 · ← → 单步 · 空格暂停 · R 重播',
    metric:i=>`沙箱 ${['未启用','未启用','准备中','已就绪','已执行'][i]} · 工具策略 Agent · 资源 Environment`,
  },
];

const englishCopy = [
  {
    title: 'Session Recorder',
    summary: 'Session events are persisted before they are streamed. After an interruption, the next user message starts a fresh run that reads the saved history.',
    phases: ['Awaiting input', 'Message recorded', 'Tool event recorded', 'Run interrupted', 'Awaiting next message', 'History read; run continues'],
    actions: [
      'The reels are ready; the tape has no event cards yet.',
      'A message card moves beneath the recording head; the display lights up.',
      'A tool card advances along the same tape and leaves a record.',
      'The fault lever drops and the recording head lifts; the tape stays put.',
      'The machine stops while the recorded cards remain on the tape.',
      'A new reading head descends and the next message card arrives.',
    ],
    explanations: [
      'With no events, this Session has no history to restore.',
      'An event is persisted before it is streamed to the user.',
      'Tool activity also becomes part of Session history.',
      'A run can fail without erasing events that were already persisted.',
      'The Session returns to idle and waits for new user input.',
      'The next user message starts a new run using saved history.',
    ],
    hint: 'Click the machine or scrub · ← → step · Space pause · R replay',
    note: 'This illustrates default Session recovery: after interruption the Session returns to idle; the next user message starts a new run.',
    svgLabel: 'Physical event recorder with reels, tape, recording and reading heads, and a fault lever. The tape retains committed Session events across an interrupted run.',
    metric: phase => `Recorded events ${[0, 1, 2, 3, 3, 4][phase]} · status ${['idle','running','running','error','idle','running'][phase]}`,
  },
  {
    title: 'Credential Relay',
    summary: 'The sandbox sends a request. The outbound proxy matches its destination, obtains the right Vault credential, and adds authentication while forwarding.',
    phases: ['Sandbox ready', 'Request sent', 'Proxy matches', 'Authentication added', 'Response returned'],
    actions: [
      'Credentials remain locked in the rear safe; only a request terminal sits in the sandbox.',
      'A request capsule leaves the sandbox and travels toward the proxy.',
      'The proxy gate rises after matching the destination service.',
      'The stamping head descends where the proxy adds authentication.',
      'A response capsule returns to the sandbox on a separate rail.',
    ],
    explanations: [
      'Raw Vault credentials are not placed in this sandbox.',
      'The sandbox knows the destination but does not carry the raw credential.',
      'The outbound proxy selects a credential for that destination.',
      'Authentication is added at the proxy boundary before forwarding.',
      'The sandbox receives the result while the raw credential stays outside.',
    ],
    hint: 'Click the machine or scrub · ← → step · Space pause · R replay',
    note: 'This depicts the Vault-backed HTTP/MCP outbound proxy path only.',
    svgLabel: 'Sandbox, sealed Vault safe, outbound proxy gate, and service port. A request crosses the proxy while the raw credential remains outside the sandbox.',
    metric: phase => `Vault credentials in sandbox: 0 · ${['Ready','Request sent','Destination matched','Authentication added','Response received'][phase]}`,
  },
  {
    title: 'Harness Workbench',
    summary: 'OMA provides events, tools, and the execution environment. The selected Harness controls context construction and the sequence of model and tool steps.',
    phases: ['Workbench ready', 'Strategy selected', 'Harness installed', 'New Session created', 'Tool step running'],
    actions: [
      'Two Harness modules wait beside the shared event recorder and tool rack.',
      'The selected module lifts from its parking bay.',
      'It moves into the central socket and locks into place.',
      'A new Session card enters the installed module.',
      'The working head moves to the selected tool and emits a result card.',
    ],
    explanations: [
      'OMA provides the event log, tools, and sandbox.',
      'Research and coding Harnesses can follow different strategies.',
      'Changing strategy does not require rebuilding platform facilities.',
      'A new Session binds to the selected snapshot; existing Sessions keep theirs.',
      'The Harness plans steps while the platform supplies and records tool execution.',
    ],
    hint: 'Choose Research / Coding · Click or scrub · ← → · Space · R',
    note: 'Select a strategy before creating a new Session. Existing Sessions retain their original configuration snapshot.',
    svgLabel: 'Interchangeable Harness module installed into a shared workbench with a fixed event recorder, tool rack, and sandbox.',
    metric: (phase, mode) => `${mode === 'research' ? 'Research' : 'Coding'} strategy · ${['Platform ready','Selected','Installed','New Session','Tool running'][phase]}`,
  },
  {
    title:'Agent Versions & Session Snapshots',
    summary:'An open blueprint press feeds two production lanes. Publishing Agent v2 changes which configuration new Sessions receive; an existing Session keeps its v1 snapshot.',
    phases:['v1 published','Existing Session takes v1','Publish Agent v2','New Session takes v2','Snapshots coexist'],
    actions:[
      'The one-mark v1 ticket waits at the upper lane entrance.',
      'The existing Session ticket rolls out along the upper lane, keeping its mark.',
      'The two-mark v2 die travels from its rack into the press.',
      'A new Session ticket enters the lower lane; the press stamps its two v2 marks.',
      'Both tickets reach the exits: one still bears v1, the other bears v2.',
    ],
    explanations:[
      'Agent v1 is the current configuration for creating Sessions.',
      'A Session binds a concrete Agent version and its full configuration snapshot at creation.',
      'Publishing v2 changes the default version for later Sessions.',
      'The new Session binds v2; the existing Session is not changed retroactively.',
      'v1 and v2 Sessions for the same Agent can run at the same time.',
    ],
    hint:'Click the press or choose a step · ← → step · Space pause · R replay',
    note:'A new Agent publication creates a version. Each Session retains the Agent version and configuration snapshot bound when it was created.',
    svgLabel:'Open factory press with two independent roller lanes. The existing Session carries one v1 mark; after publication the press gives a new Session two v2 marks.',
    metric:i=>`Agent ${i<2?'v1':'v2'} · existing Session v1 · new Session ${i<3?'—':'v2'}`,
  },
  {
    title:'Sandbox & Environment',
    summary:'An isolated laboratory enclosure prepares on demand. Agent configuration permits tools; Environment supplies sandbox packages, network rules, and execution resources.',
    phases:['Environment selected','Session starts','First sandbox tool call','Enclosure ready','Tool completed'],
    actions:[
      'The Environment module and tool rack stand apart; the enclosure hood is raised.',
      'The Session begins reasoning with no action in the execution enclosure yet.',
      'The first request for a sandbox-backed tool slides into the entry port.',
      'The hood descends to isolate the chamber; the Environment module docks.',
      'A permitted tool head works inside; a result slip leaves on the clean tray.',
    ],
    explanations:[
      'Agent tool permissions and Environment execution settings are separate layers.',
      'Starting a Session alone need not provision a sandbox for tool execution.',
      'The first sandbox-backed tool call triggers on-demand preparation.',
      'Environment sets packages, network, and resources; Agent determines which tools can be called.',
      'The tool executes in the isolated environment and returns a result to the Session.',
    ],
    hint:'Click the enclosure or choose a step · ← → step · Space pause · R replay',
    note:'This illustrates on-demand sandbox-backed tool execution. Agent tool policy controls callable tools; Environment config controls the sandbox used to run them.',
    svgLabel:'Isolation chamber with a descending hood, separate Environment cartridge, and Agent-selected tool rack. The chamber prepares at the first sandbox-backed tool call.',
    metric:i=>`Sandbox ${['off','off','preparing','ready','executed'][i]} · tools: Agent · resources: Environment`,
  },
];
const pagesEn = pages.map((page, index) => ({ ...page, ...englishCopy[index] }));

const component = (id, name, role, detail, targets=[id]) => ({ id, name, role, detail, targets });
const componentCopy = {
  zh: {
    'session-recorder': [
      component('chassis','机座与导轨','支撑卷盘和事件运输机构。','机座固定所有零件；前缘刻度和导轨帮助观察事件卡移动的先后顺序。'),
      component('event-tape','事件纸带','承载已经写入的会话事件。','纸带代表持久化事件日志。故障会中断当前运行，但不会把已写入的事件从纸带上抹掉。'),
      component('left-spool','供带卷盘','送出尚未记录的纸带。','左卷盘与右卷盘同步转动，让事件卡经过写入和读取区域。'),
      component('right-spool','收带卷盘','收起带有记录的纸带。','右卷盘收起已通过工作头的纸带，强调事件会留下连续历史。'),
      component('event-cards','事件卡','把用户消息和工具事件变成记录。','每张卡表示一条追加到会话日志中的事件；它们按发生顺序排列。',['event-1','event-2','event-3','event-4']),
      component('write-head','写入头','在展示前记录事件。','写入头对应“先持久化，再实时推送”。它抬起时表示当前运行停止写入。'),
      component('read-head','读取头','新运行实例读取保存的历史。','中断后的下一条用户消息触发新运行，读取头才下降读取旧事件。'),
      component('event-display','事件观察窗','显示记录和恢复状态。','观察窗把用户事件、工具事件和恢复阶段的可见状态与纸带记录对应起来。'),
      component('fault-plunger','故障闸杆','标记当前运行中断。','闸杆下降只影响当前运行；会话事件日志仍保存，可以在下次输入时重新读取。'),
    ],
    'vault-proxy': [
      component('chassis','机座与导轨','隔开请求通路和响应通路。','机座固定沙箱、Vault、代理和服务端口，导轨让两个方向的消息移动容易辨认。'),
      component('sandbox-cage','沙箱隔离舱','限制执行侧接触凭据。','沙箱内可以发起请求，但 Vault 原始凭据始终存放在隔离舱外。'),
      component('request-terminal','请求终端','输入目标和请求内容。','终端构造出站请求，不把 Vault 原始 token 装进请求胶囊。'),
      component('vault-safe','Vault 密封柜','保存外部服务的认证凭据。','Vault 凭据在代理边界由可信侧使用；这里的密封柜表示它不会暴露给沙箱。'),
      component('request','请求胶囊','从沙箱驶向出站代理。','胶囊携带目标和请求数据。代理会根据目标选择适用凭据。'),
      component('proxy-turntable','目标匹配转台','匹配请求的目标服务。','转台代表出站代理的路由与凭据匹配步骤。'),
      component('proxy-gate','代理闸门','在匹配后打开转发通路。','闸门升起表示代理已确认该请求应走哪个目标和认证路径。'),
      component('stamp','认证压印头','在代理边界加入认证。','只有在出站代理转发时，认证信息才附加到适用的 HTTP/MCP 请求。'),
      component('service-port','外部服务端口','接收代理转发的请求。','它代表需要认证的外部 HTTP/MCP 服务，位于沙箱外部。'),
      component('response','响应胶囊','把结果送回沙箱。','结果沿独立轨道返回；原始 Vault 凭据不会随响应带回。'),
    ],
    'harness-bench': [
      component('chassis','共用底座','承载可更换机芯和平台设施。','底座保持不变，表示替换 Harness 策略不需要重建事件、工具与执行设施。'),
      component('shared-recorder','共用事件记录器','记录会话发生的事件。','无论采用研究还是编码 Harness，事件记录能力都由 OMA 平台提供。'),
      component('harness-socket','中央机芯插座','安装当前选定的执行策略。','Harness 在这里接入共用设施，决定上下文构建、模型调用与工具步骤的组织方式。'),
      component('research-cassette','研究机芯','展示研究型步骤策略。','选择它后，新建会话按研究 Harness 的策略运行；已创建会话不被切换。'),
      component('coding-cassette','编码机芯','展示编码型步骤策略。','选择它后，新建会话按编码 Harness 的策略运行；共用的平台设施不需要重造。'),
      component('session','新会话卡','绑定选中的配置快照。','会话创建时领取确定的 Agent 版本和 Harness 配置，之后保持原快照。'),
      component('shared-tool-rack','共用工具架','提供配置允许的工具。','平台构造工具执行通道；Harness 决定何时调用哪些被允许的工具。'),
      component('tool-carriage','工具工作头','驶向被选工具执行一步。','工作头的移动表示 Harness 安排工具步骤，平台负责执行与记录。'),
      component('result-card','结果卡','把工具结果交回会话。','工具执行结果成为后续推理可用的信息，也可写入会话事件。'),
    ],
    'version-press': [
      component('old-lane','上方旧会话线','运送已绑定 v1 的会话卡。','发布 Agent v2 后，这条线继续运送 v1 会话，不会重压成 v2。'),
      component('new-lane','下方新会话线','运送发布后创建的会话。','新会话进入另一条线，在创建时领取当前的 v2 配置快照。'),
      component('old-ticket','单刻痕旧卡','代表已有会话的 v1 快照。','单刻痕从头到尾保留，说明 Agent 更新不追改已有会话。'),
      component('new-ticket','双刻痕新卡','代表新会话领取 v2。','新卡经过冲压头之后才出现双刻痕，表示创建时绑定 v2 快照。'),
      component('blueprint-roll','蓝图卷筒','表示可发布的 Agent 配置。','蓝图包含模型、提示词、工具和技能等配置；发布更新会生成新的 Agent 版本。'),
      component('die-rack','冲模侧架','暂存待安装的 v2 冲模。','侧架让版本更新成为可见的独立动作，而不是让旧会话卡突然改变。'),
      component('die-v2','v2 双刻痕冲模','标记后续新会话的版本。','发布 v2 时冲模移入机器；只对后来创建的新会话卡留下双刻痕。'),
      component('press-frame','冲压机框架','支撑两条生产线之间的压印机构。','固定框架表示同一平台可以同时承载不同版本的会话。'),
      component('press-head','液压冲压头','在新卡经过时落下压印。','压头的动作表示新会话创建时绑定确定的版本和完整配置快照。'),
    ],
    'sandbox-lab': [
      component('isolation-well','隔离底座','为工具执行提供封闭边界。','圆形底座与密封圈表示沙箱的隔离范围，工具在边界内运行。'),
      component('worktable','舱内工作台','承载实际的工具步骤。','被许可的工具头在这里执行工作，结果再通过出口返回会话。'),
      component('hood-rails','顶盖导轨','引导密封顶盖升降。','四根导轨保证顶盖沿固定路径闭合，让“准备隔离舱”成为看得见的动作。'),
      component('hood','密封顶盖','首次沙箱工具调用后闭合。','仅当需要沙箱执行的工具被调用时，顶盖下降形成隔离实验舱。'),
      component('environment-cartridge','Environment 模块','提供依赖、网络规则和执行资源。','Environment 决定沙箱里的包、网络和资源；它不决定 Agent 可以调用哪些工具。',['environment-dock','environment-cartridge']),
      component('agent-tool-rack','Agent 工具架','展示 Agent 配置允许的工具。','工具是否可调用由 Agent 配置决定；这和 Environment 提供什么执行资源是两层设置。'),
      component('tool-head','工具工作头','在隔离舱内执行被许可的步骤。','工具头只在舱体就绪后进入工作区，表示实际的沙箱工具执行。'),
      component('tool-request','工具请求入口','把首次沙箱工具调用送入舱内。','请求卡从入口滑入后触发按需准备；单纯开始会话不会触发这个动作。',['request-tray','tool-request']),
      component('tool-result','结果出口','把工具结果送回会话。','结果卡沿清洁托盘离开隔离舱，供会话继续使用。',['result-tray','tool-result']),
    ],
  },
  en: {
    'session-recorder': [
      component('chassis','Chassis and rails','Support the reels and event transport.','The chassis fixes the parts in place; its scale and rails clarify the order in which event cards move.'),
      component('event-tape','Event tape','Carries committed Session events.','The tape represents the durable event log. An interrupted run does not erase events already written.'),
      component('left-spool','Supply reel','Feeds unwritten tape.','The two reels advance the event cards through the writing and reading positions.'),
      component('right-spool','Take-up reel','Collects recorded tape.','The take-up reel preserves the visible sequence of events after they pass the heads.'),
      component('event-cards','Event cards','Represent messages and tool activity.','Each card is an event appended in order to the Session log.',['event-1','event-2','event-3','event-4']),
      component('write-head','Recording head','Records before streaming.','The head represents persistence before live delivery. It lifts when the current run stops.'),
      component('read-head','Reading head','Reads saved history on the next run.','The next user message starts a fresh run; only then does this head read the retained events.'),
      component('event-display','Event window','Shows recording and recovery state.','The window pairs visible user, tool, and recovery states with the event tape.'),
      component('fault-plunger','Fault lever','Marks an interrupted run.','The lever affects the current run; the Session event log remains available for the next input.'),
    ],
    'vault-proxy': [
      component('chassis','Chassis and rails','Separate request and return paths.','The chassis holds sandbox, Vault, proxy, and service in place, making the two message directions easy to follow.'),
      component('sandbox-cage','Sandbox enclosure','Keeps raw credentials away from execution.','The sandbox can initiate requests, while raw Vault credentials remain outside it.'),
      component('request-terminal','Request terminal','Specifies destination and request data.','The terminal prepares an outbound call without putting a raw Vault token into its capsule.'),
      component('vault-safe','Sealed Vault','Holds service credentials.','The trusted proxy side uses the credential; the sandbox never receives its raw value.'),
      component('request','Request capsule','Travels from sandbox to proxy.','It carries destination and request data. The proxy matches a credential for that destination.'),
      component('proxy-turntable','Match turntable','Matches the target service.','The turntable represents the outbound proxy route and credential selection.'),
      component('proxy-gate','Proxy gate','Opens the forwarding path after matching.','The raised gate indicates that the proxy has chosen the destination and auth path.'),
      component('stamp','Authentication stamp','Adds auth at the proxy boundary.','Authentication is attached while forwarding an applicable HTTP/MCP request.'),
      component('service-port','Service port','Receives the forwarded request.','This is the external HTTP/MCP service, outside the sandbox.'),
      component('response','Response capsule','Returns the result to the sandbox.','The result takes a separate rail back; the raw Vault credential does not return with it.'),
    ],
    'harness-bench': [
      component('chassis','Shared base','Carries modules and platform facilities.','The base stays fixed: exchanging a Harness does not rebuild events, tools, or execution facilities.'),
      component('shared-recorder','Shared recorder','Records Session events.','OMA supplies event recording for both the Research and Coding Harness.'),
      component('harness-socket','Harness socket','Holds the selected strategy.','The Harness uses shared facilities while deciding context, model calls, and tool step order.'),
      component('research-cassette','Research module','Shows a research strategy.','A new Session can use this Harness; existing Sessions are not switched retroactively.'),
      component('coding-cassette','Coding module','Shows a coding strategy.','A new Session can use this Harness without rebuilding the shared platform.'),
      component('session','New Session card','Binds the selected snapshot.','At creation, a Session takes a concrete Agent version and Harness configuration.'),
      component('shared-tool-rack','Shared tool rack','Supplies configured tools.','The platform builds the tool execution path; the Harness decides when to call permitted tools.'),
      component('tool-carriage','Tool carriage','Moves to perform a chosen step.','Its movement represents a Harness-planned tool step executed and recorded by the platform.'),
      component('result-card','Result card','Returns a tool result.','The result informs subsequent reasoning and can enter Session history.'),
    ],
    'version-press': [
      component('old-lane','Existing Session lane','Carries Sessions already bound to v1.','Publishing Agent v2 does not restamp existing v1 Sessions.'),
      component('new-lane','New Session lane','Carries Sessions created after publication.','A new Session takes the current v2 configuration snapshot at creation.'),
      component('old-ticket','One-mark v1 ticket','Represents an existing v1 snapshot.','Its single mark remains throughout, showing that publication does not modify an existing Session.'),
      component('new-ticket','Two-mark v2 ticket','Represents a newly created v2 Session.','The two marks appear only after the new ticket passes beneath the press.'),
      component('blueprint-roll','Blueprint roll','Represents publishable Agent configuration.','The blueprint covers model, instructions, tools, and skills. Publishing a change creates a new Agent version.'),
      component('die-rack','Die rack','Parks the replacement v2 die.','The rack makes publication a separate visible action instead of changing the old Session ticket.'),
      component('die-v2','Two-mark v2 die','Marks later Sessions with v2.','After publication the die moves into the press and marks only newly created Sessions.'),
      component('press-frame','Press frame','Supports the stamping mechanism.','The shared frame can serve Sessions bound to different Agent versions at the same time.'),
      component('press-head','Hydraulic press head','Stamps the new Session ticket.','The press action represents binding a concrete version and full snapshot when creating a Session.'),
    ],
    'sandbox-lab': [
      component('isolation-well','Isolation well','Defines the sandbox boundary.','The circular base and seal show the boundary within which the tool runs.'),
      component('worktable','Worktable','Holds the actual tool step.','A permitted tool head works here; the result then returns to the Session.'),
      component('hood-rails','Hood rails','Guide the enclosure as it lowers.','The four slides give sandbox preparation a clear physical motion.'),
      component('hood','Sealing hood','Closes after the first sandbox tool call.','The hood lowers only when a tool requiring sandbox execution is invoked.'),
      component('environment-cartridge','Environment module','Supplies packages, network rules, and resources.','Environment config sets the sandbox execution conditions; it does not grant Agent tool permissions.',['environment-dock','environment-cartridge']),
      component('agent-tool-rack','Agent tool rack','Shows which tools the Agent permits.','Agent configuration determines callable tools, separately from Environment execution resources.'),
      component('tool-head','Tool head','Executes a permitted step inside.','The head moves into the chamber only after the sandbox is ready.'),
      component('tool-request','Tool request entry','Brings in the first sandbox-backed call.','This request triggers on-demand preparation; starting the Session alone does not.',['request-tray','tool-request']),
      component('tool-result','Result exit','Returns the tool result.','The result slip leaves by the clean tray so the Session can continue.',['result-tray','tool-result']),
    ],
  },
};

const interfaceCopy = {
  en: { action: 'Visible action', meaning: 'What it means', back:'← All cases', prev: '← Previous', next: 'Next →', pause: 'Pause', resume: 'Resume tour', replay: 'Replay', progress: 'Tour progress', strategy: 'New Session strategy:', research: 'Research', coding: 'Coding', strategyGroup: 'Select a Harness strategy for a new Session', stageHelp: 'Click a part for its role. Use the step buttons or arrow keys to change steps, Space to pause, and R to replay', partsTitle:'Parts and their roles',partsIntro:'Select a part in the figure or this list. The tour pauses so you can read.',partLabel:'Selected part',partPrompt:'Choose a part',partPromptDetail:'Click a physical part or its card to see what it represents in OMA.', separator: '. ' },
  zh: { action: '看见的动作', meaning: '它说明', back:'← 返回全部案例', prev: '← 上一步', next: '下一步 →', pause: '暂停', resume: '继续演示', replay: '重播', progress: '演示进度', strategy: '新会话策略：', research: '研究', coding: '编码', strategyGroup: '选择新会话的 Harness 策略', stageHelp: '点击零件查看作用；用阶段按钮或方向键切换步骤，空格暂停，R 重播', partsTitle:'零件与作用',partsIntro:'点击图中零件或下方卡片查看详情；演示会暂停，方便阅读。',partLabel:'当前零件',partPrompt:'选择一个零件',partPromptDetail:'点击图中零件或下方卡片，查看它在 OMA 中的具体作用。', separator: '。' },
};

const css = `
.iso[data-theme="light"]{--anatomy-lit:#216f76;--anatomy-lit-top:#e8f3f1;--anatomy-lit-shade:#d9e9e6}
body { background:#f6f7f4; }
.iso-page { width:min(1100px,calc(100% - 28px)); margin:28px auto 72px; }
.oma-top {display:flex;justify-content:space-between;gap:16px;align-items:center;margin-bottom:18px;color:#4d5e64;font-size:12px;letter-spacing:.12em;font-weight:700}
.oma-top nav{display:flex;align-items:center;gap:20px;flex-wrap:wrap}
.oma-back{display:inline-flex;align-items:center;gap:4px;color:inherit;text-decoration:none;border-bottom:1px solid currentColor;padding:4px 0;letter-spacing:.03em;font-size:12px}
.oma-back:hover{opacity:.72}.oma-back:focus-visible{outline:3px solid #378b91;outline-offset:3px}
.oma-head {margin:0 0 22px;display:grid;gap:8px}
.oma-eyebrow{font-size:11px;letter-spacing:.18em;color:#477479;font-weight:800}
.oma-head h1{font-size:clamp(28px,4vw,44px);line-height:1.1;letter-spacing:-.04em;margin:0;color:#142c32}
.oma-head p{font-size:clamp(14px,1.65vw,17px);line-height:1.55;color:#52666a;max-width:760px;margin:0}
.iso-figure{margin:0}.iso-plate{border-color:#c8d2cf!important;box-shadow:0 18px 55px #40585a16}
.iso-stage{touch-action:pan-y;cursor:default;outline:none}.iso-stage:focus-visible{outline:3px solid #378b91;outline-offset:5px}
.iso-stage [data-part].oma-part-clickable{cursor:pointer}
.iso-stage [data-part].oma-part-clickable:hover{filter:drop-shadow(0 0 4px #30a9a9)}
.iso-stage [data-part].oma-part-selected{filter:drop-shadow(0 0 7px var(--part-glow,#17a1a2))}
.iso-plate-corners{pointer-events:none}.iso-plate-corner[data-corner="hint"]{max-width:65%;font-size:11px!important}
.iso-svg{display:block;width:100%;height:auto;max-height:620px}
.iso-plate :is([data-part^="event-"],[data-part="request"],[data-part="response"],[data-part="research-cassette"],[data-part="coding-cassette"],[data-part="session"],[data-part="result-card"]) .iso-solid>.iso-top{fill:#cce7e2}
.iso-plate :is([data-part^="event-"],[data-part="request"],[data-part="response"],[data-part="research-cassette"],[data-part="coding-cassette"],[data-part="session"],[data-part="result-card"]) .iso-solid>.iso-fill{fill:#add1cb}
.iso-plate [data-part="fault-plunger"] .iso-solid>.iso-top{fill:#d7a79c}
.oma-dashboard{display:grid;grid-template-columns:1fr auto;gap:12px 20px;padding:19px 2px 0}
.oma-phase{font-size:22px;font-weight:750;color:#173a40;line-height:1.25;letter-spacing:-.02em}
.oma-lesson{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:12px 0}
.oma-lesson>div{background:#fff;border:1px solid #d6e3df;border-radius:10px;padding:11px 13px;min-height:70px}
.oma-lesson small{display:block;color:#527a7b;font-size:11px;letter-spacing:.08em;font-weight:800;margin-bottom:4px}
.oma-lesson strong{display:block;color:#203b40;font-size:14px;line-height:1.4;font-weight:650}
.oma-lesson>div:first-child{border-left:4px solid #358b8d}
.oma-parts{margin:25px 0 3px;padding:20px;border:1px solid #c4d9d6;border-radius:13px;background:#edf4f1}
.oma-parts-heading{display:flex;justify-content:space-between;align-items:baseline;gap:18px;margin-bottom:14px}
.oma-parts-heading h2{font-size:18px;line-height:1.2;color:#1c4549;margin:0}
.oma-parts-heading p{font-size:12px;line-height:1.4;color:#527276;margin:0;max-width:55ch}
.oma-parts-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}
.oma-parts-grid button{display:flex;flex-direction:column;gap:5px;text-align:left;border:1px solid #bed3d1;border-radius:8px;background:#fff;color:#203e43;padding:10px 11px;min-height:74px;cursor:pointer;font:inherit}
.oma-parts-grid button strong{font-size:13px;line-height:1.25}
.oma-parts-grid button span{font-size:11px;line-height:1.35;color:#607a7e}
.oma-parts-grid button:hover{background:#e3f2ef;border-color:#77a9a7}
.oma-parts-grid button[aria-pressed="true"]{border:2px solid #2d8589;background:#d8eeea;padding:9px 10px}
.oma-parts-grid button:focus-visible{outline:3px solid #378b91;outline-offset:2px}
.oma-part-detail{display:grid;grid-template-columns:auto 1fr;gap:3px 12px;border-left:4px solid #318b8d;background:#fff;padding:12px 15px;margin:0 0 12px;min-height:69px}
.oma-part-detail small{grid-row:1/3;align-self:start;color:#528487;font-size:10px;letter-spacing:.08em;font-weight:800;white-space:nowrap;padding-top:3px}
.oma-part-detail strong{font-size:14px;color:#1d4548;line-height:1.25}
.oma-part-detail p{font-size:12px;line-height:1.45;color:#475f65;margin:0}
.oma-metric{font:700 13px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;color:#28676d;white-space:nowrap}
.oma-controls{display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:flex-end}
.oma-controls button,.oma-mode button,.oma-steps button{font:inherit;font-size:13px;font-weight:600;line-height:1.25;border:1px solid #bfcfcd;border-radius:9px;background:#fff;color:#315257;padding:9px 13px;cursor:pointer;min-height:38px}
.oma-controls button:hover,.oma-mode button:hover,.oma-steps button:hover{background:#e7f1ef}
.oma-controls button:focus-visible,.oma-mode button:focus-visible,.oma-steps button:focus-visible,.oma-range:focus-visible{outline:3px solid #378b91;outline-offset:2px}
.oma-mode{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:15px 2px 0}.oma-mode button[aria-pressed="true"]{background:#205a61;color:#fff;border-color:#205a61}
.oma-scrub{grid-column:1/-1;display:grid;gap:12px}.oma-range{width:100%;accent-color:#2c7980;cursor:pointer}
.oma-steps{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:7px}.oma-steps button{padding:8px 5px;min-height:48px;font-size:12px}.oma-steps button[data-active="true"]{background:#245f66;color:white;border-color:#245f66;box-shadow:0 4px 12px #245f6638}
.oma-note{font-size:12px;color:#627679;border-top:1px solid #dbe3e0;padding-top:16px;margin-top:23px}
.oma-return{margin:22px 0 0;padding:14px 0 0;border-top:1px solid #dbe3e0;color:#3d6e74}.oma-return .oma-back{font-size:14px;font-weight:700}
.iso-plate [data-part="fault"] .iso-solid .iso-top{fill:#afc6c4}
.oma-preview body{margin:0;background:#f6f7f4;overflow:hidden}
.oma-preview .iso-page{width:100%;margin:0}
.oma-preview .oma-top,.oma-preview .oma-head,.oma-preview .oma-mode,.oma-preview .oma-parts,.oma-preview .oma-dashboard,.oma-preview .oma-note,.oma-preview .oma-return,.oma-preview .iso-plate-corners{display:none}
.oma-preview .iso-figure{margin:0}
.oma-preview .iso-plate{padding:4px!important;border:0!important;border-radius:0;box-shadow:none!important}
/* 01: archival recorder. Pale blueprint paper, ink-blue machinery, amber event cards. */
.oma-page[data-variant="recorder"]{--part-glow:#d69538;--anatomy-paper:#e8eff1;--anatomy-card:#f7f9f7;--anatomy-text:#4a6870;--anatomy-strong:#183b50;--anatomy-top:#dbe7e9;--anatomy-face:#9eb8c2;--anatomy-shade-0:#45677a;--anatomy-shade-1:#6c8c9d;--anatomy-shade-2:#96b1bb;--anatomy-shade-3:#bed0d2;--anatomy-hi:#19384b;--anatomy-mid:#577989;--anatomy-lo:#8eabb3;--anatomy-faint:#bdced0;--anatomy-lit:#ab692c;--anatomy-lit-top:#f6d891;--anatomy-lit-shade:#cc944f;--anatomy-dot:#395a69}
body:has(.oma-page[data-variant="recorder"]){background:#ecf2f3}
.oma-page[data-variant="recorder"] .oma-top{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:#446f80;border-bottom:1px solid #a5bec5;padding-bottom:12px}
.oma-page[data-variant="recorder"] .oma-head{grid-template-columns:minmax(0,1.15fr) minmax(0,.85fr);align-items:end;gap:8px 34px;margin:29px 0}
.oma-page[data-variant="recorder"] .oma-eyebrow{grid-column:1/-1;color:#aa722f}
.oma-page[data-variant="recorder"] .oma-head h1{font-family:Georgia,"Songti SC",serif;color:#1e4255;letter-spacing:-.03em}
.oma-page[data-variant="recorder"] .oma-head p{border-top:2px solid #d5aa62;padding-top:11px;color:#526e76}
.oma-page[data-variant="recorder"] .iso-plate{border:3px double #8daab4!important;border-radius:3px!important;background:#f4f7f4!important;box-shadow:0 0 0 9px #d8e5e7,0 22px 35px #3b687421!important}
.oma-page[data-variant="recorder"] [data-part="event-tape"] .iso-solid>.iso-top{fill:#f3e8c5}
.oma-page[data-variant="recorder"] [data-part^="event-"] .iso-solid>.iso-top{fill:#efc779}
.oma-page[data-variant="recorder"] [data-part="fault-plunger"] .iso-solid>.iso-top{fill:#dc8b74}
.oma-page[data-variant="recorder"] .oma-parts{background:#e3edef;border-color:#a6c1c8;border-radius:3px}
.oma-page[data-variant="recorder"] .oma-parts-heading h2{font-family:Georgia,"Songti SC",serif;color:#1e4558}
.oma-page[data-variant="recorder"] .oma-parts-grid button{border-radius:2px;border-color:#b1c7cd;background:#f9fbfa}
.oma-page[data-variant="recorder"] .oma-parts-grid button[aria-pressed="true"]{border-color:#b97c38;background:#fff0cd}
.oma-page[data-variant="recorder"] .oma-part-detail{border-color:#c18a41;background:#f9fbfa}
.oma-page[data-variant="recorder"] .oma-dashboard{border-top:1px solid #9ab6c0;margin-top:22px}
.oma-page[data-variant="recorder"] .oma-phase{font-family:Georgia,"Songti SC",serif;color:#1c465b}
.oma-page[data-variant="recorder"] .oma-lesson>div{border-radius:2px;border-color:#c2d2d4;background:#f9fbfa}
.oma-page[data-variant="recorder"] .oma-lesson>div:first-child{border-left-color:#d3a355}
.oma-page[data-variant="recorder"] .oma-metric{color:#516f7e}
.oma-page[data-variant="recorder"] .oma-controls button,.oma-page[data-variant="recorder"] .oma-steps button{border-radius:2px;border-color:#9db8bf;color:#214c5e}
.oma-page[data-variant="recorder"] .oma-steps button[data-active="true"]{background:#315f75;border-color:#315f75;color:#fff;box-shadow:none}
.oma-page[data-variant="recorder"] .oma-range{accent-color:#b47b36}
/* 02: a secure relay console. Graphite chamber, citrus status lamps, squared controls. */
.oma-page[data-variant="vault"]{--part-glow:#d7f66b;--anatomy-paper:#283640;--anatomy-card:#263540;--anatomy-text:#bbd0cc;--anatomy-strong:#f1f5e7;--anatomy-muted:#8ca99f;--anatomy-top:#a8bfaa;--anatomy-face:#647f77;--anatomy-shade-0:#30474b;--anatomy-shade-1:#42605f;--anatomy-shade-2:#5c7c76;--anatomy-shade-3:#85a099;--anatomy-hi:#e8efcf;--anatomy-mid:#a8c6b4;--anatomy-lo:#6c9589;--anatomy-faint:#466b69;--anatomy-lit:#d4f25d;--anatomy-lit-top:#e7f8a2;--anatomy-lit-shade:#94bb55;--anatomy-dot:#e0f1a6}
body:has(.oma-page[data-variant="vault"]){background:#edf0eb}
.oma-page[data-variant="vault"] .oma-top{background:#2e4045;color:#e4efdb;padding:11px 15px;border-left:6px solid #c7e76a}
.oma-page[data-variant="vault"] .oma-head{display:flex;align-items:flex-start;flex-direction:column;margin:23px 0 20px;padding-left:18px;border-left:3px solid #799c76}
.oma-page[data-variant="vault"] .oma-eyebrow{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:#5d7950}
.oma-page[data-variant="vault"] .oma-head h1{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:#253c3b;font-size:clamp(27px,3.8vw,43px);letter-spacing:-.06em}
.oma-page[data-variant="vault"] .oma-head p{color:#4d665c}
.oma-page[data-variant="vault"] .iso-plate{border:8px solid #35484e!important;border-radius:4px!important;background:#1f323b!important;box-shadow:0 18px 0 #bac9bd,0 26px 45px #31483f2c!important}
.oma-page[data-variant="vault"] .iso-plate-corners{color:#e6f2de}
.oma-page[data-variant="vault"] [data-part="vault-safe"] .iso-solid>.iso-top{fill:#789880}
.oma-page[data-variant="vault"] [data-part="secret"] .iso-solid>.iso-top,.oma-page[data-variant="vault"] [data-part="stamp"] .iso-solid>.iso-top{fill:#e5f78f}
.oma-page[data-variant="vault"] [data-part="request"] .iso-solid>.iso-top{fill:#c1d0b4}
.oma-page[data-variant="vault"] .oma-parts{background:#e0e8dc;border:1px solid #b8c9ae;border-radius:4px}
.oma-page[data-variant="vault"] .oma-parts-heading h2{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:#294239}
.oma-page[data-variant="vault"] .oma-parts-grid button{border-radius:3px;background:#f7faf3;border-color:#b4c6ad;color:#30443c}
.oma-page[data-variant="vault"] .oma-parts-grid button[aria-pressed="true"]{border-color:#657f48;background:#e7f2cb}
.oma-page[data-variant="vault"] .oma-part-detail{border-color:#719456;background:#f7faf3}
.oma-page[data-variant="vault"] .oma-dashboard{background:#e5ece3;border:1px solid #bdcdb9;border-radius:4px;padding:18px;margin-top:20px}
.oma-page[data-variant="vault"] .oma-phase{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:#2d5145;font-size:19px}
.oma-page[data-variant="vault"] .oma-lesson>div{border-radius:3px;border-color:#bdcdb9;background:#f7faf3}
.oma-page[data-variant="vault"] .oma-lesson>div:first-child{border-left-color:#9eb94c}
.oma-page[data-variant="vault"] .oma-metric{color:#4a6b55}
.oma-page[data-variant="vault"] .oma-controls button,.oma-page[data-variant="vault"] .oma-steps button{border-radius:3px;border-color:#9bb198;background:#f7faf3;color:#315543}
.oma-page[data-variant="vault"] .oma-steps button[data-active="true"]{background:#304a3e;border-color:#304a3e;color:#e9f8c5;box-shadow:none}
.oma-page[data-variant="vault"] .oma-range{accent-color:#6c8c4f}
/* 03: modular design bench. Bright violet grid, detachable strategy cassettes. */
.oma-page[data-variant="harness"]{--part-glow:#a281f0;--anatomy-paper:#f1f0fb;--anatomy-card:#faf9ff;--anatomy-text:#655c7c;--anatomy-strong:#30265a;--anatomy-top:#d9d4f3;--anatomy-face:#a49bcc;--anatomy-shade-0:#65558e;--anatomy-shade-1:#8c7aaf;--anatomy-shade-2:#aca0ce;--anatomy-shade-3:#cfc6e5;--anatomy-hi:#342761;--anatomy-mid:#7b6b9f;--anatomy-lo:#aba2c4;--anatomy-faint:#d4cfdf;--anatomy-lit:#6847c1;--anatomy-lit-top:#e7d9ff;--anatomy-lit-shade:#a98cdf;--anatomy-dot:#544483}
body:has(.oma-page[data-variant="harness"]){background:#f0eff8}
.oma-page[data-variant="harness"] .oma-top{color:#6d5a9d;border-bottom:4px solid #9b80d2;padding-bottom:10px}
.oma-page[data-variant="harness"] .oma-head{position:relative;background:#fff;border-left:8px solid #8262c5;padding:21px 26px;margin:23px 0;box-shadow:7px 7px 0 #d8d1ef}
.oma-page[data-variant="harness"] .oma-eyebrow{color:#7558b7}
.oma-page[data-variant="harness"] .oma-head h1{color:#302254}
.oma-page[data-variant="harness"] .oma-head p{color:#60587b}
.oma-page[data-variant="harness"] .iso-plate{border:1px solid #bcb4d5!important;border-radius:18px!important;background:linear-gradient(90deg,#b1a5d31c 1px,transparent 1px),linear-gradient(#b1a5d31c 1px,transparent 1px),#f9f8ff!important;background-size:24px 24px!important;box-shadow:0 18px 40px #60508323!important}
.oma-page[data-variant="harness"] [data-part="research-cassette"] .iso-solid>.iso-top{fill:#d9b5ff}
.oma-page[data-variant="harness"] [data-part="coding-cassette"] .iso-solid>.iso-top{fill:#a3c8ee}
.oma-page[data-variant="harness"] [data-part="harness-socket"] .iso-solid>.iso-top{fill:#c4b6e8}
.oma-page[data-variant="harness"] .oma-mode{padding:11px 15px;background:#e4def3;border-radius:12px;color:#534378}
.oma-page[data-variant="harness"] .oma-mode button[aria-pressed="true"]{background:#6547ad;border-color:#6547ad}
.oma-page[data-variant="harness"] .oma-parts{background:#eae5f5;border-color:#c9bce4;border-radius:16px}
.oma-page[data-variant="harness"] .oma-parts-heading h2{color:#49347c}
.oma-page[data-variant="harness"] .oma-parts-grid button{border-color:#c9bce4;border-radius:10px;background:#fbfaff;color:#49387b}
.oma-page[data-variant="harness"] .oma-parts-grid button[aria-pressed="true"]{border-color:#7452b9;background:#e5d6ff}
.oma-page[data-variant="harness"] .oma-part-detail{border-color:#8060bd;background:#fbfaff}
.oma-page[data-variant="harness"] .oma-dashboard{background:#fff;border:1px solid #d7c9ed;border-radius:16px;padding:18px;margin-top:20px}
.oma-page[data-variant="harness"] .oma-phase{color:#4f3688}
.oma-page[data-variant="harness"] .oma-lesson>div{background:#fbfaff;border-color:#e0d7ef}
.oma-page[data-variant="harness"] .oma-lesson>div:first-child{border-left-color:#8d6ac7}
.oma-page[data-variant="harness"] .oma-metric{color:#695292}
.oma-page[data-variant="harness"] .oma-controls button,.oma-page[data-variant="harness"] .oma-steps button{border-color:#c7b7e4;color:#5a438a;background:#fbfaff}
.oma-page[data-variant="harness"] .oma-steps button[data-active="true"]{background:#6547ad;border-color:#6547ad;color:#fff;box-shadow:0 4px 10px #6547ad33}
.oma-page[data-variant="harness"] .oma-range{accent-color:#7452b9}
/* 04: a warm, open industrial press with a typeset factory ledger. */
.oma-page[data-variant="press"]{--part-glow:#c56637;--anatomy-paper:#f5efe5;--anatomy-card:#f7f0e7;--anatomy-top:#f3d9b7;--anatomy-face:#ce9876;--anatomy-shade-0:#865b4b;--anatomy-shade-1:#a7735d;--anatomy-shade-2:#c99476;--anatomy-shade-3:#e2b68f;--anatomy-hi:#593629;--anatomy-mid:#986d57;--anatomy-lo:#c6a285;--anatomy-faint:#deccb7;--anatomy-lit:#ab4629;--anatomy-lit-top:#f9dfb4;--anatomy-lit-shade:#cc7549;--anatomy-dot:#744435}
body:has(.oma-page[data-variant="press"]){background:#f6f0e7}
.oma-page[data-variant="press"] .oma-top{border-bottom:2px solid #bd7d59;padding-bottom:13px;color:#754d3e}
.oma-page[data-variant="press"] .oma-head{grid-template-columns:minmax(0,1fr) minmax(0,1fr);align-items:end;gap:7px 40px;margin-bottom:27px}
.oma-page[data-variant="press"] .oma-head .oma-eyebrow{grid-column:1/-1;color:#a64e2c}
.oma-page[data-variant="press"] .oma-head h1{font-family:Georgia,"Songti SC",serif;font-size:clamp(34px,4.5vw,54px);color:#513224;letter-spacing:-.025em}
.oma-page[data-variant="press"] .oma-head p{font-family:Georgia,"Songti SC",serif;color:#735a4c;border-left:2px solid #cda783;padding-left:18px}
.oma-page[data-variant="press"] .iso-plate{border:2px solid #9d765a!important;border-radius:2px!important;background:#f4e8d8!important;box-shadow:12px 15px 0 #d6c0a8!important}
.oma-page[data-variant="press"] .oma-dashboard{grid-template-columns:minmax(0,1fr) 225px;border-top:4px double #9d765a;margin-top:22px}
.oma-page[data-variant="press"] .oma-phase{font-family:Georgia,"Songti SC",serif;font-size:27px;color:#693d2d}
.oma-page[data-variant="press"] .oma-lesson>div{border:0;border-top:2px solid #be9876;border-radius:0;background:#f9f2e9;padding:13px}
.oma-page[data-variant="press"] .oma-lesson>div:first-child{border-left:0;border-top-color:#b9582f}
.oma-page[data-variant="press"] .oma-lesson small{color:#9f542f}
.oma-page[data-variant="press"] .oma-metric{color:#803f2e}
.oma-page[data-variant="press"] .oma-controls{display:grid;grid-template-columns:1fr 1fr;align-self:start}
.oma-page[data-variant="press"] .oma-controls button,.oma-page[data-variant="press"] .oma-steps button{border-radius:2px;border-color:#ad8b73;color:#633d2e;background:#f9f2e9}
.oma-page[data-variant="press"] .oma-controls button:hover,.oma-page[data-variant="press"] .oma-steps button:hover{background:#edd4bb}
.oma-page[data-variant="press"] .oma-steps button[data-active="true"]{background:#a54e30;border-color:#a54e30;color:#fff;box-shadow:none}
.oma-page[data-variant="press"] .oma-range{accent-color:#a54e30}
.oma-page[data-variant="press"] .oma-note{border-color:#ccb099;color:#755647}
.oma-page[data-variant="press"] .oma-parts{border-color:#d2ae8f;border-radius:2px;background:#f5e7d8}
.oma-page[data-variant="press"] .oma-parts-heading h2{font-family:Georgia,"Songti SC",serif;color:#633b2c}
.oma-page[data-variant="press"] .oma-parts-grid button{border-color:#c9a989;border-radius:2px;background:#fcf6ed;color:#633b2c}
.oma-page[data-variant="press"] .oma-parts-grid button span{color:#876c5c}
.oma-page[data-variant="press"] .oma-parts-grid button[aria-pressed="true"]{border-color:#a64e2c;background:#f5d8b9}
.oma-page[data-variant="press"] .oma-part-detail{border-color:#a64e2c;background:#fcf6ed}
.oma-page[data-variant="press"] [data-part="old-ticket"] .iso-solid>.iso-top{fill:#e9c77d}
.oma-page[data-variant="press"] [data-part="new-ticket"] .iso-solid>.iso-top{fill:#ec8e5c}
.oma-page[data-variant="press"] [data-part="die-v2"] .iso-solid>.iso-top{fill:#f1b883}
/* 05: an icy isolation chamber, with a luminous viewport inside a light page. */
.oma-page[data-variant="lab"]{--part-glow:#77f5d7;--anatomy-paper:#244657;--anatomy-card:#132a38;--anatomy-text:#9cc1ca;--anatomy-strong:#e4f6f7;--anatomy-muted:#75a3b0;--anatomy-top:#b5d5df;--anatomy-face:#587d91;--anatomy-shade-0:#214b60;--anatomy-shade-1:#32647a;--anatomy-shade-2:#4c8297;--anatomy-shade-3:#73a7b7;--anatomy-hi:#e5f8f7;--anatomy-mid:#89bec8;--anatomy-lo:#548b9d;--anatomy-faint:#386174;--anatomy-lit:#7fe6d9;--anatomy-lit-top:#c7faf0;--anatomy-lit-shade:#44a99f;--anatomy-dot:#b6e7df}
body:has(.oma-page[data-variant="lab"]){background:#ecf4f5}
.oma-page[data-variant="lab"] .oma-top{color:#4b7281;border-left:5px solid #2f91a8;padding-left:13px}
.oma-page[data-variant="lab"] .oma-head{margin:28px 0}
.oma-page[data-variant="lab"] .oma-eyebrow{color:#167d94}
.oma-page[data-variant="lab"] .oma-head h1{color:#0b3446;letter-spacing:-.055em}
.oma-page[data-variant="lab"] .oma-head p{color:#476878}
.oma-page[data-variant="lab"] .iso-plate{border:10px solid #193849!important;border-radius:28px!important;background:#102b3b!important;box-shadow:0 22px 0 #c2d8df,0 32px 55px #274c5d3a!important}
.oma-page[data-variant="lab"] .iso-plate-corners{color:#d7edf0}
.oma-page[data-variant="lab"] [data-part="hood"]{opacity:.62}
.oma-page[data-variant="lab"] [data-part="environment-cartridge"] .iso-solid>.iso-top{fill:#a3efd5}
.oma-page[data-variant="lab"] [data-part="tool-head"] .iso-solid>.iso-top{fill:#e8ba74}
.oma-page[data-variant="lab"] [data-part="tool-request"] .iso-solid>.iso-top{fill:#e4af71}
.oma-page[data-variant="lab"] .oma-dashboard{margin-top:26px;grid-template-columns:minmax(0,1fr) minmax(220px,.42fr);background:#dcebef;border:1px solid #b4d1d9;border-radius:14px;padding:20px}
.oma-page[data-variant="lab"] .oma-phase{color:#0d4557}
.oma-page[data-variant="lab"] .oma-lesson>div{background:#f5fbfb;border-color:#a8cdd3;border-radius:4px}
.oma-page[data-variant="lab"] .oma-lesson>div:first-child{border-left-color:#48a6a6}
.oma-page[data-variant="lab"] .oma-lesson small{color:#28788c}
.oma-page[data-variant="lab"] .oma-metric{color:#13667b}
.oma-page[data-variant="lab"] .oma-controls{flex-direction:column;align-items:stretch}
.oma-page[data-variant="lab"] .oma-controls button{border-radius:100px;border-color:#9fc7d0;color:#155063;background:#fff}
.oma-page[data-variant="lab"] .oma-controls button:hover{background:#c8eaee}
.oma-page[data-variant="lab"] .oma-steps{grid-template-columns:repeat(5,minmax(0,1fr))}
.oma-page[data-variant="lab"] .oma-steps button{border-radius:100px;border-color:#a5c6ce;background:#f4fbfb;color:#1c5969}
.oma-page[data-variant="lab"] .oma-steps button[data-active="true"]{background:#176c82;border-color:#176c82;color:#fff;box-shadow:0 4px 14px #176c8238}
.oma-page[data-variant="lab"] .oma-range{accent-color:#187d92}
.oma-page[data-variant="lab"] .oma-note{color:#557783}
.oma-page[data-variant="lab"] .oma-parts{background:#e0eff2;border-color:#9ec6d0;border-radius:18px}
.oma-page[data-variant="lab"] .oma-parts-heading h2{color:#0f485b}
.oma-page[data-variant="lab"] .oma-parts-grid button{border-color:#abcbd1;border-radius:14px;background:#f7fcfc}
.oma-page[data-variant="lab"] .oma-parts-grid button[aria-pressed="true"]{border-color:#157c90;background:#c8e9e8}
.oma-page[data-variant="lab"] .oma-part-detail{border-color:#147d90;background:#f7fcfc}
@media(max-width:700px){.oma-page[data-variant="recorder"] .oma-head{grid-template-columns:1fr}.oma-page[data-variant="recorder"] .oma-head p{border-top:0;padding-top:0}.oma-page[data-variant="harness"] .oma-head{padding:16px 18px}.oma-page[data-variant="vault"] .iso-plate{border-width:5px!important}.oma-page[data-variant="press"] .oma-head{grid-template-columns:1fr}.oma-page[data-variant="press"] .oma-head p{border-left:0;padding-left:0}.oma-page[data-variant="press"] .oma-dashboard,.oma-page[data-variant="lab"] .oma-dashboard{grid-template-columns:1fr}.oma-page[data-variant="press"] .oma-controls{display:flex}.oma-page[data-variant="lab"] .oma-controls{flex-direction:row}.oma-page[data-variant="lab"] .oma-steps{grid-template-columns:repeat(2,minmax(0,1fr))}.oma-page[data-variant="lab"] .iso-plate{border-width:6px!important;border-radius:16px!important}}
@media(max-width:700px){.oma-top{font-size:10px;align-items:flex-start}.oma-top nav{justify-content:flex-end;gap:8px}.oma-back{font-size:11px}.oma-dashboard{grid-template-columns:1fr}.oma-controls{justify-content:flex-start}.oma-metric{white-space:normal}.oma-lesson{grid-template-columns:1fr}.oma-lesson>div{min-height:0}.oma-steps{grid-template-columns:repeat(3,minmax(0,1fr))}.iso-plate-corner[data-corner="hint"]{display:none}.iso-stage{overflow:hidden}.iso-svg{width:108%;max-width:none;margin-left:-4%}.oma-parts{padding:14px}.oma-parts-heading{display:block}.oma-parts-heading p{margin-top:5px}.oma-parts-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.oma-part-detail{grid-template-columns:1fr}.oma-part-detail small{grid-row:auto}}
/* Thumbnail mode must win over each machine's full-page variant styles. */
.oma-preview .oma-page :is(.oma-top,.oma-head,.oma-mode,.oma-parts,.oma-dashboard,.oma-note,.oma-return,.iso-plate-corners){display:none!important}
.oma-preview .oma-page .iso-plate{padding:4px!important;border:0!important;border-radius:0!important;box-shadow:none!important}
.oma-preview .oma-page .iso-svg{width:100%;max-height:none;margin:0}
`;

const live = `
const P=__P__;
const ID=__ID__;
const UI=__UI__;
const COMPONENTS=__COMPONENTS__;
const PHASES=__PHASES__;
const ACTIONS=__ACTIONS__;
const EXPLAIN=__EXPLAIN__;
const METRICS=__METRICS__;
const root=document.querySelector('.oma-page');
if(new URLSearchParams(location.search).get('preview')==='1')document.documentElement.classList.add('oma-preview');
const stage=root.querySelector('.iso-stage');
const svg=stage.querySelector('svg');
const slider=root.querySelector('.oma-range');
const playButton=root.querySelector('[data-control="play"]');
const phaseLabel=root.querySelector('[data-phase]');
const actionLabel=root.querySelector('[data-action]');
const explainLabel=root.querySelector('[data-explain]');
const metricLabel=root.querySelector('[data-metric]');
const corner=root.querySelector('[data-readout]');
const status=root.querySelector('[data-status]');
const componentName=root.querySelector('[data-component-name]');
const componentDetail=root.querySelector('[data-component-detail]');
const componentPanel=root.querySelector('.oma-part-detail');
const still=matchMedia('(prefers-reduced-motion: reduce)');
const N=PHASES.length;
const part=name=>svg.querySelector('[data-part="'+name+'"]');
const componentByTarget=new Map(COMPONENTS.flatMap(item=>item.targets.map(target=>[target,item])));
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const smooth=(a,b,x)=>{const t=clamp((x-a)/(b-a),0,1);return t*t*(3-2*t)};
let p=0,target=0,playing=!still.matches,visible=true,last=0,frame=0,clock=0;
let mode='research';
function metricAt(i){return ID==='harness-bench' ? METRICS[mode][i] : METRICS[i]}
function opacity(name,value){const el=part(name);if(el)el.style.opacity=String(clamp(value,0,1))}
function move(name,xyz){const el=part(name);if(el)el.setAttribute('transform',translateAlong(P,xyz))}
function selectComponent(item,fromFigure=false){
 playing=false;playButton.textContent=UI.resume;
 componentName.textContent=item.name;componentDetail.textContent=item.detail;
 root.querySelectorAll('[data-component-id]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.componentId===item.id)));
 svg.querySelectorAll('.oma-part-selected').forEach(el=>el.classList.remove('oma-part-selected'));
 item.targets.forEach(target=>{const el=part(target);if(el)el.classList.add('oma-part-selected')});
 if(fromFigure)componentPanel.scrollIntoView({behavior:still.matches?'auto':'smooth',block:'nearest'});
}
COMPONENTS.forEach(item=>item.targets.forEach(target=>{const el=part(target);if(el)el.classList.add('oma-part-clickable')}));
function turnSpool(side,cx,cy,angle){
  svg.querySelectorAll('[data-spool-dot="'+side+'"]').forEach(el=>{
    const a=angle+Number(el.dataset.dotIndex)*Math.PI/2;
    const q=iso([cx+Math.cos(a)*22*.53,cy+Math.sin(a)*22*.53,24.2],P);
    el.setAttribute('cx',q[0].toFixed(2));el.setAttribute('cy',q[1].toFixed(2));
  });
}
function showState(){
 const i=Math.min(N-1,Math.floor(p*(N-1)+.00001));
 phaseLabel.textContent=PHASES[i];actionLabel.textContent=ACTIONS[i];explainLabel.textContent=EXPLAIN[i];
 const metric=metricAt(i);metricLabel.textContent=metric;corner.textContent=metric;
 slider.value=String(Math.round(p*100));
 stage.dataset.phase=String(i);
 root.querySelectorAll('[data-step]').forEach((button,n)=>button.dataset.active=String(n===i));
 if(ID==='session-recorder'){
   const paths=[[.04,.19,60],[.22,.39,98],[.43,.6,136],[.82,.98,174]];
   paths.forEach(([a,b,dx],n)=>{const q=smooth(a,b,p);move('event-'+(n+1),[dx*q,0,0]);opacity('event-'+(n+1),smooth(a,a+.035,p))});
   const fall=smooth(.51,.6,p),release=smooth(.66,.78,p);
   move('fault-plunger',[0,0,-24*fall*(1-release)]);
   move('write-head',[0,0,27*fall]);
   move('read-head',[0,0,32*(1-smooth(.82,.98,p))]);
   opacity('read-head',smooth(.79,.85,p));
   opacity('fault',smooth(.52,.6,p)*(1-smooth(.72,.8,p)));
   opacity('recovered',smooth(.88,1,p));
   opacity('display-user',smooth(.13,.2,p));
   opacity('display-tool',smooth(.32,.4,p));
   opacity('display-recovery',smooth(.86,1,p));
   turnSpool('left',-111,-15,p*265*Math.PI/180);
   turnSpool('right',102,-15,-p*265*Math.PI/180);
 }
 if(ID==='vault-proxy'){
   const toGate=smooth(.04,.22,p),toStamp=smooth(.42,.62,p),toService=smooth(.75,.85,p);
   move('request',[102*toGate+49*toStamp+56*toService,0,0]);opacity('request',1-smooth(.85,.93,p));
   const raised=smooth(.3,.45,p)*(1-smooth(.73,.85,p));
   move('proxy-gate',[0,0,32*raised]);
   const press=smooth(.63,.72,p)*(1-smooth(.74,.82,p));
   move('stamp',[0,0,25*(1-press)]);opacity('stamp',smooth(.54,.6,p));
   const returned=smooth(.82,1,p);
   move('response',[-202*returned,0,0]);opacity('response',smooth(.8,.84,p));
   const secret=part('secret');if(secret)secret.style.opacity=String(.45+.55*smooth(.3,.53,p));
 }
 if(ID==='harness-bench'){
   const install=smooth(.18,.5,p),lift=32*Math.sin(Math.PI*install);
   move('research-cassette',mode==='research'?[18*install,51*install,19*install+lift]:[0,0,0]);
   move('coding-cassette',mode==='coding'?[-23*install,51*install,19*install+lift]:[0,0,0]);
   opacity('research-cassette',mode==='research'?1:.45);
   opacity('coding-cassette',mode==='coding'?1:.45);
   const feed=smooth(.56,.75,p);
   move('session',[94*feed,0,22*feed]);opacity('session',smooth(.55,.6,p));
   const tool=smooth(.77,.95,p);
   move('tool-carriage',[mode==='research'?-18*tool:30*tool,0,-7*tool]);
   opacity('result-card',smooth(.87,1,p));move('result-card',[18*smooth(.87,1,p),0,0]);
   opacity('research-tool',mode==='research'?smooth(.8,.96,p):0);
   opacity('coding-tool',mode==='coding'?smooth(.8,.96,p):0);
   root.dataset.mode=mode;
 }
 if(ID==='version-press'){
   const old=smooth(.04,.25,p);
   move('old-ticket',[220*old,0,0]);
   const install=smooth(.28,.51,p),strike=smooth(.67,.75,p)*(1-smooth(.77,.87,p));
   move('die-v2',[-82*install,63*install,-16*strike]);
   move('press-head',[0,0,-16*strike]);
   const entry=smooth(.52,.67,p),exit=smooth(.80,1,p);
   move('new-ticket',[137*entry+83*exit,0,0]);
   opacity('new-ticket',smooth(.48,.55,p));
   opacity('new-stamp',smooth(.68,.75,p));
   opacity('publish-light',smooth(.42,.52,p));
 }
 if(ID==='sandbox-lab'){
   const call=smooth(.28,.51,p),ready=smooth(.53,.76,p),execute=smooth(.78,.98,p);
   move('tool-request',[100*call,0,0]);
   opacity('tool-request',smooth(.22,.3,p));
   move('hood',[0,0,55*(1-ready)]);
   move('environment-cartridge',[91*ready,0,0]);
   opacity('ready-ring',smooth(.66,.79,p));
   move('tool-head',[-95*execute,44*execute,0]);
   opacity('tool-result',smooth(.84,.93,p));
   move('tool-result',[70*smooth(.86,1,p),0,0]);
 }
}
function announce(){const i=Math.min(N-1,Math.round(target*(N-1)));status.textContent=PHASES[i]+UI.separator+ACTIONS[i]+UI.separator+EXPLAIN[i]}
function setTarget(v){target=clamp(v,0,1);playing=false;playButton.textContent=UI.resume;announce();run()}
function tick(now){
 const dt=last?Math.min((now-last)/1000,1/30):1/60;last=now;
 if(playing){clock+=dt;const lead=.65,beat=2.4,travel=1.25,end=lead+(N-1)*beat+1.4;if(clock>=end){clock=0;p=0}const elapsed=Math.max(0,clock-lead);const segment=Math.min(N-2,Math.floor(elapsed/beat));target=(segment+smooth(0,travel,elapsed-segment*beat))/(N-1)}
 p=still.matches?target:p+(target-p)*(1-Math.exp(-dt/.2));
 if(Math.abs(target-p)<.0005)p=target;
 showState();
 frame=visible&&(playing||Math.abs(target-p)>.0005)?requestAnimationFrame(tick):0;
}
function run(){if(visible&&!frame){last=0;frame=requestAnimationFrame(tick)}}
new IntersectionObserver(es=>{visible=es[es.length-1].isIntersecting;if(visible)run()},{rootMargin:'120px 0px'}).observe(stage);
slider.addEventListener('input',()=>setTarget(Number(slider.value)/100));
root.querySelectorAll('[data-step]').forEach(button=>button.addEventListener('click',()=>setTarget(Number(button.dataset.step)/(N-1))));
root.querySelectorAll('[data-component-id]').forEach(button=>button.addEventListener('click',()=>selectComponent(COMPONENTS.find(item=>item.id===button.dataset.componentId))));
stage.addEventListener('click',event=>{
 let node=event.target;
 while(node&&node!==svg){if(node.dataset?.part&&componentByTarget.has(node.dataset.part)){selectComponent(componentByTarget.get(node.dataset.part),true);return}node=node.parentElement}
});
root.querySelector('[data-control="prev"]').addEventListener('click',()=>setTarget((Math.round(target*(N-1))-1)/(N-1)));
root.querySelector('[data-control="next"]').addEventListener('click',()=>setTarget((Math.round(target*(N-1))+1)/(N-1)));
playButton.addEventListener('click',()=>{playing=!playing;if(playing)clock=.65+target*(N-1)*2.4;playButton.textContent=playing?UI.pause:UI.resume;run()});
root.querySelector('[data-control="replay"]').addEventListener('click',()=>{p=0;target=0;clock=0;playing=!still.matches;playButton.textContent=playing?UI.pause:UI.resume;showState();announce();run()});
stage.addEventListener('keydown',e=>{
 if(e.key==='ArrowRight'||e.key==='ArrowUp')setTarget((Math.round(target*(N-1))+1)/(N-1));
 else if(e.key==='ArrowLeft'||e.key==='ArrowDown')setTarget((Math.round(target*(N-1))-1)/(N-1));
 else if(e.key==='Home')setTarget(0);else if(e.key==='End')setTarget(1);
 else if(e.key===' '){playing=!playing;if(playing)clock=.65+target*(N-1)*2.4;playButton.textContent=playing?UI.pause:UI.resume;run()}
 else if(e.key.toLowerCase()==='r'){p=0;target=0;clock=0;playing=!still.matches;playButton.textContent=playing?UI.pause:UI.resume;showState();announce();run()}
 else return;e.preventDefault();
});
root.querySelectorAll('[data-mode]').forEach(button=>button.addEventListener('click',()=>{
 mode=button.dataset.mode;root.querySelectorAll('[data-mode]').forEach(b=>b.setAttribute('aria-pressed',String(b===button)));
 p=0;setTarget(0);showState();
}));
still.addEventListener('change',()=>{playButton.hidden=still.matches;if(still.matches){playing=false;playButton.textContent=UI.resume;p=target;showState()}run()});
playButton.hidden=still.matches;playButton.textContent=playing?UI.pause:UI.resume;
showState();if(playing)run();
`;

function page(spec, lang) {
  const ui = interfaceCopy[lang];
  const galleryHref = GALLERY_CONTEXT === 'standalone' ? `../index.html#${lang}` : `../../showcases/mechanisms/${lang === 'zh' ? 'zh/' : ''}`;
  const components = componentCopy[lang][spec.id];
  const note = lang === 'en' ? spec.note : spec.id === 'vault-proxy' ? '此图仅演示 Vault 代理转发的 HTTP/MCP 凭据路径。' : spec.id === 'session-recorder' ? '这里展示默认会话的恢复语义：中断后回到 idle，下一条用户消息触发新运行实例。' : spec.id === 'version-press' ? 'Agent 发布更新会创建新版本；每个会话始终保留创建时绑定的具体版本与配置快照。' : spec.id === 'sandbox-lab' ? '此图演示需要沙箱执行的工具按需启用。Agent 限定可调用的工具，Environment 配置其运行环境。' : '策略在创建新会话前选择；已创建的会话保留其配置快照。';
  const machine = lang === 'en' ? spec.machine.replace(/(<svg[^>]*aria-label=")[^"]+("[\s\S]*?>)/, `$1${spec.svgLabel}$2`) : spec.machine;
  const mode = spec.id === 'harness-bench' ? `<div class="oma-mode" role="group" aria-label="${ui.strategyGroup}"><span>${ui.strategy}</span><button type="button" data-mode="research" aria-pressed="true">${ui.research}</button><button type="button" data-mode="coding" aria-pressed="false">${ui.coding}</button></div>` : '';
  const componentPanel = `<section class="oma-parts" aria-labelledby="oma-parts-heading"><div class="oma-parts-heading"><h2 id="oma-parts-heading">${ui.partsTitle}</h2><p>${ui.partsIntro}</p></div><div class="oma-part-detail" aria-live="polite"><small>${ui.partLabel}</small><strong data-component-name>${ui.partPrompt}</strong><p data-component-detail>${ui.partPromptDetail}</p></div><div class="oma-parts-grid">${components.map(item=>`<button type="button" data-component-id="${item.id}" aria-pressed="false"><strong>${item.name}</strong><span>${item.role}</span></button>`).join('')}</div></section>`;
  const body = `<div class="oma-page" data-variant="${spec.variant || 'classic'}"><div class="oma-top"><span>OMA / MECHANISM SERIES</span><nav aria-label="${ui.back}"><a class="oma-back" href="${galleryHref}">${ui.back}</a><span>${spec.number} / 05</span></nav></div><header class="oma-head"><span class="oma-eyebrow">${spec.eyebrow}</span><h1>${spec.title}</h1><p>${spec.summary}</p></header>`+
    k.plateHtml({ fig: `OMA ${spec.number}`, title: spec.title, hint: lang==='zh'?'点零件看作用 · 阶段按钮切换 · 空格暂停 · R 重播':'Click a part for its role · Step buttons · Space pause · R replay', readout: spec.metric(0,'research'),
      body: `<div class="iso-stage" tabindex="0" role="group" aria-label="${spec.title}: ${ui.stageHelp}">${machine}</div>` })+
    componentPanel+mode+`<div class="oma-dashboard"><div><div class="oma-phase" data-phase>${spec.phases[0]}</div><div class="oma-lesson"><div><small>${ui.action}</small><strong data-action>${spec.actions[0]}</strong></div><div><small>${ui.meaning}</small><strong data-explain>${spec.explanations[0]}</strong></div></div><div class="oma-metric" data-metric>${spec.metric(0,'research')}</div></div><div class="oma-controls"><button type="button" data-control="prev" aria-label="${ui.prev}">${ui.prev}</button><button type="button" data-control="play">${ui.pause}</button><button type="button" data-control="next" aria-label="${ui.next}">${ui.next}</button><button type="button" data-control="replay">${ui.replay}</button></div><div class="oma-scrub"><input class="oma-range" type="range" min="0" max="100" value="0" aria-label="${ui.progress}"><div class="oma-steps">${spec.phases.map((s,i)=>`<button type="button" data-step="${i}">${String(i+1).padStart(2,'0')} ${s}</button>`).join('')}</div></div></div><p class="oma-note">${note}</p><p class="oma-return"><a class="oma-back" href="${galleryHref}">${ui.back}</a></p><span class="oma-sr" data-status role="status" aria-live="polite"></span></div>`;
  const metrics = spec.id === 'harness-bench' ? {
    research: spec.phases.map((_,i)=>spec.metric(i,'research')),
    coding: spec.phases.map((_,i)=>spec.metric(i,'coding')),
  } : spec.phases.map((_,i)=>spec.metric(i));
  const script = kitScript()+live.replace('__P__',JSON.stringify(spec.projection || P)).replace('__ID__',JSON.stringify(spec.id)).replace('__UI__',JSON.stringify(ui)).replace('__COMPONENTS__',JSON.stringify(components)).replace('__PHASES__',JSON.stringify(spec.phases)).replace('__ACTIONS__',JSON.stringify(spec.actions)).replace('__EXPLAIN__',JSON.stringify(spec.explanations)).replace('__METRICS__',JSON.stringify(metrics));
  let html = k.pageHtml({ title: `${spec.title} · OMA`, theme:'light', width:1100, body:`<style>${css}</style>${body}`, script });
  if (lang === 'zh') html=html.replace('<html lang="en">','<html lang="zh-CN">');
  html=html.replace('</head>', '<style>.oma-sr{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}</style></head>');
  return html;
}

for (const [lang, collection] of [['zh', pages], ['en', pagesEn]]) {
  const directory = join(HERE, lang);
  mkdirSync(directory, { recursive: true });
  for (const spec of collection) {
    const html=page(spec, lang);
    const dest=join(directory,`${spec.id}.html`);
    writeFileSync(dest,html);
    console.log('wrote', lang, spec.id+'.html',Math.round(html.length/1024)+' KB');
  }
}
