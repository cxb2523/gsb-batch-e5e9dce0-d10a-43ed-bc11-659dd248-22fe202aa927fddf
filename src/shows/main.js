import './shows.css';
import { MOVIE, CINEMAS, FORMATS, LANGUAGES, PERIODS, TODAY, OPEN, DEFAULT_DATE, FEATURED,
         showsFor, fmtTime, fmt, periodOf, bestSeats, freeCount, roomLabel } from './data.js';

const $ = id => document.getElementById(id);
const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const PRICES = [null, 750, 1200, 3200];
const favKey = 'favCinemas';

const state = {
  day: DEFAULT_DATE, period: null, tab: 'best', seats: 2,
  centreOnly: true, notTooClose: true, maxPrice: null,
  lang: 'all', format: 'all', sort: 'best', q: '',
  fav: new Set(JSON.parse(localStorage.getItem(favKey) || '[]')),
};

/* ---------- hero ---------- */
$('title').textContent = MOVIE.title;
$('sub').textContent = `Showtimes & best seats in ${MOVIE.city}`;
$('cert').textContent = MOVIE.cert;
$('runtime').textContent = MOVIE.runtime;
$('genres').textContent = MOVIE.genres;
$('likes').textContent = `${MOVIE.likes} Likes`;

/* ---------- poster: the trailer GIF plays exactly once, then the poster holds for 5s, repeat ---------- */
{
  const box = $('poster'), clip = $('posterClip'), GIF = './assets/doom.gif', POSTER_MS = 5000;
  // one loop of a GIF = sum of its frame delays (Graphic Control Extensions, in 1/100 s)
  const gifLength = buf => {
    const d = new Uint8Array(buf); let t = 0;
    for (let i = 0; i < d.length - 5; i++)
      if (d[i] === 0x21 && d[i + 1] === 0xF9 && d[i + 2] === 0x04) { t += (d[i + 4] | d[i + 5] << 8) || 10; i += 7; }
    return t * 10;   // ms
  };
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
    fetch(GIF).then(r => r.arrayBuffer()).then(buf => {
      const once = gifLength(buf) || 3000;
      const url = URL.createObjectURL(new Blob([buf], { type: 'image/gif' }));
      let n = 0;
      const cycle = () => {
        clip.src = `${url}#${++n}`;         // fresh URL restarts the GIF from its first frame
        box.classList.add('playing');
        setTimeout(() => box.classList.remove('playing'), Math.max(400, once - 600)); // fade out as the loop ends, so it never restarts on screen
        setTimeout(cycle, once + POSTER_MS);
      };
      cycle();
    }).catch(() => {});
  }
}

/* ---------- derived lists ---------- */
const filters = () => ({ centreOnly: state.centreOnly, notTooClose: state.notTooClose });
function baseShows() {   // date + language + format + search (not time-of-day)
  const q = state.q.trim().toLowerCase();
  return showsFor(state.day).filter(s =>
    (state.lang === 'all' || s.lang === state.lang) &&
    (state.format === 'all' || s.format === state.format) &&
    (!q || `${s.cinema.chain} ${s.cinema.name} ${s.cinema.area}`.toLowerCase().includes(q)));
}
function visibleShows() {
  return baseShows().filter(s => periodOf(s.mins) === state.period && (!state.maxPrice || s.price <= state.maxPrice));
}
function pickDefaultPeriod() {
  if (!state.period) { const f = showsFor(state.day).find(s => s.featured); if (f) state.period = periodOf(f.mins); }
  const counts = PERIODS.map(p => baseShows().filter(s => periodOf(s.mins) === p.id).length);
  if (!state.period || !counts[PERIODS.findIndex(p => p.id === state.period)]) {
    const i = counts.findIndex(c => c > 0);
    state.period = PERIODS[i >= 0 ? i : 0].id;
  }
}

/* ---------- stats card ---------- */
function renderStats() {
  const day = showsFor(state.day);
  const cinemas = new Set(day.map(s => s.cinema.id)).size;
  const from = day.length ? Math.min(...day.map(s => s.price)) : 0;
  const formats = [...new Set(day.map(s => s.format))];
  let top = null;
  day.forEach(s => { const b = bestSeats(s, state.seats, filters()); if (b && (!top || b.score > top.b.score)) top = { s, b }; });
  $('stats').innerHTML = `
    <div class="nums">
      <div><b>${day.length}</b><span>Shows</span></div>
      <div><b>${cinemas}</b><span>Cinemas</span></div>
      <div><b>${from ? fmt(from) : '—'}</b><span>From</span></div>
    </div>
    <div class="fchips">${formats.map(f => `<span>${f}</span>`).join('')}</div>
    <p class="bestnow">${top
      ? `Best right now: <b>${top.b.label.join(', ')}</b> at ${top.s.cinema.chain}: ${top.s.cinema.name}, ${fmtTime(top.s.mins)}`
      : 'No shows on this date yet.'}</p>`;
}

/* ---------- dates & periods ---------- */
function dateButtons() {
  const out = [];
  // start at release (first bookable date); later dates show greyed until bookings open
  for (let d = OPEN.from; d <= 23; d++) {
    const date = new Date(2026, 11, d), open = d >= OPEN.from && d <= OPEN.to;
    out.push(`<button class="date${d === state.day ? ' on' : ''}${open ? '' : ' off'}" data-day="${d}" role="radio" aria-checked="${d === state.day}" ${open ? '' : 'aria-disabled="true"'}>
      <small>${d === TODAY.getDate() ? 'Today' : DAY[date.getDay()]}</small><b>${d}</b><small>Dec</small></button>`);
  }
  return out.join('');
}
function periodButtons() {
  return PERIODS.map(p => {
    const n = baseShows().filter(s => periodOf(s.mins) === p.id).length;
    return `<button class="period${p.id === state.period ? ' on' : ''}" data-period="${p.id}" role="radio" aria-checked="${p.id === state.period}" ${n ? '' : 'disabled'}>${p.label}<span>${n}</span></button>`;
  }).join('');
}
function renderPickers() {
  $('dates').innerHTML = $('datesM').innerHTML = dateButtons();
  $('periods').innerHTML = $('periodsM').innerHTML = periodButtons();
  const p = PERIODS.find(x => x.id === state.period);
  $('summaryText').textContent = `${state.day} Dec · ${state.lang === 'all' ? 'All languages' : state.lang} · ${p.label} · ${state.seats} seat${state.seats > 1 ? 's' : ''}`;
}

/* ---------- sidebar (also rendered in the phone filter sheet) ---------- */
const stepper = () => `<button data-step="-1" aria-label="Fewer seats">−</button><span aria-live="polite">${state.seats}</span><button data-step="1" aria-label="More seats">+</button>`;
const toggle = (key, title, desc) => `<label class="tg"><input type="checkbox" data-toggle="${key}" ${state[key] ? 'checked' : ''} /><i aria-hidden="true"></i><span><b>${title}</b><small>${desc}</small></span></label>`;
function sideHtml(full) {
  return `
    <div class="card">
      <div class="together"><div><b>Seats together</b><small>Side by side, no aisle between</small></div><div class="stepper">${stepper()}</div></div>
      <hr/>
      ${toggle('centreOnly', 'Centre seats only', 'No side seats — within the middle of the hall')}
      ${toggle('notTooClose', 'Not too close', 'Skip rows where the screen overflows your view')}
      ${full ? `<hr/>
      <p class="cap">Price per ticket</p>
      <div class="chips">${PRICES.map(p => `<button class="chip${state.maxPrice === p ? ' on' : ''}" data-price="${p ?? ''}">${p ? '≤ ' + fmt(p) : 'Any'}</button>`).join('')}</div>
      <p class="cap">Cinemas</p>
      <p class="hint"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 21s-7-4.5-9.5-9A5.5 5.5 0 0112 6a5.5 5.5 0 019.5 6c-2.5 4.5-9.5 9-9.5 9z"/></svg>Tap the heart on a cinema to keep it as a favourite</p>
      <div class="chips col">${CINEMAS.map(c => `<button class="chip${state.q === c.name ? ' on' : ''}" data-cinema="${c.name}">${state.fav.has(c.id) ? '♥ ' : ''}${c.chain}: ${c.name}</button>`).join('')}</div>` : ''}
    </div>`;
}
function renderSide() {
  $('side').innerHTML = sideHtml(true);
  $('sideM').innerHTML = sideHtml(true);
  $('stepM').innerHTML = stepper();
}

/* ---------- dropdowns ---------- */
const DD = {
  lang:   { label: 'Language & format', opts: [['all', 'All languages'], ...LANGUAGES.map(l => [l, l])] },
  format: { label: 'Special formats',   opts: [['all', 'All formats'], ...FORMATS.map(f => [f, f])] },
  sort:   { label: 'Sort by',           opts: [['best', 'Best view first'], ['time', 'Earliest first'], ['price', 'Price: low to high']] },
};
function renderDropdowns() {
  document.querySelectorAll('.dd').forEach(el => {
    const key = el.dataset.dd, d = DD[key], cur = state[key];
    const active = key !== 'sort' && cur !== 'all';
    el.innerHTML = `<button class="ddbtn${active ? ' on' : ''}" aria-haspopup="listbox" aria-expanded="false">${active ? d.opts.find(o => o[0] === cur)[1] : d.label}<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></button>
      <div class="menu" role="listbox">${d.opts.map(([v, t]) => `<button role="option" aria-selected="${v === cur}" data-set="${key}" data-val="${v}">${t}</button>`).join('')}</div>`;
  });
}

/* ---------- mini seat map ---------- */
function miniMap(show, best) {
  const { rows, blocks, taken } = show.hall, gap = 1.4, cell = 1, step = 1.35;
  const pick = new Set(best ? best.xs.map(x => `${best.y}-${x}`) : []);
  let w = 0, rects = '';
  for (let y = 0; y < rows; y++) {
    let px = 0, x = 0;
    blocks.forEach((len, b) => {
      for (let i = 0; i < len; i++, x++) {
        const k = `${y}-${x}`, cls = pick.has(k) ? 'p' : taken[y][x] ? 't' : 'f';
        rects += `<rect class="${cls}" x="${(px * step).toFixed(2)}" y="${(y * step).toFixed(2)}" width="${cell}" height="${cell}" rx=".22"/>`;
        px++;
      }
      if (b < blocks.length - 1) px += gap;
    });
    w = Math.max(w, px);
  }
  const W = w * step, H = rows * step + 1.6;
  return `<svg class="mm" viewBox="-.3 -.3 ${W.toFixed(1)} ${(H + .6).toFixed(1)}" aria-hidden="true">${rects}<rect class="scr" x="${(W * 0.2).toFixed(1)}" y="${(H - 0.4).toFixed(1)}" width="${(W * 0.6).toFixed(1)}" height=".35" rx=".17"/></svg>`;
}

/* ---------- results ---------- */
const logo = c => `<span class="logo" style="--h:${c.hue}" aria-hidden="true">${c.mono}</span>`;
const seatsUrl = (s, b) => `./index.html?show=${encodeURIComponent(s.id)}${b ? '&seats=' + b.label.join(',') : ''}`;
function card(s, b, featured) {
  const [room, tone] = roomLabel(s), fav = state.fav.has(s.cinema.id);
  return `<article class="show${featured ? ' featured' : ''}" aria-label="${s.cinema.chain} ${s.cinema.name}, ${fmtTime(s.mins)}, best seats ${b.label.join(' and ')}">
    <div class="head">${logo(s.cinema)}
      <div class="who"><p class="chain">${s.cinema.chain}</p><h3>${s.cinema.name}</h3><p class="where">${s.cinema.area} · ${s.lang} · ${s.format} · ${s.screenName || 'Screen ' + s.screen}</p></div>
      <button class="heart${fav ? ' on' : ''}" data-fav="${s.cinema.id}" aria-pressed="${fav}" aria-label="${fav ? 'Remove' : 'Add'} ${s.cinema.name} ${fav ? 'from' : 'to'} favourites"><svg width="18" height="18" viewBox="0 0 24 24" fill="${fav ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2"><path d="M12 21s-7-4.5-9.5-9A5.5 5.5 0 0112 6a5.5 5.5 0 019.5 6c-2.5 4.5-9.5 9-9.5 9z"/></svg></button>
    </div>
    <div class="when"><b>${fmtTime(s.mins)}</b><span class="room ${tone}">${room}</span></div>
    <p class="price">${s.cat} · ${fmt(s.price * state.seats)} for ${state.seats} · ${freeCount(s)} free</p>
    <div class="pick">
      <div class="pt"><span class="tag">${featured ? 'Best match' : 'Best seats'}</span><b>${b.label.length > 1 ? `${b.label[0]}–${b.label[b.label.length - 1]}` : b.label[0]}</b><span class="q">${b.quality}</span></div>
      ${miniMap(s, b)}
    </div>
    <div class="foot"><span>Seat preview in 3D</span><a class="go" href="${seatsUrl(s, b)}">View seats<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg></a></div>
  </article>`;
}
function renderList() {
  const shows = visibleShows();
  const p = PERIODS.find(x => x.id === state.period);
  if (state.tab === 'all') {
    const by = new Map();
    shows.forEach(s => { if (!by.has(s.cinema.id)) by.set(s.cinema.id, []); by.get(s.cinema.id).push(s); });
    const groups = [...by.values()].sort((a, b) => (state.fav.has(b[0].cinema.id) - state.fav.has(a[0].cinema.id)) || a[0].cinema.name.localeCompare(b[0].cinema.name));
    $('status').innerHTML = `<i class="live"></i><b>${shows.length}</b> ${p.label.toLowerCase()} shows at <b>${groups.length}</b> cinemas`;
    $('list').className = 'list all';
    $('list').innerHTML = groups.length ? groups.map(g => `<article class="cin">
        <div class="head">${logo(g[0].cinema)}<div class="who"><p class="chain">${g[0].cinema.chain}</p><h3>${g[0].cinema.name}</h3><p class="where">${g[0].cinema.area}</p></div></div>
        <div class="times">${g.map(s => { const [, tone] = roomLabel(s); return `<a class="time ${tone}" href="${seatsUrl(s, bestSeats(s, state.seats, filters()))}"><b>${fmtTime(s.mins)}</b><small>${s.format} · ${s.lang}</small></a>`; }).join('')}</div>
      </article>`).join('') : empty();
    return;
  }
  const scored = shows.map(s => ({ s, b: bestSeats(s, state.seats, filters()) }));
  const good = scored.filter(x => x.b);
  const sorters = { best: (a, b) => b.b.score - a.b.score, time: (a, b) => a.s.mins - b.s.mins, price: (a, b) => a.s.price - b.s.price };
  good.sort((a, b) => (b.s.featured === true) - (a.s.featured === true) || (state.fav.has(b.s.cinema.id) - state.fav.has(a.s.cinema.id)) || sorters[state.sort](a, b));
  const without = scored.length - good.length;
  $('status').innerHTML = `<i class="live"></i><b>${scored.length}</b> ${p.label.toLowerCase()} shows: <b>${good.length}</b> with ${state.seats} great seat${state.seats > 1 ? 's' : ''} together${without ? ` <span class="dim">· ${without} without ${state.seats} together that fit</span>` : ''}`;
  $('list').className = 'list best';
  $('list').innerHTML = good.length ? good.map((x, i) => card(x.s, x.b, i === 0)).join('') : empty();
}
const empty = () => `<div class="empty"><b>No shows match</b><p>Try another time of day, fewer seats together, or turn off "Centre seats only".</p></div>`;

/* ---------- render all ---------- */
function render() {
  pickDefaultPeriod();
  renderStats(); renderPickers(); renderSide(); renderDropdowns(); renderList();
}
render();

/* ---------- events ---------- */
const save = () => localStorage.setItem(favKey, JSON.stringify([...state.fav]));
let toastT = 0;
function toast(m) { const t = $('toast'); t.textContent = m; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 2400); }

document.addEventListener('click', e => {
  const t = e.target.closest('button, a');
  if (!e.target.closest('.dd')) document.querySelectorAll('.dd.open').forEach(d => { d.classList.remove('open'); d.querySelector('.ddbtn').setAttribute('aria-expanded', 'false'); });
  if (!t) return;
  if (t.dataset.day) { if (t.classList.contains('off')) { toast('Bookings for this date aren’t open yet'); return; } state.day = +t.dataset.day; state.period = null; render(); return; }
  if (t.dataset.period) { state.period = t.dataset.period; render(); return; }
  if (t.dataset.tab) {
    state.tab = t.dataset.tab;
    document.querySelectorAll('[data-tab]').forEach(b => b.setAttribute('aria-selected', String(b === t)));
    renderList();
    // visible feedback even when the tab was already active: bring the results into view and fade the list in
    const list = $('list'), top = document.querySelector('.results').getBoundingClientRect().top;
    list.classList.remove('swap'); void list.offsetWidth; list.classList.add('swap');
    if (top < 0 || top > innerHeight * 0.6) document.querySelector('.results').scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  if (t.dataset.step) { state.seats = Math.max(1, Math.min(8, state.seats + +t.dataset.step)); render(); return; }
  if ('price' in t.dataset) { state.maxPrice = t.dataset.price ? +t.dataset.price : null; render(); return; }
  if (t.dataset.cinema) { state.q = state.q === t.dataset.cinema ? '' : t.dataset.cinema; $('q').value = state.q; render(); return; }
  if (t.dataset.fav) { const id = t.dataset.fav; state.fav.has(id) ? state.fav.delete(id) : state.fav.add(id); save(); render(); return; }
  if (t.classList.contains('ddbtn')) { const d = t.parentElement, open = !d.classList.contains('open'); d.classList.toggle('open', open); t.setAttribute('aria-expanded', String(open)); return; }
  if (t.dataset.set) { state[t.dataset.set] = t.dataset.val; render(); return; }
  if (t.id === 'summary') { openSheet('sheetPick'); return; }
  if (t.id === 'filterBtn') { openSheet('sheetFilter'); return; }
  if ('close' in t.dataset) { closeSheets(); return; }
  if (t.id === 'allMovies') { location.href = './movies.html'; return; }
  if (t.id === 'city') { toast('Showing Mumbai — more cities coming soon'); return; }
});
document.addEventListener('change', e => {
  const k = e.target.dataset.toggle; if (!k) return;
  state[k] = e.target.checked; render();
});
$('q').addEventListener('input', e => { state.q = e.target.value; render(); });

function openSheet(id) { $(id).classList.add('on'); document.body.style.overflow = 'hidden'; }
function closeSheets() { document.querySelectorAll('.sheet.on').forEach(s => s.classList.remove('on')); document.body.style.overflow = ''; }
document.querySelectorAll('.sheet').forEach(s => s.addEventListener('click', e => { if (e.target === s) closeSheets(); }));
addEventListener('keydown', e => { if (e.key === 'Escape') { closeSheets(); document.querySelectorAll('.dd.open').forEach(d => d.classList.remove('open')); } });
