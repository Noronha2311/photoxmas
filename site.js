// The marketing site renders its frame gallery from the booth's own frame
// definitions, so the site can never drift from what the app actually prints.

import { LAYOUTS, composeStrip, canvasToBlob } from './src/strip.js';
import { FRAMES, frameById } from './src/frames.js';

const STRIP_LAYOUT = LAYOUTS.find((layout) => layout.id === 'classic-strip') ?? LAYOUTS[0];

/**
 * A placeholder portrait for the gallery. Deliberately abstract — a line-art
 * figure that reads as "a person stood in a booth" without pretending to be a
 * photograph nobody has taken yet.
 *
 * A classic-strip cell is 44mm wide by 30mm tall (about 3:2 landscape), so the
 * source is drawn at that ratio. A portrait source would be cropped hard by
 * `drawCover`, which cut the heads off.
 */
function samplePortrait(index) {
  const canvas = document.createElement('canvas');
  canvas.width = 1320;   // 3:2, matching a strip cell
  canvas.height = 880;
  const ctx = canvas.getContext('2d');

  const tints = [
    ['#33506f', '#8fa8c4'],
    ['#6b4a38', '#c4a48a'],
    ['#3c5a44', '#94b89c'],
    ['#5a3c5a', '#b89cc0'],
  ];
  const [deep, light] = tints[index % tints.length];

  const wash = ctx.createLinearGradient(0, 0, 0, canvas.height);
  wash.addColorStop(0, light);
  wash.addColorStop(1, deep);
  ctx.fillStyle = wash;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // A soft vignette so the figure sits in a room rather than on flat colour.
  const vignette = ctx.createRadialGradient(660, 380, 160, 660, 380, 780);
  vignette.addColorStop(0, 'rgba(255,255,255,0.18)');
  vignette.addColorStop(1, 'rgba(0,0,0,0.26)');
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Two figures side by side, since most booth photos have a couple in them.
  const figure = ctx.createLinearGradient(0, 200, 0, 880);
  figure.addColorStop(0, 'rgba(255, 252, 245, 0.96)');
  figure.addColorStop(1, 'rgba(222, 210, 192, 0.96)');
  ctx.fillStyle = figure;

  const drawPerson = (cx, headY, headR, shoulderY, halfWidth) => {
    ctx.beginPath();
    ctx.ellipse(cx, headY, headR * 0.86, headR, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(cx - halfWidth, 880);
    ctx.quadraticCurveTo(cx - halfWidth * 0.92, shoulderY, cx, shoulderY - 34);
    ctx.quadraticCurveTo(cx + halfWidth * 0.92, shoulderY, cx + halfWidth, 880);
    ctx.closePath();
    ctx.fill();
  };

  drawPerson(470, 330, 120, 560, 210);
  drawPerson(840, 360, 112, 590, 198);

  return canvas;
}

function renderGallery() {
  const list = document.getElementById('frame-grid');
  if (!list) return;

  FRAMES.forEach((frame, index) => {
    const item = document.createElement('li');

    const canvas = composeStrip([0, 1, 2, 3].map(samplePortrait), {
      layout: STRIP_LAYOUT,
      eventName: 'Photo Booth',
      footerText: 'Christmas 2026',
      showDate: false,
      frame,
    });
    // Sized by height in CSS so a 2×6in strip fits a row without towering, and
    // kept at full print resolution so it stays crisp on a retina screen.
    canvas.className = 'frame-grid__strip';

    const caption = document.createElement('figcaption');
    caption.textContent = frame.name;

    item.append(canvas, caption);

    // Clicking a frame opens the booth with that frame already selected.
    item.style.cursor = 'pointer';
    item.title = `Use the ${frame.name} frame`;
    item.addEventListener('click', () => {
      try {
        const stored = JSON.parse(localStorage.getItem('photobooth.settings.v1') ?? '{}');
        localStorage.setItem(
          'photobooth.settings.v1',
          JSON.stringify({ ...stored, frameId: frame.id })
        );
      } catch {
        // Private mode: the booth keeps its own default, which is fine.
      }
      window.location.href = './booth.html';
    });

    list.appendChild(item);
  });
}

function renderHeroStrips() {
  const targets = document.querySelectorAll('[data-frame-art]');
  targets.forEach((node) => {
    const frame = frameById(node.dataset.frameArt);
    if (!frame) return;

    const canvas = composeStrip([0, 1, 2, 3].map(samplePortrait), {
      layout: STRIP_LAYOUT,
      footerText: 'Christmas 2026',
      showDate: false,
      frame,
    });

    canvasToBlob(canvas, 0.92).then((blob) => {
      node.style.backgroundImage = `url(${URL.createObjectURL(blob)})`;
      node.style.backgroundSize = 'cover';
    });
  });
}

renderGallery();
renderHeroStrips();