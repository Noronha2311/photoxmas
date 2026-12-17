// Strip layouts and the compositor that draws a finished strip to a canvas.
//
// Every layout is defined in millimetres of real paper and rendered at a print
// resolution, so what a guest sees on screen is what comes out of the printer.
// Coordinates are top-left origin, in millimetres, and converted on render.

export const DPI = 300;

export const LAYOUTS = [
  {
    id: 'classic-strip',
    name: 'Classic strip',
    paper: '2 × 6 in',
    widthMm: 50.8,
    heightMm: 152.4,
    columns: 1,
    rows: 4,
    footerMm: 13,
    marginMm: 3,
    gapMm: 2.5,
    suggestedShots: 4,
  },
  {
    id: 'quad',
    name: 'Quad print',
    paper: '4 × 6 in',
    widthMm: 101.6,
    heightMm: 152.4,
    columns: 2,
    rows: 2,
    footerMm: 12,
    marginMm: 3.5,
    gapMm: 3,
    suggestedShots: 4,
  },
  {
    id: 'postcard',
    name: 'Postcard',
    paper: '6 × 4 in',
    widthMm: 152.4,
    heightMm: 101.6,
    columns: 1,
    rows: 1,
    footerMm: 11,
    marginMm: 3,
    gapMm: 0,
    suggestedShots: 1,
  },
  {
    id: 'wide-strip',
    name: 'Wide strip',
    paper: '6 × 2 in',
    widthMm: 152.4,
    heightMm: 50.8,
    columns: 2,
    rows: 1,
    footerMm: 8,
    marginMm: 2.5,
    gapMm: 2.5,
    suggestedShots: 2,
  },
  {
    id: 'trio',
    name: 'Trio strip',
    paper: '2 × 6 in',
    widthMm: 50.8,
    heightMm: 152.4,
    columns: 1,
    rows: 3,
    footerMm: 14,
    marginMm: 3,
    gapMm: 2.5,
    suggestedShots: 3,
  },
];

export function layoutById(id) {
  return LAYOUTS.find((layout) => layout.id === id) ?? LAYOUTS[0];
}

const mmToPx = (mm) => Math.round((mm / 25.4) * DPI);

/**
 * Cell rectangles in pixels for a layout, plus the footer band.
 *
 * `bandMm` adds a frame border on every side: with a Christmas frame on, the
 * photos pull in so the artwork has room to read as a border rather than being
 * hidden behind the edge of the print.
 */
export function geometry(layout, bandMm = 0) {
  const width = mmToPx(layout.widthMm);
  const height = mmToPx(layout.heightMm);
  const band = mmToPx(bandMm);
  const margin = mmToPx(layout.marginMm) + band;
  const gap = mmToPx(layout.gapMm);
  const footer = mmToPx(layout.footerMm);

  const usableWidth = width - margin * 2;
  const usableHeight = height - margin * 2 - footer;

  const cellWidth = (usableWidth - gap * (layout.columns - 1)) / layout.columns;
  const cellHeight = (usableHeight - gap * (layout.rows - 1)) / layout.rows;

  const cells = [];
  for (let row = 0; row < layout.rows; row += 1) {
    for (let col = 0; col < layout.columns; col += 1) {
      cells.push({
        x: margin + col * (cellWidth + gap),
        y: margin + row * (cellHeight + gap),
        width: cellWidth,
        height: cellHeight,
      });
    }
  }

  return {
    width,
    height,
    margin,
    band,
    footer,
    scale: DPI / 25.4,
    // The area the photos occupy, which frames draw around.
    content: { x: margin, y: margin, w: usableWidth, h: usableHeight },
    footerY: height - margin - footer,
    footerRect: {
      x: margin,
      y: height - margin - footer,
      width: usableWidth,
      height: footer,
    },
    cells,
  };
}

/** Draws one photo into a cell, cropping to fill (never letterboxing). */
function drawCover(ctx, image, cell) {
  const imageWidth = image.width || image.videoWidth;
  const imageHeight = image.height || image.videoHeight;
  if (!imageWidth || !imageHeight) return;

  const scale = Math.max(cell.width / imageWidth, cell.height / imageHeight);
  const drawWidth = imageWidth * scale;
  const drawHeight = imageHeight * scale;
  const drawX = cell.x + (cell.width - drawWidth) / 2;
  const drawY = cell.y + (cell.height - drawHeight) / 2;

  ctx.save();
  ctx.beginPath();
  ctx.roundRect(cell.x, cell.y, cell.width, cell.height, Math.round(cell.width * 0.018));
  ctx.clip();
  ctx.drawImage(image, drawX, drawY, drawWidth, drawHeight);
  ctx.restore();
}

/**
 * Composes a finished strip.
 * @param {Array<CanvasImageSource>} frames captured photos, in order
 * @param {object} options layout, eventName, footer, mirrorDate
 * @returns {HTMLCanvasElement}
 */
export function composeStrip(frames, options) {
  const {
    layout,
    eventName = 'Photo Booth',
    footerText = '',
    showDate = true,
    frame = null,
  } = options;

  // A framed strip pulls its photos in by 3.5mm so the artwork reads as a border.
  const geo = geometry(layout, frame ? 3.5 : 0);

  const canvas = document.createElement('canvas');
  canvas.width = geo.width;
  canvas.height = geo.height;
  const ctx = canvas.getContext('2d');

  if (frame) {
    // The frame paints the sheet, then decorates it. Photos go on top, so the
    // decoration survives only in the border and the gaps.
    frame.base?.(ctx, geo);
    frame.detail?.(ctx, geo);
  } else {
    // Paper. A hair off-white reads as a real print rather than a screen.
    ctx.fillStyle = '#fffdf9';
    ctx.fillRect(0, 0, geo.width, geo.height);
  }

  // The caption band gets a clean plate whenever a frame is on, so its text sits
  // on the frame's own paper rather than on a striped or patterned patch. It is
  // painted *before* the photos and clipped to below them, because the plate
  // used to overhang the last cell on quad and wide layouts.
  if (frame) {
    const plateTop = geo.footerRect.y - mmToPx(1.2);
    const plateHeight = geo.height - plateTop - geo.margin + mmToPx(1);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, plateTop, geo.width, plateHeight);
    ctx.clip();
    ctx.fillStyle = frame.plate ?? frame.swatch?.[0] ?? 'rgba(255,255,255,0.9)';
    ctx.fillRect(0, plateTop, geo.width, plateHeight);
    ctx.restore();
  }

  const cells = geo.cells;
  for (let index = 0; index < cells.length; index += 1) {
    const frame = frames[index % frames.length];
    if (frame) drawCover(ctx, frame, cells[index]);
  }

  // Caption: the footer line (an operator's own words, "Christmas 2026"), with
  // the date beneath it when it fits. Ink comes from the frame so it always
  // contrasts with that frame's paper.
  const footer = geo.footerRect;
  const caption = (footerText || eventName).trim();
  const titleSize = Math.max(11, Math.round(footer.height * 0.44));
  const dateSize = Math.round(titleSize * 0.7);

  ctx.fillStyle = frame?.ink ?? '#191022';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const titleY = showDate
    ? footer.y + footer.height * 0.33
    : footer.y + footer.height * 0.5;

  ctx.font = `600 ${titleSize}px Fraunces, Georgia, serif`;
  ctx.fillText(caption, footer.x + footer.width / 2, titleY);

  if (showDate) {
    const stamp = new Date().toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
    ctx.fillStyle = frame?.subInk ?? 'rgba(25,16,34,0.55)';
    ctx.font = `400 ${dateSize}px Outfit, system-ui, sans-serif`;
    ctx.fillText(stamp, footer.x + footer.width / 2, footer.y + footer.height * 0.72);
  }

  return canvas;
}

/** A small canvas holding just one frame, so shots can be held after capture. */
export function frameCanvas(video) {
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  canvas.getContext('2d').drawImage(video, 0, 0);
  return canvas;
}

export function canvasToBlob(canvas, quality = 0.94) {
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
}