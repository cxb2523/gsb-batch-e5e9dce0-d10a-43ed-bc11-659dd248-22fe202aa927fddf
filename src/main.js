import './styles.css';
import { renderFrame } from './scene.js';
import { loadTrailer, tickScreen } from './screen.js';
import './seatMap.js';

// Full stylesheet is applied by now: reveal the page behind the loader (critical CSS in index.html hides it until here)
document.body.classList.add('styled');

// One loop drives both the trailer texture and the 3D render.
function loop(now) {
  tickScreen(now);
  renderFrame(now);
  requestAnimationFrame(loop);
}

loadTrailer().then(() => {
  requestAnimationFrame(loop);
  setTimeout(() => document.getElementById('load').classList.add('done'), 400);
});

// Back arrow → showtimes listing
document.querySelector('.back')?.addEventListener('click', () => { location.href = './shows.html'; });
