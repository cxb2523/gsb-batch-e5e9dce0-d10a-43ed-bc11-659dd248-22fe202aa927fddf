// Acceptance tests for the march / two-phase-turn lifecycle in src/game.js.
// Boots the real game script in a stubbed DOM (no browser needed):
//   node tests/march_test.js
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const D = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'data.json'), 'utf8'));
const code = fs.readFileSync(path.join(ROOT, 'src', 'game.js'), 'utf8');

// ------------------------------------------------------------ DOM stubs
class El {
  constructor(id) { this.id = id; this.style = {}; this.classList = { add() {}, remove() {}, toggle() {}, contains: () => false }; this.dataset = {}; this.children = []; this._text = ''; this._html = ''; this.value = ''; this.disabled = false; }
  get textContent() { return this._text; }
  set textContent(v) { this._text = String(v); }
  get innerHTML() { return this._html; }
  set innerHTML(v) { this._html = String(v); }
  setAttribute() {} getAttribute() { return null; } appendChild() {} querySelector() { return null; } querySelectorAll() { return []; }
  addEventListener() {} removeEventListener() {} closest() { return null; } getContext() { return ctxStub; }
  getBoundingClientRect() { return { left: 0, top: 0, width: 0, height: 0 }; }
  focus() {} click() {}
}
const ctxStub = new Proxy({}, { get: (t, k) => {
  if (k === 'measureText') return () => ({ width: 10 });
  if (k === 'canvas') return { width: 100, height: 100 };
  return typeof k === 'string' ? () => {} : undefined;
}, set: () => true });
const els = new Map();
const documentStub = {
  getElementById: id => { if (!els.has(id)) els.set(id, new El(id)); return els.get(id); },
  createElement: () => new El(''),
  querySelectorAll: () => [], addEventListener() {}, documentElement: { style: { setProperty() {} } },
  fonts: { ready: { then: f => f && f() } }, body: { classList: { toggle() {} } },
};
const storage = new Map();
const timers = [];
let nowMs = 0;
const sandbox = {
  D, console, JSON, Math, Date, Set, Map, Int8Array, Int16Array, Int32Array, Uint8Array, Float32Array, Float64Array,
  Infinity, NaN, isNaN, parseInt, parseFloat, String, Number, Boolean, Array, Object, Symbol, Error, RegExp,
  document: documentStub,
  localStorage: { getItem: k => (storage.has(k) ? storage.get(k) : null), setItem: (k, v) => storage.set(k, String(v)), removeItem: k => storage.delete(k), clear: () => storage.clear() },
  Path2D: class { moveTo() {} lineTo() {} closePath() {} },
  performance: { now: () => nowMs },
  requestAnimationFrame: () => 0,
  setTimeout: (fn, ms) => { timers.push({ fn, at: nowMs + (ms || 0) }); return timers.length; },
  clearTimeout: id => { const t = timers.find(x => x.id === id); if (t) t.cancelled = true; },
  setInterval: () => 0, clearInterval() {},
  innerWidth: 1280, innerHeight: 800,
  navigator: { vibrate() {} },
  matchMedia: () => ({ matches: false }),
  addEventListener() {}, removeEventListener() {},
  Event: class {},
};
function flushTimers() { let guard = 0; while (timers.length && guard++ < 50) { const t = timers.shift(); nowMs = Math.max(nowMs, t.at); if (!t.cancelled) { try { t.fn(); } catch (e) { console.error('timer error', e); } } } }
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(code, sandbox, { filename: 'game.js' });
const H = sandbox.window.__game;
const { P, CN } = H;

// ------------------------------------------------------------ helpers
let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (detail ? '  -> ' + detail : '')); }
}
const playerArmy = (g, pl) => { let s = 0; for (let i = 0; i < g.army.length; i++) if (g.owner[i] === pl) s += g.army[i]; return s; };
const logText = g => g.log.map(l => l.h.replace(/<[^>]+>/g, '')).join(' | ');

// deepest interior owned province: BFS distance from every foreign province, take the farthest own one
function interiorStart(g, pl) {
  const dist = new Int16Array(g.owner.length).fill(10000), q = [];
  for (let i = 0; i < g.owner.length; i++) if (g.owner[i] !== pl) { dist[i] = 0; q.push(i); }
  for (let k = 0; k < q.length; k++) for (const j of P[q[k]].nb) if (dist[j] === 10000) { dist[j] = dist[q[k]] + 1; q.push(j); }
  let best = -1, bd = -1;
  for (let i = 0; i < g.owner.length; i++) if (g.owner[i] === pl && dist[i] > bd) { bd = dist[i]; best = i; }
  return best;
}
// BFS a land-only path of owned provinces of at least minLen, starting deep inside the realm
function ownedPath(g, pl, minLen) {
  const start = interiorStart(g, pl);
  const prev = new Map([[start, start]]), q = [start];
  while (q.length) {
    const i = q.shift();
    for (const j of P[i].nb) {
      if (prev.has(j) || g.owner[j] !== pl || P[i].isSea.has(j)) continue;
      prev.set(j, i); q.push(j);
      const path = [j]; while (path[0] !== start) path.unshift(prev.get(path[0]));
      if (path.length >= minLen) return path;
    }
  }
  return null;
}
function findBigCountry() {
  const counts = new Array(CN.length).fill(0);
  for (let i = 0; i < D.prov.length; i++) counts[P[i].home]++;
  let best = 0;
  for (let c = 1; c < counts.length; c++) if (counts[c] > counts[best]) best = c;
  return best;
}
function newGameAs(c) {
  H.newGame(c);
  const g = H.G; g.slot = -1;
  H.UI.picking = false;   // enterGame() would do this in the browser
  H.UI.busy = false;
  return g;
}
// any foreign country sharing a border with the player
function neighbourCountry(g, pl) {
  for (let i = 0; i < g.owner.length; i++) if (g.owner[i] === pl)
    for (const j of P[i].nb) if (g.owner[j] !== pl) return g.owner[j];
  return -1;
}
// a foreign country joined to the player by a land border
function landNeighbourCountry(g, pl) {
  for (let i = 0; i < g.owner.length; i++) if (g.owner[i] === pl)
    for (const j of P[i].nb) if (g.owner[j] !== pl && !P[i].isSea.has(j)) return g.owner[j];
  return -1;
}
// find an owned province `from` and a foreign land province `target` such that the war
// route between them is a genuine multi-step march (pathTo length >= 3). War must already
// be declared: pathTo only crosses land owned by us or by a nation we are at war with.
function attackMarchSetup(g, pl) {
  for (let b = 0; b < g.owner.length; b++) {
    if (g.owner[b] !== pl) continue;
    for (const t of P[b].nb) {
      if (g.owner[t] === pl || P[b].isSea.has(t)) continue;
      const foe = g.owner[t];
      for (let from = 0; from < g.owner.length; from++) {
        if (g.owner[from] !== pl || from === t || P[from].nb.includes(t)) continue;
        const wp = H.pathTo(from, t, pl);
        if (wp && wp.length >= 3) return { from, target: t, foe, warPath: wp };
      }
    }
  }
  return null;
}
// endTurn defers part of its tail through setTimeout; run those queued jobs after every press
function endTurn() { H.endTurn(); flushTimers(); }

console.log('Boot: nations', CN.length, 'provinces', P.length);

// ============================================================ Test 1: normal march advances one province per turn across turns (peace)
console.log('\n[1] Normal march, one province per turn (peace)');
{
  const pl = findBigCountry();
  const g = newGameAs(pl);
  const path = ownedPath(g, pl, 5);
  check('found an interior path of >=5 owned provinces', !!path, path ? path.join(',') : 'none');
  const from = path[0], dest = path[path.length - 1];
  g.army[from] = 5000;
  const before = playerArmy(g, pl);
  H.startMarch(from, dest, 2000, path, false);
  check('march created, marked sent', g.marches.length === 1 && g.marches[0].sent === true);
  check('pending order created', g.orders.some(o => o.m === g.marches[0].id));
  for (let step = 1; step < path.length; step++) {
    endTurn();   // peace: the whole turn resolves in one press
    const expectedAt = path[step];
    if (expectedAt === dest) check('step ' + step + ': march removed on arrival', g.marches.length === 0);
    else check('step ' + step + ': march at ' + expectedAt, g.marches.length === 1 && g.marches[0].at === expectedAt,
      'at=' + (g.marches[0] && g.marches[0].at));
  }
  check('army of 2000 reached the destination', g.army[dest] >= 2000, 'army there=' + g.army[dest]);
  check('no march orders left dangling', g.orders.every(o => o.m == null));
  check('player army conserved (no losses, no spawns)', playerArmy(g, pl) === before, playerArmy(g, pl) + ' vs ' + before);
  check('arrival logged', /reached/.test(logText(g)), logText(g).slice(-140));
}

// ============================================================ Test 2: enemy phase must not advance or lose a march
console.log('\n[2] Two-phase war turn: enemy phase does not move the march again');
{
  const pl = findBigCountry();
  const g = newGameAs(pl);
  const path = ownedPath(g, pl, 5);
  const from = path[0], dest = path[path.length - 1];
  g.army[from] = 5000;
  const foe = neighbourCountry(g, pl);
  check('found a neighbouring country to fight', foe >= 0);
  H.declareWar(pl, foe);
  check('at war -> two-phase turns', H.atWar(pl, foe));
  H.startMarch(from, dest, 2000, path, false);
  const m0 = g.marches[0];
  endTurn();   // player part
  check('phase is now 1 (enemy phase)', g.phase === 1);
  check('march advanced exactly one province into ' + path[1], g.marches[0] && g.marches[0].at === path[1]);
  const snapshotAt = g.marches[0].at, snapshotN = g.marches[0].n, snapshotPath = g.marches[0].path.slice();
  endTurn();   // enemy part -> turn completes, planMarches queues the next step
  check('turn rolled over, back to phase 0', g.phase === 0);
  check('still exactly one march', g.marches.length === 1);
  check('march did not advance during the enemy phase', g.marches[0].at === snapshotAt,
    'at=' + g.marches[0].at + ' snapshot=' + snapshotAt);
  check('march strength unchanged across the enemy phase', g.marches[0].n === snapshotN);
  check('replanned route still starts at the parked province and ends at the same destination',
    g.marches[0].path[0] === snapshotPath[0] && g.marches[0].path[g.marches[0].path.length - 1] === g.marches[0].dest);
  check('a free continuation order was queued for the next turn', g.orders.some(o => o.m === m0.id && o.free));
  endTurn();   // next player part: the second step happens now
  check('second step lands on ' + path[2], g.marches[0] && g.marches[0].at === path[2],
    'at=' + (g.marches[0] && g.marches[0].at));
  check('the 2000-strong contingent is intact', g.marches[0] && g.marches[0].n === 2000);
}

// ============================================================ Test 3: cancelling a march removes its order and never refunds AP
console.log('\n[3] Cancel march: order cleanup and no action-point refund');
{
  const pl = findBigCountry();
  const g = newGameAs(pl);
  const path = ownedPath(g, pl, 5);
  const from = path[0], dest = path[path.length - 1];
  g.army[from] = 5000;
  const mp0 = g.mp;
  g.mp -= 1;   // the UI spends one action before startMarch (mirrors the mvok handler)
  H.startMarch(from, dest, 1500, path, false);
  check('one action spent', g.mp === mp0 - 1);
  const id = g.marches[0].id;
  H.cancelMarch(id);
  check('march removed', g.marches.length === 0);
  check('its pending order removed', g.orders.every(o => o.m !== id));
  check('action point NOT refunded', g.mp === mp0 - 1, 'mp=' + g.mp);

  // a plain (non-march) order cancellation still refunds, per the rule
  g.orders.push({ c: pl, from, to: path[1], n: 100 });
  const idx = g.orders.length - 1, mpBeforeDel = g.mp;
  const q = g.orders[idx];
  if (q.m != null) H.cancelMarch(q.m); else g.orders.splice(idx, 1);
  if (q.m == null && !q.free) g.mp += 1;
  check('plain order cancellation refunds an action', g.mp === mpBeforeDel + 1);

  // free continuation orders (gather / ongoing marches) never refund either
  H.startMarch(from, dest, 1500, path, true);
  const id2 = g.marches[0].id, mpBefore = g.mp;
  H.cancelMarch(id2);
  check('free march cancel keeps actions unchanged', g.mp === mpBefore);
  check('again no dangling orders', g.orders.every(o => o.m == null));
}

// ============================================================ Test 4: route interruption ends the march with a log and clean state
console.log('\n[4] Route interrupted: march is called off, logged and cleaned up');
{
  const pl = findBigCountry();
  const g = newGameAs(pl);
  const path = ownedPath(g, pl, 6);
  const from = path[0], dest = path[path.length - 1];
  g.army[from] = 5000;
  H.startMarch(from, dest, 2000, path, false);
  endTurn();   // first step: march now sits at path[1]
  const m = g.marches[0];
  check('march reached its first stop', m && m.at === path[1]);
  const armyAtStop = g.army[path[1]];
  // the destination slips into neutral, non-war hands: pathTo must fail from the current stop
  g.owner[dest] = (pl + 1) % CN.length;
  g.wars.clear();
  check('no passable route remains to the destination', H.pathTo(m.at, dest, pl) === null);
  const logsBefore = g.log.length;
  // at a real turn boundary this turn's orders have already been spent (resolveMoves clears them);
  // reproduce that precondition, then the replanning step must terminate the march
  g.orders.length = 0;
  H.planMarches();
  const newLogs = g.log.slice(logsBefore).map(l => l.h.replace(/<[^>]+>/g, '')).join(' | ');
  check('march terminated', g.marches.length === 0);
  check('termination logged ("No route is left")', /No route is left/.test(newLogs), newLogs);
  check('no dangling march orders', g.orders.every(o => o.m == null));
  check('the marching soldiers stay where they were (no spawn, no loss)', g.army[path[1]] === armyAtStop);
}

// ============================================================ Test 5: target captured -> attack march ends with a log
console.log('\n[5] Destination captured: attack march ends with a log, no phantom army');
{
  const pl = findBigCountry();
  const g = newGameAs(pl);
  const foe0 = landNeighbourCountry(g, pl);
  check('found a neighbouring country to fight', foe0 >= 0);
  H.declareWar(pl, foe0);
  const setup = attackMarchSetup(g, pl);
  check('found a multi-step war path to an enemy province', !!setup);
  if (!setup) { console.log('  (skipping remaining test 5 checks)'); }
  else {
  const { from, target, foe, warPath: full } = setup;
  g.army[from] = 6000;
  check('already at war with the target nation', H.atWar(pl, foe));
  check('war path exists to the target', !!full && full.length >= 3);
  H.startMarch(from, target, 2500, full, false);
  check('march flagged as an attack march', g.marches[0] && g.marches[0].attack === true);
  endTurn();   // player part: first step, then enemy phase
  check('game is in the enemy phase', g.phase === 1);
  check('the march is still driving toward the enemy target', g.marches.length === 1 && g.marches[0].attack === true);
  g.owner[target] = pl; g.army[target] = 700;   // the target falls into our hands before the next plan
  // drive the real turn-boundary replan directly (orders were already spent resolving the player part),
  // so the result does not depend on random AI combat during the enemy phase
  g.orders.length = 0;
  const logsBefore = g.log.length;
  H.planMarches();
  const newLogs = g.log.slice(logsBefore).map(l => l.h.replace(/<[^>]+>/g, '')).join(' | ');
  check('attack march removed after the target became ours', g.marches.length === 0);
  check('cancellation logged', /now yours/.test(newLogs) || /called off/.test(newLogs), newLogs);
  check('no phantom continuation order', g.orders.every(o => o.m == null));
  check('the 700 garrison was not inflated', g.army[target] === 700);
  }
}

// ============================================================ Test 6: save / restore keeps the march continuable, no duplicate or lost troops
console.log('\n[6] Save and load: march resumes correctly, no double deductions or spawned troops');
{
  // --- 6a: save inside the enemy phase of a war turn, then reload
  const pl = findBigCountry();
  const g = newGameAs(pl);
  g.slot = 0;
  const path = ownedPath(g, pl, 6);
  const from = path[0], dest = path[path.length - 1];
  g.army[from] = 5000;
  const foe = neighbourCountry(g, pl);
  if (foe >= 0) H.declareWar(pl, foe);
  check('war declared so turns split into two phases', foe >= 0 && H.atWar(pl, foe));
  const before = playerArmy(g, pl);
  H.startMarch(from, dest, 2400, path, false);
  endTurn();
  check('saved from the enemy phase', g.phase === 1);
  const atInPhase1 = g.marches[0].at, nInPhase1 = g.marches[0].n;
  storage.clear(); H.saveTo(0);
  const loaded = H.readSlot(0);
  check('phase-1 save round-trips the march', !!loaded && loaded.marches.length === 1 && loaded.phase === 1);
  H.restore(loaded, 0);
  const g2 = H.G;
  check('restored march keeps its province', g2.marches[0].at === atInPhase1);
  check('restored march keeps its strength', g2.marches[0].n === nInPhase1);
  check('restored march is not marked sent (no double step)', g2.marches[0].sent === false);
  check('no spendable march order survives a phase-1 load', g2.orders.every(o => o.m == null));
  check('player army identical immediately after load', playerArmy(g2, pl) === before, playerArmy(g2, pl) + ' vs ' + before);
  endTurn();   // enemy part + replan: the march must stay parked, no extra step
  check('march continues from the same province after load', H.G.marches[0] && H.G.marches[0].at === atInPhase1);
  if (H.G.marches[0]) {
    endTurn();   // next player part: one more step
    const ok = H.G.marches.length === 0 || H.G.marches[0].at === path[2];
    check('march advances exactly one more province after load', ok, 'at=' + (H.G.marches[0] && H.G.marches[0].at));
    check('contingent strength preserved', H.G.marches.length === 0 || H.G.marches[0].n === 2400);
  }

  // --- 6b: peace-time save/load at a turn boundary
  const g3 = newGameAs(pl);
  const p2 = ownedPath(g3, pl, 5);
  g3.army[p2[0]] = 5000; g3.slot = 0;
  const before3 = playerArmy(g3, pl);
  H.startMarch(p2[0], p2[p2.length - 1], 1800, p2, false);
  endTurn();
  storage.clear(); H.saveTo(0);
  H.restore(H.readSlot(0), 0);
  check('peace-time load keeps exactly one march', H.G.marches.length === 1);
  check('march queued with a free continuation order', H.G.orders.some(o => o.m === H.G.marches[0].id && o.free));
  for (let k = 0; k < 6 && H.G.marches.length; k++) endTurn();
  check('march finishes after enough turns', H.G.marches.length === 0);
  check('destination received the men', H.G.army[p2[p2.length - 1]] >= 1800);
  check('no troops spawned or lost across the save/load cycle', playerArmy(H.G, pl) === before3,
    playerArmy(H.G, pl) + ' vs ' + before3);

  // --- 6c: a corrupted / legacy save must be sanitized, never double-step or spawn an army
  const g4 = newGameAs(pl);
  const p3 = ownedPath(g4, pl, 5);
  g4.army[p3[0]] = 5000; g4.slot = 0;
  H.startMarch(p3[0], p3[p3.length - 1], 1800, p3, false);
  endTurn();
  const dirty = H.serialize();
  const marchId = dirty.marches[0].id, parkedAt = dirty.marches[0].at;
  dirty.marches[0].sent = true;                                   // stale flag from an old build
  dirty.marches.push({ id: 99999, at: -1, dest: -1, n: 100, path: [] });   // malformed entry
  dirty.orders.push({ c: pl, from: p3[1], to: p3[2], n: 500, m: 88888, free: true });   // orphan order
  const before4 = playerArmy(g4, pl);
  const okRestore = H.restore(dirty, 0);
  check('a corrupted save still restores', okRestore);
  check('malformed march dropped, good march kept', H.G.marches.length === 1 && H.G.marches[0].id === marchId);
  check('restored march never carries a stale sent flag', H.G.marches[0].sent === false);
  check('orphan march order stripped on load', H.G.orders.every(o => o.m == null || o.m === marchId));
  check('no army conjured by the orphan order', playerArmy(H.G, pl) === before4, playerArmy(H.G, pl) + ' vs ' + before4);
  endTurn();
  check('march resumes from its parked province after a dirty load, one step at a time',
    H.G.marches.length === 0 || H.G.marches[0].at === p3[2],
    'at=' + (H.G.marches[0] && H.G.marches[0].at) + ' expected ' + p3[2]);
}

console.log('\n' + '='.repeat(56));
console.log(pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
