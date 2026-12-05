// Showtimes data for the listing page. Everything is generated deterministically
// (same date → same shows and sold seats), so the prototype feels stable.

export const MOVIE = {
  title: 'Avengers: Doomsday',
  city: 'Mumbai',
  cert: 'UA16+',
  runtime: '2h 35m',
  genres: 'Action, Adventure, Fantasy',
  likes: '1.2M+',
};

// Fictional chains (monogram logos), real Mumbai neighbourhoods
export const CINEMAS = [
  { id: 'aur-lp',  chain: 'Aurora Cinemas',  name: 'Palladium Square',  area: 'Lower Parel',  mono: 'AU', hue: 152 },
  { id: 'vtg-and', chain: 'Vantage Screens', name: 'Infiniti Walk',     area: 'Andheri (W)',  mono: 'VS', hue: 210 },
  { id: 'lum-bkc', chain: 'Lumen Multiplex', name: 'One BKC',           area: 'Bandra Kurla', mono: 'LM', hue: 38 },
  { id: 'str-bor', chain: 'Starline',        name: 'Skyline Mall',      area: 'Borivali',     mono: 'SL', hue: 0 },
  { id: 'aur-pow', chain: 'Aurora Cinemas',  name: 'Lakeside Promenade',area: 'Powai',        mono: 'AU', hue: 152 },
  { id: 'orb-gh',  chain: 'Orbit Pictures',  name: 'Harbour Point',     area: 'Ghansoli',     mono: 'OP', hue: 275 },
  { id: 'vtg-mul', chain: 'Vantage Screens', name: 'Central Arcade',    area: 'Mulund',       mono: 'VS', hue: 210 },
  { id: 'lum-chb', chain: 'Lumen Multiplex', name: 'Eastern Galleria',  area: 'Chembur',      mono: 'LM', hue: 38 },
  { id: 'str-th',  chain: 'Starline',        name: 'Viviana Square',    area: 'Thane',        mono: 'SL', hue: 0 },
  { id: 'orb-vsh', chain: 'Orbit Pictures',  name: 'Inorbit Bay',       area: 'Vashi',        mono: 'OP', hue: 275 },
  { id: 'aur-jh',  chain: 'Aurora Cinemas',  name: 'Juhu Pier',         area: 'Juhu',         mono: 'AU', hue: 152 },
  { id: 'lum-gor', chain: 'Lumen Multiplex', name: 'Oberoi Avenue',     area: 'Goregaon',     mono: 'LM', hue: 38 },
];

export const FORMATS = ['IMAX 3D', 'IMAX 2D', '4DX 3D', 'ScreenX', 'Dolby Atmos 2D', '3D'];
export const LANGUAGES = ['English', 'Hindi', 'Tamil', 'Telugu'];
export const PERIODS = [
  { id: 'morning',   label: 'Morning',   from: 0,  to: 12 },
  { id: 'afternoon', label: 'Afternoon', from: 12, to: 16 },
  { id: 'evening',   label: 'Evening',   from: 16, to: 20 },
  { id: 'night',     label: 'Night',     from: 20, to: 24 },
];
const CATS = [
  { name: 'Classic',  price: [240, 320] },
  { name: 'Prime',    price: [380, 520] },
  { name: 'Recliner', price: [650, 950] },
];

// "Today" in the prototype and the dates bookings are open for
export const TODAY = new Date(2026, 11, 3);
export const OPEN = { from: 17, to: 20 };   // Dec 17 (paid previews) – Dec 20
export const DEFAULT_DATE = 18;

// The show the seat-selection screen (index.html) is built around
export const FEATURED = {
  day: 18, cinema: 'aur-lp', main: 2,
  times: [['10:15', 'IMAX 2D'], ['13:40', 'IMAX 2D'], ['20:30', 'IMAX 3D'], ['22:55', '4DX 3D'], ['23:50', 'IMAX 2D']],
  hall: { rows: 9, blocks: [4, 10, 4] },          // rows A–H + J, like the seat map
  pin: { y: 7, xs: [8, 9] },                      // H9–H10, the seat screen's best pair
};

function rng(seedStr) {
  let h = 2166136261;
  for (const c of seedStr) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  let s = h >>> 0 || 1;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}
const pick = (r, arr) => arr[Math.floor(r() * arr.length)];

// A hall layout: rows of blocks separated by aisles, with a sold-seat pattern
function makeHall(r, busy, fixed) {
  const layouts = [[4, 10, 4], [3, 12, 3], [5, 10, 5], [4, 12, 4], [2, 14, 2]];
  const blocks = fixed ? fixed.blocks : pick(r, layouts);
  const rows = fixed ? fixed.rows : 8 + Math.floor(r() * 6);
  const width = blocks.reduce((a, b) => a + b, 0);
  const taken = [];
  for (let y = 0; y < rows; y++) {
    const row = [];
    let x = 0;
    for (const n of blocks) {
      for (let i = 0; i < n; i++, x++) {
        const centre = 1 - Math.abs(x - (width - 1) / 2) / (width / 2);
        const sweet = 1 - Math.abs(y / (rows - 1) - 0.62) * 1.6;
        row.push(r() < busy * (0.35 + centre * 0.6 + Math.max(0, sweet) * 0.4));
      }
    }
    taken.push(row);
  }
  return { rows, blocks, width, taken };
}

const cache = new Map();
// All shows for one date (day of month, December 2026)
export function showsFor(day) {
  if (cache.has(day)) return cache.get(day);
  const list = [];
  if (day >= OPEN.from && day <= OPEN.to) {
    CINEMAS.forEach(c => {
      const r = rng(`${c.id}-${day}`);
      const n = 3 + Math.floor(r() * 5);
      let mins = (day === OPEN.from ? 18 : 6) * 60 + Math.floor(r() * 90);   // previews start in the evening
      for (let i = 0; i < n && mins < 24 * 60 - 30; i++) {
        const format = pick(r, FORMATS);
        const lang = r() < 0.7 ? 'English' : pick(r, LANGUAGES);
        const cat = CATS[Math.min(2, Math.floor(r() * 3.2))];
        const price = Math.round((cat.price[0] + r() * (cat.price[1] - cat.price[0])) / 10) * 10 + (format.startsWith('IMAX') || format.startsWith('4DX') ? 120 : 0);
        const busy = 0.25 + r() * 0.55 + (mins > 18 * 60 ? 0.12 : 0);
        const at = Math.round(mins / 5) * 5;   // cinemas schedule on 5-minute steps
        list.push({
          id: `${c.id}-${day}-${i}`, cinema: c, day, mins: at, format, lang,
          screen: 1 + Math.floor(r() * 9), cat: cat.name, price,
          hall: makeHall(r, busy),
        });
        mins += 150 + Math.floor(r() * 80);
      }
    });
  }
  if (day === FEATURED.day) {
    // Aurora · Lower Parel on 18 Dec mirrors the seat-selection screen exactly
    const c = CINEMAS.find(x => x.id === FEATURED.cinema), r = rng('featured');
    for (let i = list.length - 1; i >= 0; i--) if (list[i].cinema === c) list.splice(i, 1);
    FEATURED.times.forEach(([hhmm, format], i) => {
      const [h, m] = hhmm.split(':').map(Number), isMain = i === FEATURED.main;
      const hall = makeHall(r, isMain ? 0.45 : 0.3 + r() * 0.4, FEATURED.hall);
      if (isMain) FEATURED.pin.xs.forEach(x => { hall.taken[FEATURED.pin.y][x] = false; });
      list.push({ id: `${c.id}-${day}-${i}`, cinema: c, day, mins: h * 60 + m, format, lang: 'English',
        screen: 3, screenName: 'Audi 3', cat: isMain ? 'Prime' : 'Classic', price: isMain ? 380 : 240,
        hall, pin: isMain ? FEATURED.pin : null, featured: isMain });
    });
  }
  cache.set(day, list);
  return list;
}

export const fmtTime = m => {
  const h = Math.floor(m / 60), mm = String(m % 60).padStart(2, '0');
  return `${String(((h + 11) % 12) + 1).padStart(2, '0')}:${mm} ${h < 12 ? 'AM' : 'PM'}`;
};
export const fmt = n => '₹' + n.toLocaleString('en-IN');
export const periodOf = m => PERIODS.find(p => m / 60 >= p.from && m / 60 < p.to).id;
const ROWS = 'ABCDEFGHJKLMNOP';

// Best N seats together (same block, no aisle between), honouring the filters
export function bestSeats(show, n, { centreOnly, notTooClose }) {
  const { rows, blocks, width, taken } = show.hall;
  if (show.pin && n === show.pin.xs.length && show.pin.xs.every(x => !taken[show.pin.y][x]))
    return { y: show.pin.y, xs: show.pin.xs, score: 0.99, label: show.pin.xs.map(x => `${ROWS[show.pin.y]}${x + 1}`), quality: 'Excellent view' };
  let best = null;
  for (let y = 0; y < rows; y++) {
    if (notTooClose && y < Math.ceil(rows * 0.3)) continue;
    let x0 = 0;
    for (const len of blocks) {
      for (let i = 0; i + n <= len; i++) {
        const xs = Array.from({ length: n }, (_, k) => x0 + i + k);
        if (xs.some(x => taken[y][x])) continue;
        const mid = (xs[0] + xs[n - 1]) / 2, off = Math.abs(mid - (width - 1) / 2) / (width / 2);
        if (centreOnly && off > 0.34) continue;
        const depth = Math.abs(y / (rows - 1) - 0.62);
        const score = 1 - off * 0.65 - depth * 0.9;
        if (!best || score > best.score) best = { y, xs, score };
      }
      x0 += len;
    }
  }
  if (!best) return null;
  // seat numbers count from the left within the row, letters from the front
  return { ...best, label: best.xs.map(x => `${ROWS[best.y]}${x + 1}`), quality: best.score > 0.72 ? 'Excellent view' : best.score > 0.5 ? 'Great view' : 'Good view' };
}

export function freeCount(show) {
  return show.hall.taken.flat().filter(t => !t).length;
}
export function roomLabel(show) {
  const total = show.hall.taken.flat().length, f = freeCount(show) / total;
  return f > 0.5 ? ['Plenty of room', 'ok'] : f > 0.25 ? ['Filling fast', 'warn'] : ['Almost full', 'low'];
}
