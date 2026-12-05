// Seat layout, prices, showtimes and shared booking state.

export const CATS = {
  classic:  { name:'Classic',  price:240 },
  prime:    { name:'Prime',    price:380 },
  recliner: { name:'Recliner', price:650 },
};
export const ROWS = [
  ['A','classic'],['B','classic'],['C','classic'],
  ['D','prime'],['E','prime'],['F','prime'],['G','prime'],['H','prime'],
  ['J','recliner'],
];
export const BLOCKS = [4,10,4];             // seats per block, two aisles
export const PITCH = 0.64, AISLE = 1.15;    // metres
export const REC_BLOCKS = [3,8,3], REC_PITCH = 0.8;
export const fmt = n => '₹' + n.toLocaleString('en-IN');

// deterministic "sold" pattern
let seed = 7;
export const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
export const reseed = n => { seed = n; };

export const seats = [];   // flat list
export const rows = [];    // {id, cat, y, z, seats[], blocks:[[seat]]}
{
  let z = 6.2, y = 0;
  ROWS.forEach(([id, cat], r) => {
    const rec = cat === 'recliner';
    const blocks = rec ? REC_BLOCKS : BLOCKS;
    const pitch = rec ? REC_PITCH : PITCH;
    const depth = rec ? 1.55 : 1.05;
    if (r > 0) { z += depth; y += rec ? 0.42 : 0.32; }
    const total = blocks.reduce((a,b)=>a+b,0);
    const width = total * pitch + AISLE * (blocks.length - 1);
    const row = { id, cat, y, z, depth, seats:[], blocks:[] };
    let x = -width/2 + pitch/2, num = 1;
    blocks.forEach((n, b) => {
      const blk = [];
      for (let i = 0; i < n; i++) {
        const zz = z + x * x * 0.018;
        const s = { id:`${id}${num}`, row, num, block:b, bi:i, cat, rec, x, y, z:zz,
                    yaw: Math.atan2(x, zz + 14), idx: seats.length,
                    taken:false };
        // sold-out pattern: centre more popular, recliners popular
        const centre = 1 - Math.min(1, Math.abs(x) / 6);
        const p = 0.12 + centre * 0.38 + (rec ? 0.15 : 0) + (r >= 4 && r <= 6 ? 0.12 : 0);
        s.taken = rnd() < p;
        seats.push(s); row.seats.push(s); blk.push(s);
        x += pitch; num++;
      }
      row.blocks.push(blk);
      x += AISLE; // aisle
    });
    rows.push(row);
  });
}
// guarantee a nice free pair somewhere in the sweet spot
['F9','F10','E5','E6'].forEach(id => { const s = seats.find(q => q.id === id); if (s) s.taken = false; });

// ---- Occupancy: the single source of truth ----
// Every surface (seat grid, preview strip, 3D seat colours, audience silhouettes,
// bestseller markers and the camera target) derives from the `taken` flags below.
// The version is bumped on every change so renderers can cheaply tell whether
// what they show is still in sync.
export const occupancy = { version: 0 };
export const bumpOccupancy = () => { occupancy.version++; };

/** Re-roll the sold pattern for a showtime. Returns the new sold count. */
export function applySoldPattern(seed) {
  reseed(seed);
  seats.forEach(s => {
    const centre = 1 - Math.min(1, Math.abs(s.x) / 6);
    s.taken = rnd() < (0.1 + centre * 0.4 + (s.rec ? 0.15 : 0));
  });
  bumpOccupancy();
  return seats.filter(s => s.taken).length;
}

/** Mark the given seat ids as sold. Returns true when something actually changed. */
export function markSold(ids) {
  const want = new Set(ids);
  let changed = false;
  seats.forEach(s => {
    if (want.has(s.id) && !s.taken) { s.taken = true; changed = true; }
  });
  if (changed) bumpOccupancy();
  return changed;
}

export const isTaken = s => !!s?.taken;
export const soldSeats = () => seats.filter(s => s.taken);

export const state = { tickets:2, sel:[], hover:null, mode:'map', timeI:2 };

// Showtimes: [time, format, fillingFast]
export const TIMES = [['10:15 AM','IMAX 2D'],['01:40 PM','IMAX 2D'],['08:30 PM','IMAX 3D'],['10:55 PM','4DX',1],['11:50 PM','IMAX 2D',1]];

export function groupLabel(arr) {
  if (!arr.length) return '';
  const nums = arr.map(s => s.num).sort((a,b)=>a-b);
  return `Row ${arr[0].row.id} · ${nums.length > 1 ? nums[0] + '–' + nums[nums.length-1] : nums[0]}`;
}
export function findGroup(s) {
  if (!s || s.taken) return null;
  const blk = s.row.blocks[s.block], n = state.tickets;
  if (n > blk.length) return null;
  for (let k = 0; k < n; k++) {
    const start = s.bi - k;
    if (start < 0 || start + n > blk.length) continue;
    const g = blk.slice(start, start + n);
    if (g.every(q => !q.taken)) return g;
  }
  return null;
}
export const selSeats = () => state.sel.map(id => seats.find(s => s.id === id));
