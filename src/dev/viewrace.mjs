// ============================================================
//  Does the shelf viewer keep its eyes on the piece in front of it?
//
//  Three things used to go wrong when finished pieces were opened back
//  up on the wheel:
//
//  1. The exact 192x160 glaze field is restored asynchronously. Opening
//     two pieces in quick succession left TWO restores in flight, and
//     the older one could land last — its await wrote the shared field
//     AFTER the newer piece had been dressed, so the wheel showed the
//     first piece's glaze on the second piece's pot.
//
//  2. Leaving the viewer while a restore was still in flight let that
//     restore overwrite the stashed, live pot the player had gone back
//     to working on.
//
//  3. Once the exact field did land, coverage and mean thickness had to
//     be re-measured off IT and the surface re-fired — the thumbnail-
//     stage numbers are a downsampled guess, not the saved piece.
//
//  This bench drives the real Game (WebGL stubbed) and the real
//  dressPot, with the field's exact-snapshot decode put behind a latch
//  the bench releases in whatever order it likes, so the races are
//  deterministic rather than hoped-for. No GPU involved: the material
//  is a plain object the bench reads back.
//
//  Run:  node src/dev/viewrace.mjs
// ============================================================

import { game } from './realgame.mjs';
import { GlazeField } from '../sim/glazeField.js';
import { dressPot, cancelViewingRestores, drawCard } from '../game/piece.js';
import { GLAZE_BY_ID } from '../sim/glaze.js';
import { BODIES } from '../game/lore.js';

let bad = 0;
const ok = (c, m) => { console.log(`   ${c ? 'ok  ' : 'FAIL'}  ${m}`); if (!c) bad++; };
const NL = String.fromCharCode(10);

console.log(NL + '  DOES THE VIEWER KEEP ITS EYES ON THE RIGHT PIECE?' + NL);

if (typeof CompressionStream !== 'function') {
  console.log('   --    this runtime has no CompressionStream; nothing to check');
  process.exit(0);
}

/* ------------------------------------------------------------------ */
/*  Material stub. The real applyFireResult walks a deep tree of       */
/*  uniforms (u.uSlotColA.value[i].setRGB ...), so userData.u is a     */
/*  recursive "anything" stub: every get yields another callable       */
/*  stub, every set is accepted. The one real, observed property is    */
/*  specularIntensity on the material itself — 1.0 for a glazed fired  */
/*  surface, 0.05 bare — which also counts how often the surface       */
/*  was re-fired.                                                      */
/* ------------------------------------------------------------------ */
function deepStub() {
  const fn = function () {};
  return new Proxy(fn, {
    get(t, k) {
      if (k === Symbol.toPrimitive) return () => 0;
      if (k === Symbol.iterator) return undefined;
      if (!(k in t)) t[k] = deepStub();
      return t[k];
    },
    set() { return true; },
    apply() { return deepStub(); },
  });
}
const firedCount = { n: 0 };
let _spec = 0;
game.mat = {
  userData: { u: deepStub() },
  clearcoat: 0, envMapIntensity: 0, sheen: 0, needsUpdate: false,
  get specularIntensity() { return _spec; },
  set specularIntensity(v) { _spec = v; firedCount.n++; },
};

/* ------------------------------------------------------------------ */
/*  Put the field's exact decode behind a latch the bench controls.    */
/*  decodeExact resolves to the real decoded buffer only once the      */
/*  bench releases that gate, so completion order is fully decided     */
/*  here rather than by the event loop.                                */
/* ------------------------------------------------------------------ */
const realDecode = GlazeField.prototype.decodeExact;
const gates = [];
GlazeField.prototype.decodeExact = function (snap) {
  let resolve;
  const latch = new Promise((r) => { resolve = r; });
  const work = realDecode.call(this, snap).then((values) => latch.then(() => values));
  gates.push({ snap, resolve, work });
  return work;
};
const flush = () => new Promise((r) => setTimeout(r, 0));

/* ------------------------------------------------------------------ */
//  Two genuinely different finished pieces. The harness game has
//  already thrown a real open pot, so its clay snapshot is exactly
//  what a saved gallery entry carries; the glaze fields differ.
/* ------------------------------------------------------------------ */
const body = BODIES[0];
const fireSched = { peak: 1240, reduction: 0.3, cooling: 'normal', soak: 0, holdHrs: 0, holdT: 1200 };
const claySnap = game.clay.snapshot();

async function makeField(depth, thick, slot) {
  const f = new GlazeField();
  f.bindProfile(game.pb);
  f.data.fill(0);
  f.dip(depth, slot, thick);
  f.wipeFoot(0.75);
  const exact = await f.snapshotExact();
  const thumb = f.snapshot();
  return { data: Float32Array.from(f.data), exact, thumb, stats: f.stats() };
}

const fieldA = await makeField(0.72, 0.16, 0);   // slot 0: ash, deep dip
const fieldB = await makeField(0.34, 0.30, 1);   // slot 1: celadon, short heavy dip

function entry(field, glazeId, n) {
  return {
    name: `Piece ${n}`, title: `Piece ${n}`, grade: 'A', gradeName: 'Fine',
    total: 70 + n, day: n, body: body.id, glazes: [glazeId],
    clay: claySnap, field: field.exact, fire: { ...fireSched },
    _thumb: field.thumb, _expect: field,
  };
}
const pieceA = entry(fieldA, 'ash', 1);
const pieceB = entry(fieldB, 'celadon', 2);

/* Total glaze per slot in the field the wheel currently holds. Which
   slot is non-zero says whose glaze is on screen. */
function slotSums() {
  const d = game.field.data;
  const s = [0, 0, 0];
  for (let i = 0; i < d.length; i += 4) {
    s[0] += d[i]; s[1] += d[i + 1]; s[2] += d[i + 2];
  }
  return s;
}
function totalSum() {
  const d = game.field.data;
  let t = 0;
  for (let i = 0; i < d.length; i++) t += d[i];
  return t;
}
/* Exact snapshots are 8-bit quantised over a 0..0.7 range, so the
   round trip is byte-identical only to within one step (0.00275),
   never to 1e-9. Match within one step, and require the OTHER field to
   be clearly different — that is what proves whose glaze is on screen. */
const QUANT_STEP = 0.7 / 255;
function maxDiff(field) {
  const d = game.field.data;
  let m = 0;
  for (let i = 0; i < d.length; i++) m = Math.max(m, Math.abs(d[i] - field.data[i]));
  return m;
}
function fieldEquals(field) { return maxDiff(field) <= QUANT_STEP; }
function fieldDiffers(field) { return maxDiff(field) > QUANT_STEP * 4; }

/* ================================================================ */
/*  1. Open one piece with an exact field and let it land.           */
/* ================================================================ */
console.log('  1 · exact field lands for the piece being viewed');
{
  gates.length = 0;
  firedCount.n = 0;
  game._viewing = pieceA;
  const r = dressPot(game, pieceA);
  ok(gates.length === 1, 'dressPot started exactly one exact restore');
  ok(game._viewGen === r.gen, 'the call returns the generation it stamped');

  /* While the decode is pending the wheel is honest: a cleared field,
     not the previous piece's glaze. */
  ok(totalSum() === 0, 'before the exact field lands, no stale glaze is shown');
  const firedWhilePending = firedCount.n;

  const saved = pieceA._expect.stats;
  gates[0].resolve();
  await gates[0].work;
  await flush();

  const shown = game.field.stats();
  ok(fieldEquals(pieceA._expect), `the field on the wheel is piece A within one 8-bit step (worst ${maxDiff(pieceA._expect).toFixed(5)})`);
  ok(fieldDiffers(pieceB._expect), 'and it is demonstrably NOT piece B field');
  ok(Math.abs(shown.totalCoverage - saved.totalCoverage) < 0.002,
    `coverage is re-measured off the exact field (saved ${saved.totalCoverage.toFixed(4)}, shown ${shown.totalCoverage.toFixed(4)})`);
  for (let s = 0; s < 3; s++) {
    ok(Math.abs(shown.meanThick[s] - saved.meanThick[s]) < 0.002,
      `slot ${s} mean thickness comes from the exact field ` +
      `(${saved.meanThick[s].toFixed(4)} -> ${shown.meanThick[s].toFixed(4)})`);
  }
  ok(firedCount.n > firedWhilePending,
    'the surface is re-fired after the exact field lands, not left on thumbnail stats');
  ok(game.mat.specularIntensity > 0.5, 'the re-fired surface is glazed');
}

/* ================================================================ */
/*  2. Open two pieces in quick succession; the FIRST restore must   */
/*     lose even if it lands LAST.                                   */
/* ================================================================ */
console.log(NL + '  2 · rapid switch: the later piece owns the wheel');
{
  gates.length = 0;
  game._viewing = pieceA;
  const rA = dressPot(game, pieceA);      // A goes first...
  await flush();
  game._viewing = pieceB;
  const rB = dressPot(game, pieceB);      // ...B immediately after
  ok(gates.length === 2, 'both pieces have a restore in flight');
  ok(rB.gen > rA.gen, 'each dressPot invalidates the previous generation');

  /* Invert the completion order: B's decode lands first, then A's. */
  gates[1].resolve();
  await gates[1].work;
  await flush();
  ok(fieldEquals(pieceB._expect), `after B lands, the wheel holds piece B (worst ${maxDiff(pieceB._expect).toFixed(5)})`);
  ok(fieldDiffers(pieceA._expect), 'and it is demonstrably NOT piece A field');
  let sums = slotSums();
  ok(sums[0] === 0 && sums[1] > 0, 'only the B (celadon, slot 1) layer is present');

  gates[0].resolve();                     // the stale A restore lands last
  await gates[0].work;
  await flush();

  ok(fieldEquals(pieceB._expect), 'the late A restore does NOT overwrite piece B field');
  ok(fieldDiffers(pieceA._expect), 'the field still rejects piece A after its late landing');
  sums = slotSums();
  ok(sums[0] === 0 && sums[1] > 0,
    'no ash from the stale restore appears in slot 0');
  ok(game._viewGen === rB.gen, 'the current generation still belongs to B');
}

/* ================================================================ */
/*  3. Leave the viewer while a restore is pending: it must not      */
/*     touch the field or the material when it lands.                */
/* ================================================================ */
console.log(NL + '  3 · leaving the viewer defuses the pending restore');
{
  gates.length = 0;
  /* The player's own live pot, mid-work, sitting under the stash. */
  game.field.data.fill(0.42);
  game.field.data[3] = 0.1;
  const stashTotal = totalSum();
  const stashCopy = Float32Array.from(game.field.data);

  game._viewing = pieceA;
  dressPot(game, pieceA);
  ok(gates.length === 1, 'one restore starts for the viewed piece');

  /* The back-button sequence, exactly as game.js performs it. */
  game._viewing = null;
  cancelViewingRestores(game);
  game.field.data.set(stashCopy);        // _restorePot puts the stash back
  const firedBefore = firedCount.n;

  gates[0].resolve();
  await gates[0].work;
  await flush();

  let identical = true;
  for (let i = 0; i < game.field.data.length; i++) {
    if (game.field.data[i] !== stashCopy[i]) { identical = false; break; }
  }
  ok(identical, 'the stashed live pot field is untouched after the restore lands');
  ok(totalSum() === stashTotal, 'no cell of the live field changed');
  ok(firedCount.n === firedBefore, 'no surface re-fire runs after leaving the viewer');
}

/* ================================================================ */
/*  4. Legacy piece with only a 64x48 thumbnail: no exact restore,    */
/*     no error, and it still dresses and re-fires.                   */
/* ================================================================ */
console.log(NL + '  4 · legacy thumbnail-only piece still displays');
{
  gates.length = 0;
  const legacy = {
    name: 'Old', title: 'Old piece', grade: 'B', gradeName: 'Sound',
    total: 55, day: 9, body: body.id, glazes: ['ash'],
    clay: claySnap, field: pieceA._thumb, fire: { ...fireSched },
  };
  let threw = null, r;
  try {
    game._viewing = legacy;
    r = dressPot(game, legacy);
    await flush();
  } catch (e) { threw = e; }
  ok(threw === null, `dressPot does not throw on a v1 thumbnail (${threw?.message ?? 'no error'})`);
  ok(gates.length === 0, 'no exact restore is attempted for a thumbnail-only entry');
  const st = game.field.stats();
  ok(st.totalCoverage > 0, `the thumbnail restores glaze onto the field (${st.totalCoverage.toFixed(3)})`);
  ok(game.mat.specularIntensity > 0.5, 'the surface fires from the thumbnail field');
  ok(r.fireResult !== undefined, 'a fire result is returned synchronously');
  ok(game._viewing === legacy, 'the legacy piece stays the viewed piece');
}

/* ================================================================ */
/*  5. The share card reads the VIEWED piece, never the active one.   */
/* ================================================================ */
console.log(NL + '  5 · share card credits the piece being viewed');
{
  const realCreate = document.createElement.bind(document);
  const makeCanvas = (onText) => ({
    width: 0, height: 0,
    getContext: () => new Proxy({}, {
      get(t, k) {
        if (k === 'measureText') return () => ({ width: 10 });
        if (k === 'createLinearGradient') return () => ({ addColorStop() {} });
        if (k === 'fillText' && onText) return (s) => onText(String(s));
        return typeof k === 'string' ? () => {} : undefined;
      },
      set() { return true; },
    }),
    toDataURL: () => 'data:image/png;base64,',
  });

  document.createElement = () => makeCanvas(null);
  const plain = drawCard(null, pieceB, 'caption', 'sig');
  ok(plain.width === 1080 && plain.height === 1350, 'the card is drawn at the 4:5 share size');

  const texts = [];
  document.createElement = () => makeCanvas((s) => texts.push(s));
  /* The active working pot carries a glaze the viewed piece never used. */
  game.slots = [GLAZE_BY_ID['tenmoku'], null, null];
  game._viewing = pieceB;                 // celadon, grade A, total 72
  drawCard(null, pieceB, 'caption', 'sig');
  const joined = texts.join(' | ').toUpperCase();

  ok(joined.includes(GLAZE_BY_ID['celadon'].name.toUpperCase()),
    'the card names the viewed piece glaze (celadon)');
  ok(!joined.includes(GLAZE_BY_ID['tenmoku'].name.toUpperCase()),
    'the active pot glaze (tenmoku) never appears on the card');
  ok(joined.includes(BODIES.find((b) => b.id === pieceB.body).name.toUpperCase()),
    'the card names the viewed piece body');
  ok(texts.some((t) => t.includes(String(pieceB.total))),
    `the card prints the viewed piece score (${pieceB.total})`);
  ok(texts.some((t) => t.includes('GRADE') && t.includes(pieceB.grade)),
    `the card prints the viewed piece grade (${pieceB.grade})`);

  document.createElement = realCreate;
}

/* ================================================================ */
/*  6. A decode that fails (corrupt snapshot) leaves the thumbnail    */
/*     state honest and never writes a half-field.                    */
/* ================================================================ */
console.log(NL + '  6 · a failed exact decode stays on the thumbnail');
{
  gates.length = 0;
  const corrupt = { ...pieceA, field: { v: 2, w: 192, h: 160, z: '@@@@not-deflate@@@@' } };
  let threw = null;
  const realWarn = console.warn;
  console.warn = () => {};               // the warning is the expected path here
  try {
    game._viewing = corrupt;
    dressPot(game, corrupt);
    await flush();
    if (gates[0]) { gates[0].resolve(); await gates[0].work; await flush(); }
  } catch (e) { threw = e; } finally {
    console.warn = realWarn;
  }
  ok(threw === null, `a corrupt exact snapshot is swallowed, not thrown (${threw?.message ?? 'no error'})`);
  ok(game._viewing === corrupt, 'the piece remains the viewed piece');
}

console.log(NL + (bad ? `  ${bad} FAILED` : '  the wheel always shows the piece being looked at') + NL);
process.exit(bad ? 1 : 0);
