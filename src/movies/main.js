import './movies.css';

// The featured film links into the booking flow; the rest fill out a realistic
// listing (fictional titles with designed typographic posters) and aren't clickable.
const MOVIES = [
  { title: 'Avengers: Doomsday', cert: 'UA16+', lang: 'English', genres: ['Action', 'Adventure', 'Fantasy'], likes: '1.2M+', poster: './assets/movie-poster.avif', href: './shows.html' },
  { title: 'Monsoon Letters',   cert: 'U',     lang: 'Hindi',     genres: ['Drama', 'Romance'],   likes: '312K+', art: { a: '#1f3b4d', b: '#7fa7b5', font: 'play',  ink: '#f4efe6' } },
  { title: 'The Last Ferry',    cert: 'UA13+', lang: 'English',   genres: ['Thriller', 'Mystery'],likes: '188K+', art: { a: '#0d0f12', b: '#3c4a52', font: 'bebas', ink: '#e9e4d8' } },
  { title: 'Rangmahal',         cert: 'U',     lang: 'Marathi',   genres: ['Drama', 'Musical'],   likes: '96K+',  art: { a: '#5a1414', b: '#d9822b', font: 'play',  ink: '#ffe6b3' } },
  { title: 'Kaal Bhairav',      cert: 'UA16+', lang: 'Telugu',    genres: ['Action', 'Drama'],    likes: '540K+', art: { a: '#160d05', b: '#a3471c', font: 'cinzel',ink: '#f7d08a' } },
  { title: 'Paper Kites',       cert: 'U',     lang: 'English',   genres: ['Family', 'Comedy'],   likes: '74K+',  art: { a: '#f2e5c8', b: '#e08a5b', font: 'play',  ink: '#3a1f12' } },
  { title: 'Nilaa',             cert: 'UA13+', lang: 'Tamil',     genres: ['Romance', 'Drama'],   likes: '205K+', art: { a: '#0b1a33', b: '#5867b8', font: 'play',  ink: '#e8ecff' } },
  { title: 'Static',            cert: 'A',     lang: 'English',   genres: ['Horror', 'Thriller'], likes: '61K+',  art: { a: '#050505', b: '#2a2a2a', font: 'bebas', ink: '#d93b3b' } },
  { title: 'Chal Bhai Chal',    cert: 'U',     lang: 'Hindi',     genres: ['Comedy', 'Family'],   likes: '148K+', art: { a: '#ffcf3d', b: '#ff7a3d', font: 'bebas', ink: '#1d1203' } },
  { title: 'Aranya',            cert: 'UA13+', lang: 'Kannada',   genres: ['Adventure', 'Drama'], likes: '88K+',  art: { a: '#0f2416', b: '#4f8a52', font: 'cinzel',ink: '#e6f0d8' } },
  { title: 'Gold Coast',        cert: 'UA16+', lang: 'Malayalam', genres: ['Crime', 'Thriller'],  likes: '132K+', art: { a: '#1c140a', b: '#b8892f', font: 'bebas', ink: '#fff1c9' } },
  { title: 'Tides of Dhaka',    cert: 'U',     lang: 'Bengali',   genres: ['Drama'],              likes: '41K+',  art: { a: '#123030', b: '#6aa39a', font: 'play',  ink: '#f1fbf8' } },
  { title: 'Ink & Iron',        cert: 'A',     lang: 'English',   genres: ['Action', 'Crime'],    likes: '276K+', art: { a: '#101114', b: '#5b6170', font: 'cinzel',ink: '#e3e6ec' } },
  { title: 'Garba Nights',      cert: 'U',     lang: 'Gujarati',  genres: ['Musical', 'Romance'], likes: '58K+',  art: { a: '#3b0f4f', b: '#e0457b', font: 'play',  ink: '#ffe3f0' } },
  { title: 'Hikari',            cert: 'U',     lang: 'Japanese',  genres: ['Animation', 'Fantasy'],likes: '99K+', art: { a: '#ffd6e0', b: '#8fb8ff', font: 'play',  ink: '#2a2440' } },
];

const LANGS = [...new Set(MOVIES.map(m => m.lang))].sort();
const GENRES = ['Drama', 'Action', 'Thriller', 'Comedy', 'Romance', 'Family', 'Fantasy'];
const state = { filter: 'All', q: '' };
const $ = id => document.getElementById(id);

const poster = m => m.poster
  ? `<img src="${m.poster}" alt="${m.title} poster" loading="eager" />`
  : `<div class="art f-${m.art.font}" style="--a:${m.art.a};--b:${m.art.b};--ink:${m.art.ink}" aria-hidden="true"><span>${m.title}</span></div>`;

function card(m) {
  const body = `
    <div class="poster">${poster(m)}<span class="cert">${m.cert}</span></div>
    <h2>${m.title}</h2>
    <p class="g">${m.genres.join(' · ')}</p>
    <p class="likes"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/></svg>${m.likes} Likes</p>`;
  return m.href
    ? `<a class="movie live" href="${m.href}" aria-label="${m.title}, ${m.genres.join(', ')}">${body}</a>`
    : `<div class="movie">${body}</div>`;
}

function render() {
  $('chips').innerHTML = ['All', ...LANGS].map(c => chip(c)).join('') + '<span class="sep" aria-hidden="true"></span>' + GENRES.map(c => chip(c)).join('');
  const q = state.q.trim().toLowerCase();
  const list = MOVIES.filter(m =>
    (state.filter === 'All' || m.lang === state.filter || m.genres.includes(state.filter)) &&
    (!q || m.title.toLowerCase().includes(q)));
  $('grid').innerHTML = list.length ? list.map(card).join('') : '<p class="empty">No movies match that.</p>';
}
const chip = c => `<button class="chip${state.filter === c ? ' on' : ''}" data-f="${c}" aria-pressed="${state.filter === c}">${c}</button>`;

$('chips').addEventListener('click', e => { const b = e.target.closest('[data-f]'); if (!b) return; state.filter = state.filter === b.dataset.f && b.dataset.f !== 'All' ? 'All' : b.dataset.f; render(); });
$('q').addEventListener('input', e => { state.q = e.target.value; render(); });
render();
