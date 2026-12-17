import { LAYOUTS, layoutById, composeStrip, frameCanvas, canvasToBlob } from './strip.js';
import { FRAMES, NO_FRAME, frameById } from './frames.js';
import * as camera from './camera.js';
import { encode, drawToCanvas } from './qr.js';

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

const STORAGE_KEY = 'photobooth.settings.v1';

const defaults = {
  eventName: 'Photo Booth',
  footerText: 'Christmas 2026',
  frameId: 'evergreen',
  shotsPerSession: 4,
  countdownSeconds: 3,
  gapSeconds: 2,
  mirrorPreview: true,
  layoutId: 'classic-strip',
  autoPrint: false,
  cameraId: '',
  showDate: true,
};

let settings = loadSettings();
let session = null;       // { frames, stripCanvas, blob, url }
let running = false;
let cancelled = false;
let activeSession = 0;    // token, so a cancelled run cannot resume

function loadSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...defaults };
    return { ...defaults, ...JSON.parse(raw) };
  } catch {
    return { ...defaults };
  }
}

function saveSettings() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Private mode: settings simply do not persist.
  }
}

// ---------------------------------------------------------------------------
// Element lookup
// ---------------------------------------------------------------------------

const $ = (id) => document.getElementById(id);

const el = {
  screens: {
    attract: $('screen-attract'),
    session: $('screen-session'),
    result: $('screen-result'),
  },
  eventName: $('event-name'),
  attractTitle: $('attract-title'),
  attractSub: $('attract-sub'),
  attractMeta: $('attract-meta'),
  importOpen: $('import-open'),
  importInput: $('import-input'),
  attractScreen: $('screen-attract'),
  attractStage: $('attract-stage'),
  attractVideo: $('attract-video'),
  start: $('start-session'),
  sessionVideo: $('session-video'),
  countdown: $('countdown'),
  countdownValue: document.querySelector('#countdown span'),
  flash: $('flash'),
  progress: $('shot-progress'),
  kicker: $('session-kicker'),
  cancel: $('cancel-session'),
  resultStrip: $('result-strip'),
  printerLabel: $('printer-label'),
  downloadLabel: $('download-label'),
  next: $('next-guest'),
  qrModal: $('qr-modal'),
  qrCanvas: $('qr-canvas'),
  qrUrl: $('qr-url'),
  qrClose: $('qr-close'),
  settingsSheet: $('settings-sheet'),
  openSettings: $('open-settings'),
  closeSettings: $('close-settings'),
  layoutChoices: $('layout-choices'),
  frameChoices: $('frame-choices'),
  cameraSelect: $('set-camera'),
  refreshCameras: $('refresh-cameras'),
  cameraNote: $('camera-note'),
  toast: $('toast'),
};

// ---------------------------------------------------------------------------
// Screens
// ---------------------------------------------------------------------------

function showScreen(name) {
  Object.entries(el.screens).forEach(([key, node]) => {
    node.classList.toggle('is-active', key === name);
  });
}

function toast(message, ms = 3600) {
  el.toast.textContent = message;
  el.toast.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { el.toast.hidden = true; }, ms);
}

// ---------------------------------------------------------------------------
// Capture flow
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Canon Wi-Fi bridge
//
// A browser cannot speak PTP/IP, and a PowerShot is not a video device. The
// optional local bridge (bridge/canon_bridge.py) does speak it and exposes live
// view and the shutter over HTTP, so the booth prefers it when it is running.
// ---------------------------------------------------------------------------

const BRIDGE_URL = 'http://127.0.0.1:8000';

let bridge = null;

async function probeBridge() {
  try {
    const response = await fetch(`${BRIDGE_URL}/status`, { cache: 'no-store' });
    if (!response.ok) return null;
    const status = await response.json();
    return status.connected ? status : null;
  } catch {
    // No bridge running is the normal case; it is optional.
    return null;
  }
}

/** Captures the given number of stills from the bridge, live viewing as it goes. */
async function bridgeSession(token) {
  const status = bridge;
  el.kicker.textContent = status.model
    ? `${status.model} — over Wi-Fi`
    : 'Shooting over Wi-Fi';

  const frames = [];
  for (let index = 0; index < settings.shotsPerSession; index += 1) {
    if (cancelled || token !== activeSession) return null;

    markProgress(index);
    await countdown(settings.countdownSeconds, token);
    if (cancelled || token !== activeSession) return null;

    el.flash.hidden = false;
    el.flash.style.animation = 'none';
    void el.flash.offsetWidth;
    el.flash.style.animation = '';

    const response = await fetch(`${BRIDGE_URL}/capture.jpg?t=${Date.now()}`, {
      cache: 'no-store',
    });
    if (!response.ok) {
      throw new Error((await response.text()) || 'The camera did not take the picture.');
    }
    const blob = await response.blob();
    const image = await blobToImage(blob);
    frames.push(image);

    el.flash.hidden = true;
    if (index < settings.shotsPerSession - 1) {
      el.kicker.textContent = 'Nicely done — one more';
      await sleep(settings.gapSeconds * 1000);
    }
  }
  return frames;
}

function blobToImage(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('A frame from the camera could not be read.'));
    };
    image.src = url;
  });
}

/** Keeps the attract preview showing what the Canon sees, when the bridge runs. */
function startBridgePreview() {
  if (!bridge) return;
  clearInterval(startBridgePreview.timer);
  const img = el.attractStage.querySelector('.bridge-preview');
  const target = img || document.createElement('img');
  target.className = 'bridge-preview stage__video';
  target.style.transform = settings.mirrorPreview ? 'scaleX(-1)' : 'none';
  if (!img) {
    el.attractVideo.style.display = 'none';
    el.attractPlaceholder?.remove();
    el.attractStage.querySelector('.stage__placeholder')?.remove();
    el.attractStage.appendChild(target);
  }
  const tick = () => {
    target.src = `${BRIDGE_URL}/live.jpg?t=${Date.now()}`;
  };
  tick();
  startBridgePreview.timer = setInterval(tick, 160);
  el.attractStage.classList.add('is-live');
}

async function startSession() {
  if (running) return;
  running = true;
  cancelled = false;
  activeSession += 1;
  const token = activeSession;

  el.start.disabled = true;
  showScreen('session');
  el.kicker.textContent = 'Look at the lens';
  el.progress.innerHTML = '';

  // Progress dots, one per frame.
  for (let i = 0; i < settings.shotsPerSession; i += 1) {
    el.progress.appendChild(document.createElement('i'));
  }

  let demo = false;
  const frames = [];

  try {
    // A running Canon bridge beats a browser video device: it is the actual
    // camera taking the picture, at full resolution, over Wi-Fi.
    if (bridge) {
      const bridgeFrames = await bridgeSession(token);
      if (!bridgeFrames) return;
      frames.push(...bridgeFrames);
    }

    if (!bridge && !camera.currentStream()) {
      await camera.openCamera(settings.cameraId || undefined);
    }
    if (!bridge) {
      await camera.attach(el.sessionVideo, settings.mirrorPreview);
      el.sessionVideo.style.transform = settings.mirrorPreview ? 'scaleX(-1)' : 'none';
      await el.sessionVideo.play().catch(() => {});

      // Give the sensor a beat to expose for a room after the preview was tiny.
      await sleep(420);
    }
  } catch (error) {
    // No camera is a normal first-run state, not a failure. Run the session with
    // demo frames so every other part of the booth can be used and tested.
    demo = true;
    el.kicker.textContent = 'No camera — demo frames';
    toast(error.message || 'No camera found, so this session uses demo frames.', 5000);
  }

  try {

    if (!bridge) {
      for (let index = 0; index < settings.shotsPerSession; index += 1) {
        if (cancelled || token !== activeSession) return;

        markProgress(index);
        await countdown(settings.countdownSeconds, token);
        if (cancelled || token !== activeSession) return;

        await takeShot();
        frames.push(demo ? demoFrame(index) : frameCanvas(el.sessionVideo, settings.mirrorPreview));

        if (index < settings.shotsPerSession - 1) {
          if (!demo) el.kicker.textContent = 'Nicely done — one more';
          await sleep(settings.gapSeconds * 1000);
        }
      }
    }

    el.kicker.textContent = 'Making your strip';
    await sleep(220);

    const stripCanvas = composeStrip(frames, {
      layout: layoutById(settings.layoutId),
      eventName: settings.eventName,
      footerText: settings.footerText,
      showDate: settings.showDate,
      frame: frameById(settings.frameId),
    });
    const blob = await canvasToBlob(stripCanvas);

    session = {
      frames,
      stripCanvas,
      blob,
      url: URL.createObjectURL(blob),
      createdAt: new Date(),
    };

    el.resultStrip.src = session.url;
    el.downloadLabel.textContent = fileName();
    showScreen('result');

    el.attractMeta.textContent = demo ? 'Demo frames — no camera was available.' : '';

    if (settings.autoPrint) {
      // Printing needs a gesture; a booth operator pressing Start counts, but
      // browsers still block it, so say so rather than failing silently.
      toast('Auto-print is on — press Print once per booth session in this browser.');
    }
  } catch (error) {
    showScreen('attract');
    toast(error.message || 'Something went wrong making the strip.');
  } finally {
    running = false;
    el.start.disabled = false;
  }
}

function markProgress(index) {
  [...el.progress.children].forEach((dot, i) => {
    dot.classList.toggle('is-now', i === index);
    dot.classList.toggle('is-done', i < index);
  });
}

async function countdown(seconds, token) {
  if (seconds <= 0) return;
  el.countdown.hidden = false;
  for (let remaining = seconds; remaining > 0; remaining -= 1) {
    if (cancelled || token !== activeSession) { el.countdown.hidden = true; return; }
    el.countdownValue.textContent = String(remaining);
    // Restart the pop animation each tick.
    el.countdownValue.style.animation = 'none';
    void el.countdownValue.offsetWidth;
    el.countdownValue.style.animation = '';
    await sleep(1000);
  }
  el.countdown.hidden = true;
}

/**
 * When no camera can be opened, the booth falls back to a designed demo frame so
 * the operator can still test the strip, the printer and the share paths. It is
 * clearly labelled on screen and on the print, never passed off as a photo.
 */
function demoFrame(index) {
  const canvas = document.createElement('canvas');
  canvas.width = 1600;
  canvas.height = 1200;
  const ctx = canvas.getContext('2d');

  const palettes = [
    ['#3d6ea8', '#8fb6e8'],
    ['#a8563d', '#e8b39a'],
    ['#4a8a5c', '#a4d8b4'],
    ['#8a4a8a', '#d8a4e0'],
  ];
  const [deep, light] = palettes[index % palettes.length];

  const gradient = ctx.createLinearGradient(0, 0, 0, 1200);
  gradient.addColorStop(0, deep);
  gradient.addColorStop(1, light);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 1600, 1200);

  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  ctx.beginPath();
  ctx.arc(800, 470, 190, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(800, 1080, 310, 290, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.font = '600 54px Outfit, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('DEMO FRAME', 800, 112);

  return canvas;
}

/**
 * Turns files the operator brings from a camera into a strip.
 *
 * This is the path that works for a camera a browser cannot stream — a PowerShot
 * whose photos live on an SD card, or one that has transmitted over Wi-Fi via
 * Canon's Image Transfer. The images are read, ordered by the time they were
 * taken (EXIF when present, file order otherwise), and fed to the same
 * compositor the live session uses, so the strip is identical.
 */
async function importFromFiles(fileList) {
  const files = [...fileList].filter((file) => file.type.startsWith('image/'));
  if (!files.length) {
    toast('Those files were not images. Drop JPEGs from the camera.');
    return;
  }

  el.importOpen.disabled = true;
  el.importOpen.querySelector('span').textContent = 'Reading photos…';

  try {
    const decoded = [];
    for (const file of files) {
      const bitmap = await loadImageFile(file);
      if (bitmap) decoded.push({ file, bitmap, taken: await takenAt(file) });
    }

    if (!decoded.length) throw new Error('None of those files could be read as images.');

    // Camera cards are named sequentially, so name order is shutter order; EXIF
    // timestamps refine it when they exist.
    decoded.sort((a, b) => {
      if (a.taken && b.taken && a.taken !== b.taken) return a.taken - b.taken;
      return a.file.name.localeCompare(b.file.name, undefined, { numeric: true });
    });

    const wanted = settings.shotsPerSession;
    const chosen = decoded.length >= wanted
      ? pickEvenly(decoded, wanted)
      : decoded;

    if (chosen.length < wanted) {
      toast(`Only ${chosen.length} photo${chosen.length === 1 ? '' : 's'} found — the strip uses what there is.`, 5000);
    }

    const stripCanvas = composeStrip(chosen.map((item) => item.bitmap), {
      layout: layoutById(settings.layoutId),
      eventName: settings.eventName,
      footerText: settings.footerText,
      showDate: settings.showDate,
      frame: frameById(settings.frameId),
    });
    const blob = await canvasToBlob(stripCanvas);

    if (session?.url) URL.revokeObjectURL(session.url);
    session = {
      frames: chosen.map((item) => item.bitmap),
      stripCanvas,
      blob,
      url: URL.createObjectURL(blob),
      createdAt: new Date(),
      imported: chosen.length,
    };

    el.resultStrip.src = session.url;
    el.downloadLabel.textContent = fileName();
    el.attractMeta.textContent =
      `Built from ${chosen.length} photo${chosen.length === 1 ? '' : 's'} off the camera.`;
    showScreen('result');
  } catch (error) {
    toast(error.message || 'Those photos could not be read.');
  } finally {
    el.importOpen.disabled = false;
    el.importOpen.querySelector('span').textContent = 'Import photos from a camera';
    if (el.importInput) el.importInput.value = '';
  }
}

function loadImageFile(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    image.src = url;
  });
}

/** Reads the EXIF DateTimeOriginal from a JPEG header, without a library. */
async function takenAt(file) {
  try {
    const buffer = await file.slice(0, 128 * 1024).arrayBuffer();
    const view = new DataView(buffer);
    if (view.getUint16(0, false) !== 0xffd8) return null;

    let offset = 2;
    while (offset < view.byteLength - 4) {
      const marker = view.getUint16(offset, false);
      if ((marker & 0xff00) !== 0xff00) break;
      const size = view.getUint16(offset + 2, false);

      // APP1 can be an Exif block.
      if (marker === 0xffe1) {
        const exifStart = offset + 4;
        if (view.getUint32(exifStart, false) === 0x45786966) {
          const tiff = exifStart + 6;
          const little = view.getUint16(tiff, false) === 0x4949;
          const read16 = (at) => view.getUint16(at, little);
          const read32 = (at) => view.getUint32(at, little);
          const ifd0 = tiff + read32(tiff + 4);
          const entries = read16(ifd0);

          const findTag = (dir, tag) => {
            const count = read16(dir);
            for (let i = 0; i < count; i += 1) {
              const entry = dir + 2 + i * 12;
              if (read16(entry) === tag) return entry;
            }
            return null;
          };

          // DateTimeOriginal lives in the Exif sub-IFD.
          const exifPointer = findTag(ifd0, 0x8769);
          if (!exifPointer) return null;
          const exifDir = tiff + read32(exifPointer + 8);
          const dateEntry = findTag(exifDir, 0x9003);
          if (!dateEntry) return null;

          const valueOffset = tiff + read32(dateEntry + 8);
          let stamp = '';
          for (let i = 0; i < 19; i += 1) {
            stamp += String.fromCharCode(view.getUint8(valueOffset + i));
          }
          const parsed = Date.parse(stamp.replace(/:(\d\d):(\d\d)$/, ':$1:$2'));
          return Number.isNaN(parsed) ? null : parsed;
        }
      }
      offset += 2 + size;
    }
  } catch {
    // A file without readable EXIF still imports; order falls back to filename.
  }
  return null;
}

/** Spreads the choice across the whole set rather than taking the first N. */
function pickEvenly(items, count) {
  if (items.length <= count) return items;
  const step = items.length / count;
  return Array.from({ length: count }, (_, i) => items[Math.floor(i * step)]);
}

async function takeShot() {
  el.flash.hidden = false;
  el.flash.style.animation = 'none';
  void el.flash.offsetWidth;
  el.flash.style.animation = '';
  await sleep(180);
  el.flash.hidden = true;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function cancelSession() {
  cancelled = true;
  el.countdown.hidden = true;
  running = false;
  el.start.disabled = false;
  showScreen('attract');
}

function nextGuest() {
  if (session?.url) URL.revokeObjectURL(session.url);
  session = null;
  el.resultStrip.removeAttribute('src');
  // Back to the attract screen with the preview live again.
  camera.attach(el.attractVideo, settings.mirrorPreview);
  el.attractStage.classList.toggle('is-live', !!camera.currentStream());
  showScreen('attract');
}

function fileName() {
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  const safe = settings.eventName.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '');
  return `${safe || 'photobooth'}-${stamp}.jpg`;
}

// ---------------------------------------------------------------------------
// Result actions
// ---------------------------------------------------------------------------

async function printStrip() {
  if (!session) return;
  const layout = layoutById(settings.layoutId);

  const image = new Image();
  image.src = session.url;
  await image.decode().catch(() => {});

  // Lay the strip out at true paper size so a dye-sub printer gets 1:1 pixels.
  const win = window.open('', '_blank', 'width=460,height=760');
  if (!win) {
    toast('Your browser blocked the print window. Allow pop-ups for this page.');
    return;
  }

  win.document.write(`<!doctype html><meta charset="utf-8"><title>Print</title>
    <style>
      @page { size: ${layout.widthMm}mm ${layout.heightMm}mm; margin: 0; }
      html,body { margin:0; padding:0; background:#fff; }
      img { display:block; width: ${layout.widthMm}mm; height: ${layout.heightMm}mm; }
    </style>
    <img src="${session.url}" alt="strip">
    <script>
      const img = document.querySelector('img');
      const go = () => setTimeout(() => { window.focus(); window.print(); }, 120);
      img.complete ? go() : img.addEventListener('load', go);
    <\/script>`);
  win.document.close();
}

function emailStrip() {
  if (!session) return;

  // A mailto: link cannot carry an attachment, and a Blob URL means nothing
  // outside this tab. So the strip is saved where they can find it, and the
  // message opens ready to attach it. Saying so is better than a dead button.
  saveToDownloads({ quiet: true });

  const subject = encodeURIComponent(`${settings.eventName} — your photo`);
  const body = encodeURIComponent(
    `Thanks for stopping by!\n\nYour photo is attached.\n\n${settings.eventName}`
  );
  window.location.href = `mailto:?subject=${subject}&body=${body}`;

  toast('Saved to Downloads. Attach it to the email that just opened — a web page cannot attach files itself.', 6000);
}

function downloadStrip() {
  saveToDownloads();
}

function saveToDownloads({ quiet = false } = {}) {
  if (!session) return;
  const link = document.createElement('a');
  link.href = session.url;
  link.download = fileName();
  document.body.appendChild(link);
  link.click();
  link.remove();
  if (!quiet) toast('Saved to your Downloads folder.');
}

async function shareStrip() {
  if (!session) return;
  const file = new File([session.blob], fileName(), { type: 'image/jpeg' });

  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({
        files: [file],
        title: settings.eventName,
        text: 'From the photo booth',
      });
      return;
    } catch (error) {
      if (error.name === 'AbortError') return;
    }
  }
  // No Web Share support: the download is the honest fallback.
  downloadStrip();
}

function showQR() {
  if (!session) return;
  el.qrModal.hidden = false;
  el.qrCanvas.innerHTML = '';

  // The QR can only carry a link, and a printed page has no server behind it, so
  // the honest thing is to say what is possible rather than show a code that
  // leads nowhere. When the booth is served from a real address, the code works.
  const url = shareableUrl();
  const message = $('qr-message');

  if (!url) {
    message.textContent =
      'A QR code needs an address a phone can reach. This booth is running from ' +
      'a local file, so there is nothing to point at — use Share or Save to ' +
      'Downloads instead.';
    el.qrUrl.textContent = '';
    return;
  }

  const matrix = encode(url);
  if (!matrix) {
    message.textContent = 'That address is too long to encode.';
    return;
  }

  message.textContent =
    'Scan to open the booth on your phone. The photo itself travels with Share ' +
    'or Save to Downloads, because this page does not store images on a server.';
  const canvas = document.createElement('canvas');
  el.qrCanvas.appendChild(canvas);
  drawToCanvas(canvas, matrix, 6, 4);
  el.qrUrl.textContent = url;
}

function shareableUrl() {
  const { protocol, hostname, port, pathname } = window.location;
  if (!hostname || protocol === 'file:') return null;
  const host = hostname === 'localhost' || hostname === '127.0.0.1'
    ? null
    : hostname;
  if (!host) return null;
  return `${protocol}//${host}${port ? `:${port}` : ''}${pathname}`;
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

function renderLayoutChoices() {
  el.layoutChoices.innerHTML = '';
  for (const layout of LAYOUTS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'layout-card' + (layout.id === settings.layoutId ? ' is-selected' : '');
    button.innerHTML = `
      <i style="height:${Math.min(38, Math.max(14, layout.heightMm / 5))}px;
                width:${Math.max(12, Math.min(30, layout.widthMm / 5))}px"></i>
      <span>${layout.name}<br><small>${layout.paper}</small></span>`;
    button.addEventListener('click', () => {
      settings.layoutId = layout.id;
      settings.shotsPerSession = clampShots(layout.suggestedShots);
      saveSettings();
      renderLayoutChoices();
      syncSettingsUI();
    });
    el.layoutChoices.appendChild(button);
  }
}

function renderFrameChoices() {
  el.frameChoices.innerHTML = '';

  const entries = [NO_FRAME, ...FRAMES];
  for (const frame of entries) {
    const button = document.createElement('button');
    button.type = 'button';
    const selected = (settings.frameId || 'none') === frame.id;
    button.className =
      'frame-card' + (selected ? ' is-selected' : '') +
      (frame.id === 'none' ? ' frame-card--none' : '');
    button.title = frame.name;

    if (frame.id === 'none') {
      button.innerHTML = `<span class="frame-card__swatch"></span><span>No frame</span>`;
    } else {
      const [a, b, c] = frame.swatch;
      button.innerHTML = `
        <span class="frame-card__swatch">
          <span style="background:${a}"></span>
          <span style="background:${b}"></span>
          <span style="background:${c}"></span>
        </span>
        <span>${frame.name}</span>`;
    }

    button.addEventListener('click', () => {
      settings.frameId = frame.id;
      saveSettings();
      renderFrameChoices();
      syncSettingsUI();
    });
    el.frameChoices.appendChild(button);
  }
}

function clampShots(value) {
  return Math.min(8, Math.max(1, Math.round(value)));
}

function syncSettingsUI() {
  $('set-event').value = settings.eventName;
  $('set-footer').value = settings.footerText;
  $('out-footer').textContent = settings.footerText ? '' : '(event name)';
  $('set-shots').value = settings.shotsPerSession;
  $('out-shots').textContent = settings.shotsPerSession;
  $('set-countdown').value = settings.countdownSeconds;
  $('out-countdown').textContent = `${settings.countdownSeconds}s`;
  $('set-gap').value = settings.gapSeconds;
  $('out-gap').textContent = `${settings.gapSeconds}s`;
  $('set-mirror').checked = settings.mirrorPreview;
  $('set-autoprint').checked = settings.autoPrint;

  el.eventName.textContent = settings.eventName;
  document.title = settings.eventName;

  const layout = layoutById(settings.layoutId);
  const frame = frameById(settings.frameId);
  const caption = settings.footerText || settings.eventName;
  el.attractSub.textContent =
    `${settings.shotsPerSession} frame${settings.shotsPerSession === 1 ? '' : 's'}` +
    ` · ${layout.name}` +
    (frame ? ` · ${frame.name}` : '') +
    ` · ${caption} · tap to begin`;
}

async function refreshCameras() {
  const cameras = await camera.listCameras();
  el.cameraSelect.innerHTML = '';

  if (!cameras.length) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = 'No cameras found';
    el.cameraSelect.appendChild(option);
    el.cameraNote.textContent =
      'No video device is visible to the browser. Allow camera access and rescan. A Canon also needs a compatible driver to appear as a video input; this page does not speak Canon PTP or CCAPI.';
    return;
  }

  for (const device of cameras) {
    const option = document.createElement('option');
    option.value = device.id;
    option.textContent = device.isCanon ? `Canon — ${device.label}` : device.label;
    el.cameraSelect.appendChild(option);
  }

  const preferred = cameras.find((device) => device.id === settings.cameraId)
    ?? cameras.find((device) => device.isCanon)
    ?? cameras[0];
  el.cameraSelect.value = preferred.id;

  const canonCount = cameras.filter((device) => device.isCanon).length;
  el.cameraNote.textContent = canonCount
    ? `${canonCount} Canon camera${canonCount === 1 ? '' : 's'} detected as browser video device${canonCount === 1 ? '' : 's'}. Pick one above.`
    : 'No Canon-labelled video device detected. A Canon only appears if macOS and a compatible driver expose it to this browser; quit EOS Utility if it is holding the camera.';
}

async function openAttractPreview() {
  try {
    const stream = await camera.openCamera(settings.cameraId || undefined);
    el.attractVideo.srcObject = stream;
    el.attractVideo.style.transform = settings.mirrorPreview ? 'scaleX(-1)' : 'none';
    await el.attractVideo.play().catch(() => {});
    el.attractStage.classList.add('is-live');
    refreshCameras();
  } catch (error) {
    el.attractStage.classList.remove('is-live');
    el.attractMeta.textContent = error.message || '';
  }
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

function bind() {
  el.start.addEventListener('click', startSession);

  // Import from a camera card: button, then drag-and-drop anywhere on attract.
  el.importOpen?.addEventListener('click', () => el.importInput?.click());
  el.importInput?.addEventListener('change', (event) => {
    if (event.target.files?.length) importFromFiles(event.target.files);
  });

  const attract = el.attractScreen;
  if (attract) {
    let depth = 0;
    const showDrop = (on) => attract.classList.toggle('is-dragging', on);

    attract.addEventListener('dragenter', (event) => {
      event.preventDefault();
      depth += 1;
      if (event.dataTransfer?.types?.includes('Files')) showDrop(true);
    });
    attract.addEventListener('dragover', (event) => {
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    });
    attract.addEventListener('dragleave', (event) => {
      event.preventDefault();
      depth = Math.max(0, depth - 1);
      if (depth === 0) showDrop(false);
    });
    attract.addEventListener('drop', (event) => {
      event.preventDefault();
      depth = 0;
      showDrop(false);
      const files = event.dataTransfer?.files;
      if (files?.length) importFromFiles(files);
    });
  }
  el.cancel.addEventListener('click', cancelSession);
  el.next.addEventListener('click', nextGuest);

  $('act-print').addEventListener('click', printStrip);
  $('act-email').addEventListener('click', emailStrip);
  $('act-share').addEventListener('click', shareStrip);
  $('act-download').addEventListener('click', downloadStrip);
  $('act-qr').addEventListener('click', showQR);
  el.qrClose.addEventListener('click', () => { el.qrModal.hidden = true; });
  el.qrModal.addEventListener('click', (event) => {
    if (event.target === el.qrModal) el.qrModal.hidden = true;
  });

  el.openSettings.addEventListener('click', () => {
    el.settingsSheet.hidden = false;
    syncSettingsUI();
    refreshCameras();
  });
  el.closeSettings.addEventListener('click', () => { el.settingsSheet.hidden = true; });
  el.settingsSheet.addEventListener('click', (event) => {
    if (event.target === el.settingsSheet) el.settingsSheet.hidden = true;
  });

  $('set-event').addEventListener('input', (event) => {
    settings.eventName = event.target.value.trim() || 'Photo Booth';
    saveSettings();
    syncSettingsUI();
  });
  $('set-footer').addEventListener('input', (event) => {
    settings.footerText = event.target.value;
    saveSettings();
    syncSettingsUI();
  });
  $('set-shots').addEventListener('input', (event) => {
    settings.shotsPerSession = clampShots(Number(event.target.value));
    saveSettings();
    syncSettingsUI();
  });
  $('set-countdown').addEventListener('input', (event) => {
    settings.countdownSeconds = Number(event.target.value);
    saveSettings();
    syncSettingsUI();
  });
  $('set-gap').addEventListener('input', (event) => {
    settings.gapSeconds = Number(event.target.value);
    saveSettings();
    syncSettingsUI();
  });
  $('set-mirror').addEventListener('change', (event) => {
    settings.mirrorPreview = event.target.checked;
    saveSettings();
    el.attractVideo.style.transform = settings.mirrorPreview ? 'scaleX(-1)' : 'none';
  });
  $('set-autoprint').addEventListener('change', (event) => {
    settings.autoPrint = event.target.checked;
    saveSettings();
  });
  el.cameraSelect.addEventListener('change', async (event) => {
    settings.cameraId = event.target.value;
    saveSettings();
    await openAttractPreview();
  });
  el.refreshCameras.addEventListener('click', async () => {
    await refreshCameras();
    await openAttractPreview();
  });

  // A Canon may be plugged in at any moment, so keep the list honest.
  navigator.mediaDevices?.addEventListener?.('devicechange', refreshCameras);

  document.addEventListener('keydown', (event) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName);
    if (typing) return;

    if (event.code === 'Space') {
      event.preventDefault();
      if (!running && el.screens.attract.classList.contains('is-active')) startSession();
      else if (el.screens.result.classList.contains('is-active')) nextGuest();
    }
    if (event.key === 'Escape') {
      if (!el.qrModal.hidden) el.qrModal.hidden = true;
      else if (!el.settingsSheet.hidden) el.settingsSheet.hidden = true;
      else if (running) cancelSession();
    }
  });
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

async function boot() {
  bind();
  renderFrameChoices();
  renderLayoutChoices();
  syncSettingsUI();

  // A running Canon bridge is the best camera in the room: it is the camera
  // itself, over Wi-Fi, so it wins over the browser's video devices.
  bridge = await probeBridge();
  if (bridge) {
    el.attractMeta.textContent =
      `${bridge.model || 'Canon'} connected over Wi-Fi` +
      (bridge.liveView ? ' — live view on' : ' — shooting only');
    startBridgePreview();
  }

  await refreshCameras();
  if (!bridge) await openAttractPreview();
  setInterval(() => {
    // Some setups grant permission late; pick the camera up when it appears.
    if (!bridge && !camera.currentStream()
        && el.screens.attract.classList.contains('is-active')) {
      openAttractPreview();
    }
  }, 6000);
}

boot();