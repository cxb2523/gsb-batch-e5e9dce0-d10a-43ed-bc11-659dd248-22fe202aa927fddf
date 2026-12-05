/* Save/load round-trip verification for the cross-module state work.
 * Drives the real game in headless Chrome through tools/harness.js:
 *   1. boot a colony, build a distinctive world state (creatures, corpses,
 *      sugar heap, wet soil), snapshot it
 *   2. save -> wipe in-memory state -> load, snapshot again
 *   3. assert creatures/corpses/heap/wet match the pre-save world
 *   4. corrupt the save in several ways and assert the game still enters a
 *      playable state
 *
 * Setup (once, in any scratch directory - the game repo has no package.json):
 *   npm install puppeteer-core
 *   node tools/serve.js 8137 --dev      # in another shell, from the repo
 * Run:
 *   NODE_PATH=<dir-with-puppeteer-core> node tools/test_save_load.js
 *
 * Override the browser/profile with CHROME_BIN and CDP_PROFILE_DIR. The
 * profile must live under the real AppData\\Local tree: Chrome 136+ refuses
 * remote debugging for a user-data-dir it treats as the default directory.
 */
const puppeteer = require('puppeteer-core');

const CHROME = process.env.CHROME_BIN || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const URL = process.env.GAME_URL || 'http://127.0.0.1:8137/index.html?shot';
const KEY = 'formicarium.deepcolony.v1';

let failures = 0;
function check(name, cond, detail) {
  if (cond) { console.log('  ok   ' + name); }
  else { failures++; console.log('  FAIL ' + name + (detail ? '  -> ' + detail : '')); }
}
function approx(a, b, tol) { return Math.abs(a - b) <= tol; }

// Everything the task asks to survive a round trip, measured straight off
// the live game objects rather than the save blob.
function snapshot() {
  const G = window.AF.Game;
  const farm = G.world.farms[0];
  const creatures = G.predators.map(c => ({
    key: c.key, dead: !!c.dead, hp: c.hp, life: c.life,
    x: c.pos[0], y: c.pos[1], z: c.pos[2], yaw: c.yaw, phase: c.phase,
    curl: c.curl || 0, cd: c.cd || 0, wander: c.wander || 0, flee: c.flee || 0,
    feeding: c.feeding || 0,
    hasProxy: !!c.proxy && c.proxy.isDead() === c.dead,
    farmIsRebuilt: c.farm === farm
  }));
  const corpses = G.corpses.map(c => ({
    x: c.pos[0], y: c.pos[1], z: c.pos[2], surface: !!c.surface,
    amount: c.amount, age: c.age, scale: c.scale, caste: c.caste,
    colonyIndex: G.colonies.indexOf(c.colony),
    farmOk: c.farm === farm,
    nodeOk: !c.node || c.farm.nodes.indexOf(c.node) >= 0
  }));
  const HP = window.AF.Heap;
  let heap = null;
  if (HP) {
    const ser = HP.serialize();
    let sumH = 0, sumW = 0, maxH = 0;
    for (const v of ser.h) { sumH += v; if (v > maxH) maxH = v; }
    for (const v of ser.w) sumW += v;
    heap = { total: HP.total(), sumH, sumW, maxH, gx: ser.gx, gz: ser.gz, len: ser.h.length, boundFarm: ser.minX };
  }
  const Wet = window.AF.Wet;
  let wet = null;
  if (Wet && farm.wet) wet = Wet.stats(farm.wet);
  return {
    frame: G.frame,
    ants: G.ants.length,
    items: G.items.filter(it => !it.heap).length,
    heapItems: G.items.filter(it => it.heap).length,
    particles: window.AF.PS.count(),
    creatures, corpses, heap, wet,
    creatureCount: G.predators.length,
    corpseCount: G.corpses.length
  };
}

// Mark distinctive state so a default new game could never match it.
async function buildWorld(page) {
  return page.evaluate(() => {
    const AF = window.AF, G = AF.Game;
    const farm = G.world.farms[0];
    // two live creatures of different species, at known spots
    const sp = G.spawnCreature('spider', farm.center[0] - 12, farm.center[2] - 3, farm, true);
    sp.hp = 123.4; sp.life = 77.5; sp.yaw = 1.23; sp.curl = 0.35; sp.phase = 2.1;
    const be = G.spawnCreature('beetle', farm.center[0] + 9, farm.center[2] + 4, farm, true);
    be.hp = 42.2; be.life = 150.1; be.yaw = 4.56; be.phase = 0.7;
    // one dead creature: must come back dead and turn into a carcass on update
    const dead = G.spawnCreature('woodlouse', farm.center[0] + 2, farm.center[2] - 5, farm, true);
    dead.dead = true; dead.hp = 0;
    // a surface corpse and an underground one
    const col = G.player;
    G.corpses.length = 0;
    G.corpses.push({
      pos: AF.M.v3.create(farm.center[0] + 5, farm.localTop(farm.center[0] + 5, farm.center[2]), farm.center[2]),
      yaw: 0.7, farm, node: col.home.entrance, caste: AF.A.C.WORKER, colony: col,
      surface: true, amount: 1, age: 12.5, taken: false, removed: false, claimed: 0, scale: 0.52
    });
    G.corpses.push({
      pos: AF.M.v3.clone(col.home.throne.pos), yaw: 2.2, farm,
      node: col.home.throne, caste: AF.A.C.SOLDIER, colony: col,
      surface: false, amount: 1, age: 3.3, taken: false, removed: false, claimed: 0, scale: 0.66
    });
    // sugar: two heaps at known positions, big enough to survive
    AF.Heap.init(farm); AF.Heap.ready = true; AF.Heap.reset();
    AF.Heap.deposit(farm.center[0] - 6, farm.center[2] + 2, 40, 0.5);
    AF.Heap.deposit(farm.center[0] + 7, farm.center[2] - 1, 25, 0.5);
    // wet soil: drive the real Wet.add path so the volume is genuinely marked
    const wf = farm.wet;
    AF.Wet.add(wf, farm.center[0] + 4, farm.localTop(farm.center[0] + 4, farm.center[2]) - 0.4, farm.center[2], 0.9);
    AF.Wet.add(wf, farm.center[0] - 8, farm.localTop(farm.center[0] - 8, farm.center[2] + 3) - 0.4, farm.center[2] + 3, 0.75);
    // a couple of live particles to prove they get cleared, not restored
    AF.PS.spawn(AF.PS.MAT_WATER, farm.center[0], farm.localTop(farm.center[0], farm.center[2]) + 3, farm.center[2], 0, 0, 0, farm);
  });
}

async function bootGame(page) {
  await page.waitForFunction(() => window.__H && window.__H.ready(), { timeout: 30000 });
  // main.js binds the menu buttons inside nested setTimeouts
  await page.waitForFunction(() => !!document.getElementById('btnStart').onclick, { timeout: 15000 });
  await page.evaluate(() => window.__H.begin({ difficulty: 'calm', quality: 'medium' }));
  await page.waitForFunction(() => window.AF.Game.state === 'play', { timeout: 15000 });
  await page.evaluate(() => { window.AF.__freezeSim = true; });
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    // Chrome 158 refuses remote debugging for user-data-dirs outside the
    // real AppData\Local tree, so the profile has to live there.
    userDataDir: process.env.CDP_PROFILE_DIR ||
      ('C:/Users/Administrator/AppData/Local/Temp/formicarium-cdp-' + process.pid),
    args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
      '--disable-gpu-sandbox', '--window-size=1280,800']
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  const pageErrors = [];
  page.on('pageerror', e => pageErrors.push(String(e.message)));
  page.on('console', m => { if (m.type() === 'error' && !/ERR_CONNECTION_CLOSED|Failed to load resource/.test(m.text())) pageErrors.push(m.text()); });

  console.log('boot');
  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await page.addScriptTag({ url: '/tools/harness.js' });
  await bootGame(page);
  await page.evaluate(() => window.__H.step(30));

  await buildWorld(page);
  // Snapshot BEFORE any simulation: positions/ages must round-trip exactly.
  // The heap is already at rest and Wet.add writes synchronously.
  const before = await page.evaluate(snapshot);
  console.log('pre-save:', JSON.stringify({
    creatures: before.creatureCount, corpses: before.corpseCount,
    heapTotal: +before.heap.total.toFixed(3), wetCells: before.wet.cells, particles: before.particles
  }));
  check('pre-save has 3 creatures (1 dead)', before.creatureCount === 3 &&
    before.creatures.filter(c => c.dead).length === 1);
  check('pre-save has 2 corpses', before.corpseCount === 2);
  check('pre-save heap populated', before.heap.total > 50, 'total=' + before.heap.total);
  check('pre-save wet soil populated', before.wet.cells > 0, 'cells=' + before.wet.cells);
  check('pre-save particles present', before.particles > 0);

  console.log('save');
  const saved = await page.evaluate((key) => {
    const ok = window.AF.Save.save(window.AF.Game);
    return { ok, raw: localStorage.getItem(key) };
  }, KEY);
  check('save returned true', saved.ok === true);
  const blob = JSON.parse(saved.raw);
  check('blob has 3 creature records', blob.creatures.length === 3);
  check('blob has 2 corpse records', blob.corpses.length === 2);
  check('blob has heap record', blob.heaps.length === 1 && blob.heaps[0].data.h.length > 0);
  check('blob has wet record', blob.wets.length === 1 && blob.wets[0].data.f.length > 0);

  console.log('load into a fresh page (new-game defaults must be replaced)');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.addScriptTag({ url: '/tools/harness.js' });
  await bootGame(page);
  await page.evaluate(() => window.__H.step(5));
  const fresh = await page.evaluate(snapshot);
  check('fresh game has no saved creatures', fresh.creatureCount === 0);
  check('fresh game has no saved corpses', fresh.corpseCount === 0);
  check('fresh heap empty', fresh.heap.total === 0);

  const loadRes = await page.evaluate(() => window.AF.Save.load(window.AF.Game));
  check('load returned true', loadRes === true);
  // Snapshot with zero intervening sim frames: a bit-exact round trip.
  const after = await page.evaluate(snapshot);
  console.log('post-load:', JSON.stringify({
    creatures: after.creatureCount, corpses: after.corpseCount,
    heapTotal: +after.heap.total.toFixed(3), wetCells: after.wet.cells, particles: after.particles
  }));

  // ---- creature assertions: count, positions, hp, state, dead flag ------
  check('creature count preserved exactly', after.creatureCount === before.creatureCount,
    after.creatureCount + ' vs ' + before.creatureCount);
  check('dead flag preserved',
    after.creatures.filter(c => c.dead).length === before.creatures.filter(c => c.dead).length);
  for (const b of before.creatures) {
    const a = after.creatures.find(x => x.key === b.key && x.dead === b.dead);
    check('creature ' + b.key + (b.dead ? ' (dead)' : '') + ' restored', !!a);
    if (!a) continue;
    check('creature ' + b.key + ' position exact',
      approx(a.x, b.x, 1e-4) && approx(a.y, b.y, 1e-4) && approx(a.z, b.z, 1e-4),
      `(${a.x},${a.y},${a.z}) vs (${b.x},${b.y},${b.z})`);
    check('creature ' + b.key + ' hp exact', approx(a.hp, b.hp, 1e-4), a.hp + ' vs ' + b.hp);
    check('creature ' + b.key + ' life exact', approx(a.life, b.life, 1e-4));
    check('creature ' + b.key + ' yaw exact', approx(a.yaw, b.yaw, 1e-4));
    check('creature ' + b.key + ' phase exact', approx(a.phase, b.phase, 1e-4));
    check('creature ' + b.key + ' curl exact', approx(a.curl, b.curl, 1e-4));
    check('creature ' + b.key + ' proxy rebuilt', a.hasProxy === true);
    check('creature ' + b.key + ' bound to rebuilt farm', a.farmIsRebuilt === true);
  }

  // ---- corpse assertions: count, position, owner nest, surface flag ------
  check('corpse count preserved', after.corpseCount === before.corpseCount,
    after.corpseCount + ' vs ' + before.corpseCount);
  for (let i = 0; i < before.corpses.length; i++) {
    const b = before.corpses[i], a = after.corpses[i];
    check('corpse ' + i + ' exists', !!a);
    if (!a) continue;
    check('corpse ' + i + ' position exact', approx(a.x, b.x, 1e-4) && approx(a.y, b.y, 1e-4) && approx(a.z, b.z, 1e-4));
    check('corpse ' + i + ' surface flag', a.surface === b.surface);
    check('corpse ' + i + ' amount', a.amount === b.amount);
    check('corpse ' + i + ' age exact', approx(a.age, b.age, 1e-4));
    check('corpse ' + i + ' caste', a.caste === b.caste);
    //  The colony id changes on rebuild (the constructor re-numbers); what
    //  must hold is that the reference resolves to the same-indexed rebuilt
    //  colony and is a live member of the game.
    check('corpse ' + i + ' references rebuilt colony', a.colonyIndex === b.colonyIndex && a.colonyIndex >= 0);
    check('corpse ' + i + ' references rebuilt farm/node', a.farmOk && a.nodeOk);
  }

  // ---- sugar heap: total volume and per-cell field, bit exact ------------
  check('heap total preserved', approx(after.heap.total, before.heap.total, 1e-9),
    after.heap.total + ' vs ' + before.heap.total);
  check('heap field sum preserved', approx(after.heap.sumH, before.heap.sumH, 1e-9),
    after.heap.sumH + ' vs ' + before.heap.sumH);
  check('heap wetness sum preserved', approx(after.heap.sumW, before.heap.sumW, 1e-9));
  check('heap peak preserved', approx(after.heap.maxH, before.heap.maxH, 1e-9));
  check('heap grid geometry preserved', after.heap.gx === before.heap.gx && after.heap.gz === before.heap.gz &&
    after.heap.len === before.heap.len);
  check('no particles survived the load (old grains gone)', after.particles === 0,
    'particles=' + after.particles);

  // ---- wet soil: strength, bit exact -------------------------------------
  check('wet cell count preserved', after.wet.cells === before.wet.cells,
    after.wet.cells + ' vs ' + before.wet.cells);
  check('wet peak preserved', approx(after.wet.peak, before.wet.peak, 1e-9),
    after.wet.peak + ' vs ' + before.wet.peak);
  check('wet total preserved', approx(after.wet.total, before.wet.total, 1e-9),
    after.wet.total + ' vs ' + before.wet.total);

  // ---- simulation continues correctly after restore ----------------------
  await page.evaluate(() => { window.AF.__freezeSim = false; });
  await page.evaluate(() => window.__H.step(120));
  await page.evaluate(() => { window.AF.__freezeSim = true; });
  const later = await page.evaluate(snapshot);
  check('game still playable after 120 more frames',
    (await page.evaluate(() => window.AF.Game.state)) === 'play');
  check('heap still present after simulation', later.heap.total > 40, 'total=' + later.heap.total);
  check('creatures still in the update loop', later.creatureCount >= 2);
  // the dead woodlouse must have produced a carcass item by now
  const carcass = await page.evaluate(() =>
    window.AF.Game.items.filter(i => i.visual === 'carcass').length);
  check('dead creature became a carcass after update', carcass >= 1, 'carcasses=' + carcass);

  // ====================================================================
  // corruption tests
  //   - broken cross-module fields: tolerated, game playable, load true
  //   - broken structural fields / bad json: full fallback, load false
  // ====================================================================
  console.log('corruption tests - degraded field saves stay playable');
  //  One clean baseline captured before ANY mutation: every corruption case
  //  (tolerated and fatal alike) restarts from this blob, and fallback loads
  //  deliberately never rewrite the damaged save in localStorage.
  const goodSaveTol = await page.evaluate((key) => localStorage.getItem(key), KEY);
  const tolerated = [
    ['creature field broken', d => { d.creatures = [{ bad: true }]; }],
    ['corpse field broken', d => { d.corpses = 'nope'; }],
    ['heap field broken', d => { d.heaps[0].data.h = [1, 2, 3]; }],
    ['wet field broken', d => { d.wets[0].data.f = null; }],
    ['new fields absent (old-style save)', d => { delete d.creatures; delete d.corpses; delete d.heaps; delete d.wets; }]
  ];
  for (const [label, mut] of tolerated) {
    await page.evaluate((key, good) => localStorage.setItem(key, good), KEY, goodSaveTol);
    await page.evaluate((mutSrc, key) => {
      const d = JSON.parse(localStorage.getItem(key));
      //  The body of the arrow function, invoked directly: passing the whole
      //  arrow source into new Function would merely declare it and never run.
      new Function('d', mutSrc.slice(mutSrc.indexOf('{') + 1, mutSrc.lastIndexOf('}')))(d);
      localStorage.setItem(key, JSON.stringify(d));
    }, mut.toString(), KEY);
    const ok = await page.evaluate(() => window.AF.Save.load(window.AF.Game));
    const state = await page.evaluate(() => window.AF.Game.state);
    const playable = await page.evaluate(() => {
      const G = window.AF.Game;
      return G.world && G.world.farms.length > 0 && G.colonies.length > 0 &&
        G.player && G.player.ants.length > 0 && Array.isArray(G.predators) &&
        Array.isArray(G.corpses) && !!G.world.farms[0].sdf;
    });
    check('degraded (' + label + ') still loaded', ok === true);
    check('degraded (' + label + ') game playable', state === 'play' && playable, 'state=' + state);
    const step = await page.evaluate(() => window.__H.step(20));
    check('degraded (' + label + ') sim steps', step === 'stepped 20', step);
  }

  console.log('corruption tests - structural damage falls back to a new game');
  const fatalCases = [
    ['farm list missing', d => { delete d.farms; }],
    ['colonies missing', d => { d.cols = []; }],
    ['nest nodes missing', d => { delete d.farms[0].nodes; }],
    ['malformed opts', d => { d.opts = 'not an options object'; }],
    ['unparseable json', null]
  ];
  for (const [label, mut] of fatalCases) {
    //  Every case starts from the same good blob: a previous case leaves its
    //  damage in localStorage, and fallback deliberately does not overwrite it.
    await page.evaluate((key, good) => localStorage.setItem(key, good), KEY, goodSaveTol);
    if (mut) {
      await page.evaluate((mutSrc, key) => {
        const d = JSON.parse(localStorage.getItem(key));
        new Function('d', mutSrc.slice(mutSrc.indexOf('{') + 1, mutSrc.lastIndexOf('}')))(d);
        localStorage.setItem(key, JSON.stringify(d));
      }, mut.toString(), KEY);
    } else {
      await page.evaluate((key) => localStorage.setItem(key, '{not json at all'), KEY);
    }
    const ok = await page.evaluate(() => window.AF.Save.load(window.AF.Game));
    const state = await page.evaluate(() => window.AF.Game.state);
    const playable = await page.evaluate(() => {
      const G = window.AF.Game;
      return G.world && G.world.farms.length > 0 && G.colonies.length > 0 &&
        G.player && G.player.ants.length > 0 && !!G.world.farms[0].sdf;
    });
    check('fatal (' + label + ') load reported failure', ok === false);
    check('fatal (' + label + ') fell back to playable game', state === 'play' && playable, 'state=' + state);
    const step = await page.evaluate(() => window.__H.step(20));
    check('fatal (' + label + ') fallback sim steps', step === 'stepped 20', step);
  }

  //  The corruption cases are *supposed* to make save.js log "load failed";
  //  that diagnostic is the feature working, not a page error.
  const benign = /WebGL|GPU|swiftshader|Angler|ReadPixels|GL_CLOSE_PATH|^load failed|Save is/;
  const finalErrors = pageErrors.filter(e => !benign.test(e));
  check('no unexpected page errors during the whole run', finalErrors.length === 0,
    finalErrors.slice(0, 5).join(' | '));

  console.log(failures === 0 ? '\nALL CHECKS PASSED' : '\n' + failures + ' CHECK(S) FAILED');
  await browser.close();
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('HARNESS ERROR', e); process.exit(2); });
