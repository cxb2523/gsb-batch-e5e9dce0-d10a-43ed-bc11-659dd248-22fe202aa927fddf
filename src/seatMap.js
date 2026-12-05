import { CATS, fmt, seats, rows, state, rnd, reseed, TIMES, groupLabel, findGroup, selSeats, occupancy, applySoldPattern, markSold } from './data.js';
import { paintSeats, setView, viewStats, cam, layoutOffset, getViewSeat, syncOccupancy } from './scene.js';

// Seat grid, selection, preview strip, suggestions, mini-map and checkout.

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const $ = id => document.getElementById(id);
$('times').innerHTML = TIMES.map(([t, f, fill], i) => `<button class="time ${i===2?'on':''} ${fill?'fill':''}" data-i="${i}">${t}<small>${fill?'FILLING FAST':f}</small></button>`).join('');
$('times').onclick = e => { const b = e.target.closest('.time'); if (!b) return; document.querySelectorAll('.time').forEach(x => x.classList.toggle('on', x === b)); state.timeI = +b.dataset.i; reshuffle(); };
function reshuffle() {
  // Occupancy is the single source of truth: re-roll the sold pattern for the
  // new showtime, then invalidate everything derived from the old selection.
  applySoldPattern(7 + state.timeI * 7);
  resetBest();
  state.sel = []; state.hoverGroup = null; tip.style.opacity = 0;
  invalidateUpsell();
  cuedKey = '';
  if (state.mode === 'preview') exitPreview(); // leaves preview + renders
  else render();
  setView(null); // smooth fly back to the overview; never linger on an old-seat POV
}

// seat map
// "Bestseller": the best *available* seats by view score (centre of the
// sweet-spot rows). Re-derived whenever the occupancy version moves, so a
// showtime change or a completed booking can never leave a sold seat marked.
let bestVersion = -1;
function resetBest() { seats.forEach(s => delete s.best); bestVersion = -1; }
function markBest() {
  if (bestVersion === occupancy.version) return;
  bestVersion = occupancy.version;
  seats.forEach(s => delete s.best);
  const free = seats.filter(s => !s.taken);
  if (!free.length) return;
  const sc = free.map(s => [s, viewStats([s]).score]);
  const cut = sc.map(x => x[1]).sort((a,b) => b-a)[Math.floor(free.length * 0.18)] ?? Infinity;
  sc.forEach(([s, v]) => s.best = v >= cut);
}
const XICON = '<svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2.5 2.5l5 5M7.5 2.5l-5 5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';
let focusId = null;
function seatBtn(s, selSet, hovSet, strip=false) {
  const sel = selSet.has(s.id);
  const cls = ['s']; if (s.rec) cls.push('rec'); if (s.taken) cls.push('t'); else if (s.best) cls.push('best');
  if (sel) cls.push('sel'); else if (hovSet.has(s.id)) cls.push('h');
  const label = `Row ${s.row.id} seat ${s.num}, ${CATS[s.cat].name} ${fmt(CATS[s.cat].price)}, ${s.taken ? 'sold' : 'available'}${s.best && !s.taken ? ', bestseller' : ''}${sel ? ', selected' : ''}`;
  const tab = strip ? '' : ` tabindex="${s.id === focusId ? 0 : -1}"`;
  return `<button class="${cls.join(' ')}" data-id="${s.id}"${tab}${s.taken ? ' aria-disabled="true"' : ''} aria-pressed="${sel}" aria-label="${label}">${s.taken ? XICON : (sel || strip ? s.num : '')}</button>`;
}
function rowHtml(row, selSet, hovSet, extra='', strip=false) {
  return `<div class="row ${extra}"><span class="rl">${row.id}</span>${row.blocks.map((b, i) =>
    `<div class="blk">${b.map(s => seatBtn(s, selSet, hovSet, strip)).join('')}</div>${i < row.blocks.length-1 ? '<div class="gap"></div>' : ''}`).join('')}<span class="rl">${row.id}</span></div>`;
}
function renderMap() {
  if (!focusId || !seats.find(s => s.id === focusId)) focusId = state.sel[0] || seats.find(s => !s.taken)?.id;
  const selSet = new Set(state.sel), hovSet = new Set((state.hoverGroup||[]).map(s => s.id));
  let html = '', last = '';
  rows.forEach(row => {
    if (row.cat !== last) { const c = CATS[row.cat]; html += `<div class="cat"><span><b>${fmt(c.price)}</b> &nbsp;${c.name}</span><span>${row.cat==='recliner'?'Motorised · Blanket service':row.cat==='prime'?'Best view':'Front rows'}</span></div>`; last = row.cat; }
    html += rowHtml(row, selSet, hovSet);
  });
  $('map').innerHTML = html;
  requestAnimationFrame(drawMini);
}
// Preview seat strip: every row, vertically scrollable, snapping one active row to the centre
let stripRow = 4, stripSelKey = '';
function renderStrip() {
  const ss = selSeats();
  const key = state.sel.join(',');
  if (ss.length && key !== stripSelKey) stripRow = rows.indexOf(ss[0].row); // jump to a new selection's row
  stripSelKey = key;
  const selSet = new Set(state.sel), hovSet = new Set();
  const el = $('strip');
  el.innerHTML = rows.map((r, k) => rowHtml(r, selSet, hovSet, k === stripRow ? '' : 'ghost', true)).join('');
  scrollStripTo(stripRow, false);
  markStrip();
}
function stripPitch() { const r = $('strip').querySelector('.row'); return r ? r.offsetHeight : 30; }
function scrollStripTo(i, smooth = true) {
  const el = $('strip'); stripRow = clamp(i, 0, rows.length - 1);
  el.scrollTo({ top: stripRow * stripPitch(), behavior: smooth ? 'smooth' : 'instant' });
}
function markStrip() {
  const el = $('strip');
  [...el.children].forEach((r, k) => r.classList.toggle('ghost', k !== stripRow));
  const r = rows[stripRow], c = CATS[r.cat];
  $('rowtag').innerHTML = `<b>Row ${r.id}</b>· ${c.name} · ${fmt(c.price)}`;
  $('rUp').disabled = stripRow === 0; $('rDn').disabled = stripRow === rows.length - 1;
}
$('strip').addEventListener('scroll', () => {
  const i = clamp(Math.round($('strip').scrollTop / stripPitch()), 0, rows.length - 1);
  if (i !== stripRow) { stripRow = i; markStrip(); }
}, { passive:true });
$('rUp').onclick = () => scrollStripTo(stripRow - 1);
$('rDn').onclick = () => scrollStripTo(stripRow + 1);
function renderSummary() {
  const ss = selSeats();
  const total = ss.reduce((a, s) => a + CATS[s.cat].price, 0);
  const html = ss.length
    ? `<span><b>Row ${ss[0].row.id}</b> <span class="m">· Seats ${ss.map(s=>s.num).join('–')}</span></span><span class="m">${ss.length} × ${fmt(CATS[ss[0].cat].price)}</span>`
    : `<span class="m">Select ${state.tickets} seat${state.tickets>1?'s':''} — hover to preview the view</span><span></span>`;
  $('sum').innerHTML = html; $('sum2').innerHTML = html;
  const label = ss.length ? `Book seats · ${fmt(total)}` : 'Book seats';
  $('bBook').textContent = label; $('bBook2').textContent = label;
  $('bBook').disabled = $('bBook2').disabled = ss.length !== state.tickets;
  $('pvsub').textContent = `Fri 18 Dec · ${TIMES[state.timeI][0]} · Audi 3${ss.length ? ' · ' + groupLabel(ss) : ''}`;
}
function renderSteppers() {
  const html = `<button data-d="-1" aria-label="Fewer">−</button><span>${state.tickets} ticket${state.tickets>1?'s':''}</span><button data-d="1" aria-label="More">+</button>`;
  $('stepB').innerHTML = html; $('stepC').innerHTML = html;
}
// ---- floating mini-map: whole hall at a glance + where you are in the list
function drawMini() {
  const wrap = $('mapwrap'), mini = $('mini'), c = $('miniC');
  const overflow = wrap.scrollHeight > wrap.clientHeight + 6;
  mini.classList.toggle('on', overflow && state.mode === 'map');
  if (!overflow) return;
  const mapEl = $('map'), btns = mapEl.querySelectorAll('.s');
  const W = wrap.scrollWidth, H = wrap.scrollHeight;
  const cw = 66, ch = Math.round(cw * H / W);
  const dpr = devicePixelRatio || 1;
  c.width = cw * dpr; c.height = ch * dpr; c.style.height = ch + 'px';
  const g = c.getContext('2d'); g.scale(dpr, dpr); g.clearRect(0, 0, cw, ch);
  const k = cw / W;
  g.fillStyle = 'rgba(180,180,190,.5)'; g.fillRect(cw*0.15, 2, cw*0.7, 1.5); // screen
  btns.forEach(b => {
    const cl = b.classList;
    g.fillStyle = cl.contains('sel') ? '#1fc46e' : cl.contains('t') ? '#2c2c32' : cl.contains('best') ? '#d6dfda' : '#77777f';
    g.fillRect(b.offsetLeft * k, b.offsetTop * k, Math.max(1.4, b.offsetWidth * k), Math.max(1.4, b.offsetHeight * k));
  });
  mini.style.top = (wrap.offsetTop + 10) + 'px';
  syncMini();
}
function syncMini() {
  const wrap = $('mapwrap'), v = $('miniV'), c = $('miniC');
  const ch = c.offsetHeight, H = wrap.scrollHeight;
  v.style.top = (5 + wrap.scrollTop / H * ch) + 'px';
  v.style.height = Math.max(8, wrap.clientHeight / H * ch) + 'px';
}
$('mapwrap').addEventListener('scroll', syncMini, { passive:true });
{ // tap or drag on the mini-map to jump
  const mini = $('mini'); let on = false;
  const go = e => { const r = $('miniC').getBoundingClientRect(), w = $('mapwrap');
    const f = clamp((e.clientY - r.top) / r.height, 0, 1);
    w.style.scrollBehavior = on === 'drag' ? 'auto' : 'smooth';
    w.scrollTop = f * w.scrollHeight - w.clientHeight / 2; };
  mini.addEventListener('pointerdown', e => { on = 'tap'; mini.setPointerCapture(e.pointerId); go(e); });
  mini.addEventListener('pointermove', e => { if (on) { on = 'drag'; go(e); } });
  mini.addEventListener('pointerup', () => { on = false; $('mapwrap').style.scrollBehavior = 'smooth'; });
}
new ResizeObserver(() => drawMini()).observe($('mapwrap'));
$('panel').addEventListener('transitionend', drawMini);

/* ---------- Best available + better-seat upsell ---------- */
function allGroups() {
  const seen = new Set(), out = [];
  seats.forEach(s => { const g = findGroup(s); if (!g || seen.has(g[0].id)) return; seen.add(g[0].id);
    out.push({ g, st: viewStats(g), price: CATS[g[0].cat].price }); });
  return out;
}
function bestGroup() {
  let b = null;
  allGroups().forEach(o => { if (!b || o.st.score > b.st.score || (o.st.score === b.st.score && o.price < b.price)) b = o; });
  return b;
}
// For side / front picks: the cheapest group of the same size with a clearly better view
function suggestion(arr) {
  if (!arr.length) return null;
  const cur = viewStats(arr);
  if (cur.score >= 75) return null;
  const c = allGroups().filter(o => o.st.score >= Math.max(cur.score + 15, 75));
  if (!c.length) return null;
  c.sort((a, b) => (a.price - b.price) || (b.st.score - a.st.score));
  return { ...c[0], cur, extra: c[0].price - CATS[arr[0].cat].price };
}
function renderBest() {
  const b = bestGroup(), btn = $('bBest');
  const ss = selSeats();
  const already = b && ss.length && b.g.every(s => state.sel.includes(s.id));
  // shown only before any seats are chosen; after that, "Switch to better seats?" covers it
  btn.hidden = !b || ss.length > 0;
  const n = state.tickets;
  btn.innerHTML = `<span class="bz"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M13 2L4 14h7l-1 8 9-12h-7z"/></svg></span><span>Choose the best ${n > 1 ? n + ' seats' : 'seat'} for me</span>`;
  btn.removeAttribute('aria-label');
}
let upsDismissed = '', upsShownKey = '', upsTimer = 0;
// Invalidate a pending/visible upsell outright (showtime change, booking complete).
// Without this a timer armed for the old selection could pop its prompt back up.
function invalidateUpsell() {
  clearTimeout(upsTimer); upsTimer = 0;
  upsDismissed = ''; upsShownKey = '';
  $('ups').classList.remove('show'); $('ups').innerHTML = ''; $('ups2').innerHTML = '';
}
function renderUpsell() {
  const ss = selSeats(), sug = suggestion(ss), key = state.sel.join(',');
  if (!sug || upsDismissed === key) { clearTimeout(upsTimer); $('ups').classList.remove('show'); $('ups').innerHTML = ''; $('ups2').innerHTML = ''; return; }
  const why = sug.cur.off > 18 ? 'You’ll be watching at a steep side angle.' : sug.cur.hfov > 60 ? 'You’ll be very close to the screen.' : 'The view from there is limited.';
  const extra = sug.extra > 0 ? `+${fmt(sug.extra)} per ticket` : sug.extra < 0 ? `${fmt(-sug.extra)} cheaper per ticket` : 'the same price';
  const ids = sug.g.map(s => s.id).join(',');
  const info = `${why} ${groupLabel(sug.g)} has a better view, ${extra}.`;
  const line = `<span>Switch to better seats?</span><button data-switch="${ids}" title="${info}" aria-label="Switch to better seats: ${info}">Switch</button><button class="x2" data-keep aria-label="No thanks, keep my seats">✕</button>`;
  $('ups').innerHTML = `<div><div class="ups2 inpanel" role="region" aria-label="Better seats available">${line}</div></div>`;
  // same selection already revealed: keep it visible; new selection: reveal after the Preview cue (2.1s) + a beat
  if (upsShownKey === key) $('ups').classList.add('show');
  else {
    $('ups').classList.remove('show'); clearTimeout(upsTimer);
    upsTimer = setTimeout(() => { if (state.sel.join(',') === key) { upsShownKey = key; $('ups').classList.add('show'); } }, 3500);
  }
  $('ups2').innerHTML = `<div class="ups2" role="region" aria-label="Better seats available">${line}</div>`;
}
const scoreWord = s => s >= 85 ? 'Sweet spot' : s >= 65 ? 'Great' : s >= 45 ? 'Good' : 'Poor';
let toastT = 0;
function toast(m) { const t = $('toast'); t.textContent = m; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 2600); }
let cuedKey = '';
function cuePreview() {
  const btn = $('bPrev'), key = state.sel.join(',');
  btn.classList.toggle('cue', !!key);
  if (!key || key === cuedKey) { if (!key) cuedKey = ''; return; }
  cuedKey = key;
  btn.classList.remove('sweep'); void btn.offsetWidth; btn.classList.add('sweep'); // restart the one-shot
}
function selectGroup(g, msg) {
  const keep = $('map').contains(document.activeElement);
  state.sel = g ? g.map(s => s.id) : []; state.hoverGroup = null; tip.style.opacity = 0;
  if (g) focusId = g[0].id;
  document.body.classList.remove('expanded');
  render(); setView(state.sel.length ? selSeats() : null);
  if (keep) { const b = $('map').querySelector(`[data-id="${focusId}"]`); b && b.focus({ preventScroll:true }); }
  if (msg) toast(msg);
}
$('bBest').onclick = () => { const b = bestGroup(); if (b) selectGroup(b.g); };
document.addEventListener('click', e => {
  const sw = e.target.closest('[data-switch]');
  if (sw) { selectGroup(sw.dataset.switch.split(',').map(id => seats.find(s => s.id === id)), 'Switched to the better view'); return; }
  if (e.target.closest('[data-keep]')) { upsDismissed = state.sel.join(','); renderUpsell(); }
});

function render() {
  // Occupancy is the source of truth: refresh the 3D surfaces first, then the
  // DOM overlays derived from the same flags.
  syncOccupancy();
  markBest();
  renderMap(); renderStrip(); renderSummary(); renderSteppers(); renderBest(); renderUpsell();
  paintSeats(); cuePreview();
}
render();

// stepper
document.addEventListener('click', e => {
  const b = e.target.closest('.stepper button'); if (!b) return;
  state.tickets = clamp(state.tickets + +b.dataset.d, 1, 8);
  // try to keep the current selection by re-fitting the group
  const ss = selSeats();
  if (ss.length) { const g = findGroup(ss[0]); state.sel = g ? g.map(s => s.id) : []; if (!g) toast(`No ${state.tickets} seats together there — pick again or use Best available`); }
  render(); setView(state.sel.length ? selSeats() : null);
});

// seat hover/click (map + strip)
const tip = $('tip');
let hoverTimer = 0;
function onSeatHover(e) {
  const b = e.target.closest('.s');
  if (!b) return;
  const s = seats.find(q => q.id === b.dataset.id);
  if (s.taken) return;
  const g = findGroup(s);
  state.hoverGroup = g;
  document.querySelectorAll('#map .s.h, #strip .s.h').forEach(x => x.classList.remove('h'));
  if (g) g.forEach(q => document.querySelectorAll(`[data-id="${q.id}"]`).forEach(el => !el.classList.contains('sel') && el.classList.add('h')));
  const r = b.getBoundingClientRect();
  tip.style.left = r.left + r.width/2 + 'px'; tip.style.top = r.top + 'px';
  tip.innerHTML = g ? `${groupLabel(g)}<small>${fmt(CATS[s.cat].price * g.length)}</small>` : `No ${state.tickets} seats together here`;
  tip.style.opacity = 1;
  paintSeats();
  // hover only highlights in the zoomed-out view; camera moves on selection
  if (state.mode === 'map' && getViewSeat() && !state.sel.length) setView(null);
}
function onSeatLeave(e) {
  if (e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('.s')) return;
  tip.style.opacity = 0; state.hoverGroup = null;
  document.querySelectorAll('.s.h').forEach(x => x.classList.remove('h'));
  paintSeats();
}
function onSeatClick(e) {
  const b = e.target.closest('.s'); if (!b) return;
  const s = seats.find(q => q.id === b.dataset.id);
  if (s.taken) { toast(`Row ${s.row.id} seat ${s.num} is sold`); return; }
  if (state.sel.includes(s.id)) { selectGroup(null); return; }
  const g = findGroup(s); if (!g) { toast(`No ${state.tickets} seats together there`); return; }
  selectGroup(g);
}
// keyboard: one tab stop for the grid, arrow keys move between seats
$('map').addEventListener('focusin', e => { const b = e.target.closest('.s'); if (b) { focusId = b.dataset.id; onSeatHover({ target: b }); } });
$('map').addEventListener('focusout', e => { if (!$('map').contains(e.relatedTarget)) onSeatLeave({ relatedTarget: null }); });
$('map').addEventListener('keydown', e => {
  const b = e.target.closest('.s'); if (!b) return;
  const s = seats.find(q => q.id === b.dataset.id); let t = null;
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') t = s.row.seats[s.row.seats.indexOf(s) + (e.key === 'ArrowLeft' ? -1 : 1)];
  else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    const r = rows[rows.indexOf(s.row) + (e.key === 'ArrowUp' ? -1 : 1)];
    if (r) t = r.seats.reduce((a, c) => Math.abs(c.x - s.x) < Math.abs(a.x - s.x) ? c : a);
  } else if (e.key === 'Home') t = s.row.seats[0];
  else if (e.key === 'End') t = s.row.seats[s.row.seats.length - 1];
  if (!t) return;
  e.preventDefault();
  b.tabIndex = -1;
  const nb = $('map').querySelector(`[data-id="${t.id}"]`); nb.tabIndex = 0; nb.focus(); nb.scrollIntoView({ block:'nearest' });
});
$('grab').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); document.body.classList.toggle('expanded'); } });
for (const el of [$('map'), $('strip')]) {
  el.addEventListener('pointerover', onSeatHover);
  el.addEventListener('pointerout', onSeatLeave);
  el.addEventListener('click', onSeatClick);
}

// mode switching
function enterPreview() {
  state.mode = 'preview'; document.body.classList.add('preview');
  if (!state.sel.length) {
    // auto-pick the best available group for a delightful first look
    let best = null, bs = -1;
    seats.forEach(s => { const g = findGroup(s); if (g) { const sc = viewStats(g).score; if (sc > bs) { bs = sc; best = g; } } });
    if (best) state.sel = best.map(s => s.id);
  }
  render(); setView(selSeats()); layoutOffset();
  cam.tYaw = cam.tPitch = 0;
  $('look').classList.add('show'); setTimeout(() => $('look').classList.remove('show'), 3200);
}
function exitPreview() {
  state.mode = 'map'; document.body.classList.remove('preview');
  cam.tYaw = cam.tPitch = 0; layoutOffset(); render();
}
$('bPrev').onclick = enterPreview;
// bottom sheet: tap or swipe the grabber to expand / collapse (phones)
{ let y0 = null; const g = $('grab');
  g.addEventListener('pointerdown', e => { y0 = e.clientY; g.setPointerCapture(e.pointerId); });
  g.addEventListener('pointerup', e => { if (y0 === null) return; const dy = e.clientY - y0; y0 = null;
    if (Math.abs(dy) < 8) document.body.classList.toggle('expanded');
    else document.body.classList.toggle('expanded', dy < 0); });
}
$('bSeats').onclick = exitPreview;
addEventListener('keydown', e => { if (e.key === 'Escape') { if ($('sheet').classList.contains('on')) closeSheet(); else if (state.mode === 'preview') exitPreview(); } });

// checkout
function openSheet() {
  const ss = selSeats(); if (!ss.length) return;
  const sub = ss.reduce((a, s) => a + CATS[s.cat].price, 0);
  const fee = Math.round(sub * 0.06), gst = Math.round(fee * 0.18);
  $('card').innerHTML = `
    <div style="position:relative"><h3>Review booking</h3><button class="x" onclick="closeSheet()" aria-label="Close"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#888" stroke-width="2"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
    <p class="sub">Seats are held for 8:00 minutes</p>
    <div class="mini"><img src="${import.meta.env.BASE_URL}assets/doom.gif" alt=""><div><b>Avengers: Doomsday · IMAX 3D</b><p>Fri 18 Dec · 08:30 PM · Audi 3</p><p>${CATS[ss[0].cat].name} · ${groupLabel(ss)}</p></div></div>
    <div class="ln"><span>${ss.length} × ${CATS[ss[0].cat].name} ticket</span><span>${fmt(sub)}</span></div>
    <div class="ln"><span>Convenience fee</span><span>${fmt(fee)}</span></div>
    <div class="ln"><span>GST on fee (18%)</span><span>${fmt(gst)}</span></div>
    <div class="ln tot"><span>To pay</span><span>${fmt(sub+fee+gst)}</span></div>
    <button class="bt pri" id="pay">Pay ${fmt(sub+fee+gst)}</button>`;
  $('sheet').classList.add('on');
  $('pay').onclick = () => {
    $('pay').innerHTML = '<span class="spin"></span>';
    setTimeout(() => showTicket(ss, sub+fee+gst), 1400);
  };
}
function qr() {
  let s = ''; const n = 21; reseed(99 + state.sel.join('').length);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const finder = (x<7&&y<7)||(x>=n-7&&y<7)||(x<7&&y>=n-7);
    let on = finder ? ((x%(n-7)===0||x%(n-7)===6||y%(n-7)===0||y%(n-7)===6||(x%(n-7)>=2&&x%(n-7)<=4&&y%(n-7)>=2&&y%(n-7)<=4))) : rnd() < .48;
    if (finder && x>=n-7) { const lx = x-(n-7); on = lx===0||lx===6||y%(n-7)===0||y%(n-7)===6||(lx>=2&&lx<=4&&(y%(n-7))>=2&&(y%(n-7))<=4); }
    if (on) s += `<rect x="${x}" y="${y}" width="1.02" height="1.02"/>`;
  }
  return `<svg viewBox="0 0 ${n} ${n}" fill="#000">${s}</svg>`;
}
function showTicket(ss, total) {
  $('card').innerHTML = `<div class="tk">
    <div class="ok"><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6"><path d="M5 12l5 5L20 7"/></svg></div>
    <h3>You're in. Enjoy the show!</h3>
    <p class="sub" style="margin-bottom:0">Booking ID · AUR${Math.floor(100000 + Math.random()*900000)}</p>
    <div class="qr">${qr()}</div>
    <p class="sub">Show this at the entrance</p>
    <div class="perf"></div>
    <div class="ln" style="margin-top:14px"><span>${groupLabel(ss)}</span><span>${CATS[ss[0].cat].name}</span></div>
    <div class="ln"><span>Fri 18 Dec · 08:30 PM</span><span>Audi 3</span></div>
    <div class="ln tot"><span>Paid</span><span>${fmt(total)}</span></div>
    <button class="bt pri" onclick="closeSheet(true)">Done</button></div>`;
}
window.closeSheet = (done) => {
  $('sheet').classList.remove('on');
  if (done === true) { ss_markSold(); }
};
// Booking complete: the purchased seats become part of the occupancy source of
// truth. Mark them sold *before* touching the selection so every derived surface
// (grid, strip, 3D colours, audience, bestseller, camera) refreshes from the
// same, already-updated flags — and the camera flies back to the overview rather
// than lingering on a now-sold seat.
function ss_markSold() {
  markSold(state.sel);
  state.sel = []; state.hoverGroup = null; tip.style.opacity = 0;
  invalidateUpsell();
  cuedKey = '';
  clearTimeout(upsTimer);
  if (state.mode === 'preview') exitPreview(); // exitPreview -> state.mode = map + render
  else render();
  setView(null);
  layoutOffset();
}
$('bBook').onclick = openSheet; $('bBook2').onclick = openSheet;
$('sheet').onclick = e => { if (e.target === $('sheet')) closeSheet(); };
