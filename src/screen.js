import * as THREE from 'three';
import { SCR, screenCanvas, sctx, screenTex, screenLight } from './scene.js';

// The trailer on the cinema screen (video with sound toggle, GIF fallback).
// Each frame is cover-fitted to the screen and drives the light the screen throws.

const sample = document.createElement('canvas'); sample.width = sample.height = 6;
const smp = sample.getContext('2d', { willReadFrequently:true });
let frames = null, fi = 0, fNext = 0, imgEl = null;
function drawScreen(src) {
  // letterbox-free cover fit + subtle projector softness
  // cover-fit the source to the screen's 2.36:1 aspect (crop, never stretch)
  const sw = src.videoWidth || src.width, sh = src.videoHeight || src.height;
  const aspect = SCR.w / SCR.h;
  let cw = sw, ch = sw / aspect;
  if (ch > sh) { ch = sh; cw = sh * aspect; }
  sctx.drawImage(src, (sw - cw) / 2, (sh - ch) / 2, cw, ch, 0, 0, screenCanvas.width, screenCanvas.height);
  screenTex.needsUpdate = true;
  smp.drawImage(src, 0, 0, 6, 6);
  const d = smp.getImageData(0, 0, 6, 6).data; let r=0,g=0,b=0;
  for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i+1]; b += d[i+2]; }
  const n = d.length / 4;
  const target = new THREE.Color(r/n/255, g/n/255, b/n/255);
  const lum = target.r*.3 + target.g*.59 + target.b*.11;
  target.multiplyScalar(1 / Math.max(lum, 0.08));
  screenLight.color.lerp(target, 0.25);
  screenLight.intensity += ((2 + lum * 22) - screenLight.intensity) * 0.25;
}
let video = null;
// Sound: browsers only autoplay muted video, so audio starts on the first click of this button
const SND_ON = '<path d="M11 5L6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 010 7M18.5 5.5a9 9 0 010 13"/>';
const SND_OFF = '<path d="M11 5L6 9H3v6h3l5 4z"/><path d="M16 9l5 6M21 9l-5 6"/>';
document.getElementById('snd').addEventListener('click', () => {
  if (!video) return;
  const on = video.muted;
  video.muted = !on; video.volume = 0.8;
  if (on) video.play().catch(() => {});
  const b = document.getElementById('snd');
  b.setAttribute('aria-pressed', String(on));
  b.setAttribute('aria-label', on ? 'Turn sound off' : 'Turn sound on');
  b.querySelector('svg').innerHTML = on ? SND_ON : SND_OFF;
  b.querySelector('span').textContent = on ? 'Sound on' : 'Sound off';
});
// Video sources, in order of preference:
//   trailer.local.mp4 — your own full-length video (git-ignored, only on your machine)
//   trailer.mp4       — the short clip that ships with the repo
// Swap in any MP4 you like; it's cover-fitted to the screen, so any aspect ratio works.
//   VITE_TRAILER_URL  — optional full video hosted outside git (e.g. Vercel Blob), set as an env var at build time
const VIDEO_SOURCES = [import.meta.env.VITE_TRAILER_URL, 'assets/trailer.local.mp4', 'assets/trailer.mp4'].filter(Boolean);

// Resolves with a ready <video>, or null if the file is missing or can't be decoded
function tryVideo(path) {
  return new Promise(resolve => {
    const v = document.createElement('video');
    Object.assign(v, { muted:true, loop:true, playsInline:true, autoplay:true, preload:'auto' });
    const remote = /^https?:\/\//.test(path);
    // remote video is drawn into a WebGL texture, so it must be fetched with CORS
    if (remote) v.crossOrigin = 'anonymous';
    const done = ok => { clearTimeout(t); resolve(ok ? v : null); };
    const t = setTimeout(() => done(false), 8000);
    // videoWidth stays 0 when the browser can read the file but not decode its picture (e.g. VP9 on iPhone)
    v.addEventListener('loadeddata', () => done(v.videoWidth > 0), { once:true });
    v.addEventListener('error', () => done(false), { once:true });
    v.src = remote ? path : `${import.meta.env.BASE_URL}${path}`;
  });
}

// Confirms real picture frames are being decoded (audio-only playback would leave the screen blank)
function showsFrames(v) {
  return new Promise(resolve => {
    const t = setTimeout(() => resolve(v.videoWidth > 0 && v.readyState >= 2 && v.currentTime > 0), 2500);
    if ('requestVideoFrameCallback' in v) v.requestVideoFrameCallback(() => { clearTimeout(t); resolve(true); });
  });
}

export async function loadTrailer() {
  // primary source: a trailer video (muted so browsers allow autoplay)
  for (const path of VIDEO_SOURCES) {
    const v = await tryVideo(path);
    if (!v) continue;
    try { await v.play(); } catch (e) { continue; } // autoplay blocked: try the next one
    if (await showsFrames(v)) { video = v; return; }
    v.pause(); v.removeAttribute('src'); v.load();     // plays but never paints a picture: drop it
  }
  const url = `${import.meta.env.BASE_URL}assets/doom.gif`;
  try {
    if (!('ImageDecoder' in window)) throw 0;
    const buf = await (await fetch(url)).arrayBuffer();
    const dec = new ImageDecoder({ data: buf, type: 'image/gif' });
    await dec.tracks.ready;
    const count = dec.tracks.selectedTrack.frameCount;
    frames = [];
    for (let i = 0; i < count; i++) {
      const { image } = await dec.decode({ frameIndex: i });
      frames.push({ bmp: await createImageBitmap(image), dur: Math.max(40, (image.duration || 80000) / 1000) });
      image.close();
    }
  } catch (e) {
    imgEl = new Image(); imgEl.src = url;
    imgEl.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:.01;pointer-events:none';
    document.body.appendChild(imgEl);
  }
}
let lastImgDraw = 0;
export function tickScreen(now) {
  if (video && video.readyState >= 2) {
    if (now - lastImgDraw > 30) { drawScreen(video); lastImgDraw = now; }
  } else if (frames && frames.length) {
    if (now >= fNext) { drawScreen(frames[fi].bmp); fNext = now + frames[fi].dur; fi = (fi + 1) % frames.length; }
  } else if (imgEl && imgEl.complete && now - lastImgDraw > 60) {
    try { drawScreen(imgEl); } catch {}
    lastImgDraw = now;
  }
}
