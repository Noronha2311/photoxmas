// Christmas frames for the strip.
//
// Each frame paints the whole sheet first; the photos are then drawn on top, so
// a frame's colour shows through as the border and in the gaps between cells.
// Everything is measured in millimetres and scaled to the print resolution, so
// a frame looks identical on a 2×6 strip and a 6×4 postcard.
//
// A frame supplies:
//   id, name        identity and the label in settings
//   swatch          three colours for its settings card
//   ink, subInk     footer text colours that read against its paper
//   base(ctx, geo)  fill the sheet
//   detail(ctx, geo) draw the decoration over that fill, under the photos

const mm = (geo, value) => value * geo.scale;

// A small deterministic generator, so snow and stars land in the same place on
// every render of the same size rather than shimmering between takes.
function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function fill(ctx, geo, color) {
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, geo.width, geo.height);
}

function verticalGradient(ctx, geo, from, to) {
  const gradient = ctx.createLinearGradient(0, 0, 0, geo.height);
  gradient.addColorStop(0, from);
  gradient.addColorStop(1, to);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, geo.width, geo.height);
}

/** A keyline hugging the content area, which is where the photos begin. */
function keyline(ctx, geo, color, widthMm = 0.45) {
  const c = geo.content;
  const inset = mm(geo, widthMm / 2);
  ctx.strokeStyle = color;
  ctx.lineWidth = mm(geo, widthMm);
  ctx.strokeRect(c.x + inset, c.y + inset, c.w - inset * 2, c.h - inset * 2);
}

// ---------------------------------------------------------------------------
// Small pieces of artwork
// ---------------------------------------------------------------------------

function pineSprig(ctx, x, y, size, angle, color) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.fillStyle = color;
  for (let step = 0; step < 4; step += 1) {
    const along = (step / 4) * size;
    const spread = size * 0.24 * (1 - step / 5.4);
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(along, 0);
      ctx.lineTo(along + size * 0.2, side * spread);
      ctx.lineTo(along + size * 0.34, side * spread * 0.15);
      ctx.closePath();
      ctx.fill();
    }
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1, size * 0.03);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(size, 0);
  ctx.stroke();
  ctx.restore();
}

function snowflake(ctx, x, y, radius, color, width) {
  ctx.save();
  ctx.translate(x, y);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  for (let arm = 0; arm < 6; arm += 1) {
    ctx.rotate(Math.PI / 3);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, -radius);
    ctx.stroke();
    // Barbs.
    for (const at of [0.5, 0.78]) {
      const length = radius * 0.3;
      ctx.beginPath();
      ctx.moveTo(0, -radius * at);
      ctx.lineTo(length, -radius * at - length * 0.7);
      ctx.moveTo(0, -radius * at);
      ctx.lineTo(-length, -radius * at - length * 0.7);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function star(ctx, x, y, radius, color, points = 5) {
  ctx.save();
  ctx.translate(x, y);
  ctx.beginPath();
  for (let i = 0; i < points * 2; i += 1) {
    const r = i % 2 === 0 ? radius : radius * 0.42;
    const angle = (i * Math.PI) / points - Math.PI / 2;
    const px = Math.cos(angle) * r;
    const py = Math.sin(angle) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();
}

function sparkle(ctx, x, y, radius, color) {
  ctx.save();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x, y - radius);
  ctx.quadraticCurveTo(x + radius * 0.2, y - radius * 0.2, x + radius, y);
  ctx.quadraticCurveTo(x + radius * 0.2, y + radius * 0.2, x, y + radius);
  ctx.quadraticCurveTo(x - radius * 0.2, y + radius * 0.2, x - radius, y);
  ctx.quadraticCurveTo(x - radius * 0.2, y - radius * 0.2, x, y - radius);
  ctx.fill();
  ctx.restore();
}

function hollyLeaf(ctx, x, y, size, angle, color) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.quadraticCurveTo(size * 0.55, -size * 0.2, size, 0);
  ctx.quadraticCurveTo(size * 0.55, size * 0.2, 0, 0);
  ctx.fill();
  // The leaf's lobes, as a few scallops along the spine.
  for (let i = 1; i < 4; i += 1) {
    const t = i / 4;
    ctx.beginPath();
    ctx.arc(size * t, -size * 0.09, size * 0.075, 0, Math.PI * 2);
    ctx.arc(size * t, size * 0.09, size * 0.075, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function bauble(ctx, x, y, radius, colors, glow) {
  const [body, shine] = colors;
  if (glow) {
    const halo = ctx.createRadialGradient(x, y, radius * 0.4, x, y, radius * 3);
    halo.addColorStop(0, glow);
    halo.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(x, y, radius * 3, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = body;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = shine;
  ctx.beginPath();
  ctx.arc(x - radius * 0.3, y - radius * 0.34, radius * 0.3, 0, Math.PI * 2);
  ctx.fill();
}

// ---------------------------------------------------------------------------
// The ten frames
// ---------------------------------------------------------------------------

const greens = { deep: '#0f3a2b', mid: '#155a41', light: '#1d7454' };
const gold = '#e0b667';

export const FRAMES = [
  {
    id: 'evergreen',
    name: 'Evergreen & gold',
    swatch: ['#0f3a2b', '#1d7454', gold],
    ink: '#f6efdd',
    subInk: 'rgba(246,239,221,0.68)',
    base(ctx, geo) {
      verticalGradient(ctx, geo, greens.mid, greens.deep);
      // A quiet pine-texture: short needles scattered across the sheet, which
      // the photos then cover almost entirely.
      const random = seeded(7);
      ctx.strokeStyle = 'rgba(255,255,255,0.05)';
      ctx.lineWidth = mm(geo, 0.12);
      for (let i = 0; i < 260; i += 1) {
        const x = random() * geo.width;
        const y = random() * geo.height;
        const length = mm(geo, 0.8 + random() * 0.7);
        const angle = random() * Math.PI;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + Math.cos(angle) * length, y + Math.sin(angle) * length);
        ctx.stroke();
      }
    },
    detail(ctx, geo) {
      keyline(ctx, geo, gold, 0.5);
      const pad = mm(geo, 1.6);
      const corners = [
        [pad, pad, 0.35],
        [geo.width - pad, pad, Math.PI - 0.35],
        [pad, geo.height - pad, -0.35],
        [geo.width - pad, geo.height - pad, Math.PI + 0.35],
      ];
      const size = mm(geo, 7);
      for (const [x, y, angle] of corners) {
        pineSprig(ctx, x, y, size, angle, gold);
      }
    },
  },
  {
    id: 'candycane',
    name: 'Candy cane',
    swatch: ['#fdf6f2', '#cf2030', '#f7d9dd'],
    ink: '#8f1524',
    subInk: 'rgba(143,21,36,0.6)',
    base(ctx, geo) {
      fill(ctx, geo, '#fdf6f2');
      // Candy stripes at 45°, wide enough to read at 2 inches across.
      ctx.save();
      ctx.translate(geo.width / 2, geo.height / 2);
      ctx.rotate(-Math.PI / 4);
      const band = mm(geo, 4.6);
      const span = Math.hypot(geo.width, geo.height) * 1.4;
      ctx.fillStyle = '#cf2030';
      for (let offset = -span; offset < span; offset += band * 2) {
        ctx.fillRect(offset, -span, band, span * 2);
      }
      ctx.restore();
    },
    detail(ctx, geo) {
      keyline(ctx, geo, '#ffffff', 0.8);
      // Cover the stripes behind the caption so the words stay legible.
      ctx.fillStyle = '#fdf6f2';
      ctx.fillRect(geo.content.x, geo.footerY, geo.content.w, geo.height - geo.footerY - geo.content.y + mm(geo, 4));
    },
  },
  {
    id: 'snowfall',
    name: 'Snowfall',
    swatch: ['#eaf4fb', '#9cc6e2', '#ffffff'],
    ink: '#26445e',
    subInk: 'rgba(38,68,94,0.62)',
    base(ctx, geo) {
      verticalGradient(ctx, geo, '#f4fbff', '#dceaf5');
      const random = seeded(19);
      for (let i = 0; i < 26; i += 1) {
        const x = random() * geo.width;
        const y = random() * geo.height;
        const radius = mm(geo, 0.9 + random() * 1.8);
        snowflake(ctx, x, y, radius, 'rgba(255,255,255,0.95)', Math.max(1, mm(geo, 0.22)));
      }
    },
    detail(ctx, geo) {
      keyline(ctx, geo, '#9cc6e2', 0.5);
      const random = seeded(41);
      for (let i = 0; i < 10; i += 1) {
        const x = random() * geo.width;
        const y = random() * geo.height;
        snowflake(ctx, x, y, mm(geo, 1.4 + random()), 'rgba(122,170,206,0.55)', Math.max(1, mm(geo, 0.2)));
      }
    },
  },
  {
    id: 'goldribbon',
    name: 'Gold ribbon',
    swatch: ['#f7f1e4', '#e0b667', '#b8903f'],
    ink: '#6b4c1e',
    subInk: 'rgba(107,76,30,0.6)',
    base(ctx, geo) {
      fill(ctx, geo, '#f7f1e4');
    },
    detail(ctx, geo) {
      keyline(ctx, geo, gold, 0.9);
      keyline(ctx, geo, 'rgba(184,144,63,0.55)', 0.25);
      // A ribbon crossing each corner, drawn as two crossing bands with a knot.
      const inset = mm(geo, 2.6);
      const length = mm(geo, 9);
      const width = mm(geo, 2.1);
      const corners = [
        [inset, inset, 0],
        [geo.width - inset, inset, Math.PI / 2],
        [geo.width - inset, geo.height - inset, Math.PI],
        [inset, geo.height - inset, -Math.PI / 2],
      ];
      for (const [x, y, angle] of corners) {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(angle);
        ctx.fillStyle = gold;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(length, 0);
        ctx.lineTo(length - width * 0.5, width * 0.5);
        ctx.lineTo(0, width * 0.5);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(0, length);
        ctx.lineTo(width * 0.5, length);
        ctx.lineTo(width * 0.5, 0);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = '#b8903f';
        ctx.beginPath();
        ctx.arc(0, 0, width * 0.62, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    },
  },
  {
    id: 'holly',
    name: 'Holly & berries',
    swatch: ['#14432f', '#b3202e', '#2c7a52'],
    ink: '#f3ead8',
    subInk: 'rgba(243,234,216,0.66)',
    base(ctx, geo) {
      verticalGradient(ctx, geo, '#1a5540', '#0e3325');
    },
    detail(ctx, geo) {
      keyline(ctx, geo, 'rgba(243,234,216,0.6)', 0.4);
      const inset = mm(geo, 3.2);
      const clusters = [
        [inset, inset, 0.5],
        [geo.width - inset, inset, Math.PI - 0.5],
        [inset, geo.height - inset, -0.5],
        [geo.width - inset, geo.height - inset, Math.PI + 0.5],
      ];
      const leaf = mm(geo, 5);
      for (const [x, y, angle] of clusters) {
        hollyLeaf(ctx, x, y, leaf, angle - 0.5, '#2c7a52');
        hollyLeaf(ctx, x, y, leaf * 0.86, angle + 0.45, '#357f58');
        ctx.fillStyle = '#b3202e';
        for (const [dx, dy, r] of [[0.1, 0.18, 0.055], [0.34, 0.06, 0.048], [0.22, 0.34, 0.044]]) {
          ctx.beginPath();
          ctx.arc(x + leaf * dx, y + leaf * dy, leaf * r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    },
  },
  {
    id: 'nordic',
    name: 'Nordic knit',
    swatch: ['#b3202e', '#f3ead8', '#7d1320'],
    ink: '#fbf3e6',
    subInk: 'rgba(251,243,230,0.68)',
    base(ctx, geo) {
      fill(ctx, geo, '#b3202e');
      // A Fair Isle zigzag, repeated across the whole sheet: the photos cover the
      // middle, so what remains reads as a knitted border.
      const random = seeded(3);
      ctx.strokeStyle = 'rgba(255,255,255,0.16)';
      ctx.lineWidth = mm(geo, 0.9);
      const stepY = mm(geo, 5.4);
      const stepX = mm(geo, 5.4);
      for (let y = stepY; y < geo.height; y += stepY * 2) {
        ctx.beginPath();
        for (let x = -stepX; x < geo.width + stepX; x += stepX) {
          ctx.moveTo(x, y);
          ctx.lineTo(x + stepX / 2, y - stepY * 0.42);
          ctx.lineTo(x + stepX, y);
        }
        ctx.stroke();
      }
      ctx.fillStyle = 'rgba(255,255,255,0.12)';
      for (let i = 0; i < 120; i += 1) {
        const x = random() * geo.width;
        const y = random() * geo.height;
        ctx.fillRect(x, y, mm(geo, 0.5), mm(geo, 0.5));
      }
    },
    detail(ctx, geo) {
      keyline(ctx, geo, '#fbf3e6', 0.7);
      // Two solid rules with a dotted row between them, the way a knit border
      // finishes an edge.
      const c = geo.content;
      const offset = mm(geo, 1.1);
      ctx.strokeStyle = 'rgba(251,243,230,0.8)';
      ctx.lineWidth = mm(geo, 0.35);
      ctx.setLineDash([mm(geo, 0.5), mm(geo, 0.9)]);
      ctx.strokeRect(c.x - offset, c.y - offset, c.w + offset * 2, c.h + offset * 2);
      ctx.setLineDash([]);
    },
  },
  {
    id: 'frostedpine',
    name: 'Frosted pine',
    swatch: ['#12333c', '#bfe3ea', '#1f5560'],
    ink: '#e6f3f5',
    subInk: 'rgba(230,243,245,0.62)',
    base(ctx, geo) {
      verticalGradient(ctx, geo, '#1b4a55', '#0d272e');
      // Frosted branches along the top and bottom edges.
      const random = seeded(11);
      const drawBranch = (y, direction) => {
        ctx.strokeStyle = 'rgba(191,227,234,0.4)';
        ctx.lineWidth = mm(geo, 0.22);
        for (let x = 0; x < geo.width; x += mm(geo, 3.5)) {
          const height = mm(geo, 3 + random() * 5) * direction;
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x, y + height);
          for (let needle = 1; needle <= 4; needle += 1) {
            const t = needle / 4.6;
            const ny = y + height * t;
            const spread = mm(geo, 1.5) * (1 - t * 0.5);
            ctx.moveTo(x, ny);
            ctx.lineTo(x - spread, ny + spread * 0.8 * direction);
            ctx.moveTo(x, ny);
            ctx.lineTo(x + spread, ny + spread * 0.8 * direction);
          }
          ctx.stroke();
        }
      };
      drawBranch(0, 1);
      drawBranch(geo.height, -1);
    },
    detail(ctx, geo) {
      keyline(ctx, geo, 'rgba(191,227,234,0.75)', 0.4);
    },
  },
  {
    id: 'baubles',
    name: 'Bauble lights',
    swatch: ['#2a1733', '#e8443f', '#d8a049'],
    ink: '#f7e9d2',
    subInk: 'rgba(247,233,210,0.65)',
    base(ctx, geo) {
      verticalGradient(ctx, geo, '#371d42', '#1c1024');
    },
    detail(ctx, geo) {
      keyline(ctx, geo, 'rgba(216,160,73,0.8)', 0.45);
      // A swag of bulbs down each long edge, with a warm glow on the paper.
      const colors = [
        ['#e8443f', '#ffd9c7', 'rgba(232,68,63,0.30)'],
        ['#d8a049', '#fff0c4', 'rgba(216,160,73,0.30)'],
        ['#5fc4a8', '#d4fff2', 'rgba(95,196,168,0.28)'],
      ];
      const drawSwag = (x, fromY, toY) => {
        const count = Math.max(4, Math.round((toY - fromY) / mm(geo, 14)));
        ctx.strokeStyle = 'rgba(247,233,210,0.35)';
        ctx.lineWidth = mm(geo, 0.2);
        ctx.beginPath();
        for (let i = 0; i <= count; i += 1) {
          const t = i / count;
          const y = fromY + (toY - fromY) * t;
          const wobble = Math.sin(t * Math.PI * 2) * mm(geo, 1.1);
          if (i === 0) ctx.moveTo(x + wobble, y);
          else ctx.lineTo(x + wobble, y);
        }
        ctx.stroke();
        for (let i = 0; i <= count; i += 1) {
          const t = i / count;
          const y = fromY + (toY - fromY) * t;
          const wobble = Math.sin(t * Math.PI * 2) * mm(geo, 1.1);
          bauble(ctx, x + wobble, y, mm(geo, 1.5), colors[i % colors.length], colors[i % colors.length][2]);
        }
      };
      const inset = mm(geo, 3.4);
      drawSwag(inset, mm(geo, 8), geo.height - mm(geo, 8));
      drawSwag(geo.width - inset, mm(geo, 8), geo.height - mm(geo, 8));
    },
  },
  {
    id: 'starlight',
    name: 'Starlight',
    swatch: ['#101a3a', '#d8a049', '#25356b'],
    ink: '#f2e8d5',
    subInk: 'rgba(242,232,213,0.62)',
    base(ctx, geo) {
      verticalGradient(ctx, geo, '#1a2a5c', '#0b1229');
      const random = seeded(23);
      for (let i = 0; i < 90; i += 1) {
        const x = random() * geo.width;
        const y = random() * geo.height;
        const radius = mm(geo, 0.3 + random() * 0.7);
        ctx.fillStyle = `rgba(242,232,213,${0.25 + random() * 0.5})`;
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    },
    detail(ctx, geo) {
      keyline(ctx, geo, 'rgba(216,160,73,0.6)', 0.4);
      const random = seeded(59);
      for (let i = 0; i < 9; i += 1) {
        const x = random() * geo.width;
        const y = random() * geo.height;
        star(ctx, x, y, mm(geo, 1.5 + random() * 1.6), gold);
      }
      const corners = [
        [mm(geo, 5), mm(geo, 5)],
        [geo.width - mm(geo, 5), mm(geo, 5)],
        [mm(geo, 5), geo.height - mm(geo, 5)],
        [geo.width - mm(geo, 5), geo.height - mm(geo, 5)],
      ];
      for (const [x, y] of corners) {
        sparkle(ctx, x, y, mm(geo, 3.4), 'rgba(242,232,213,0.85)');
        star(ctx, x, y, mm(geo, 1.9), gold);
      }
    },
  },
  {
    id: 'plaid',
    name: 'Winter plaid',
    swatch: ['#8c1f2b', '#f3ead8', '#4a5d3a'],
    ink: '#f7efdd',
    subInk: 'rgba(247,239,221,0.66)',
    base(ctx, geo) {
      fill(ctx, geo, '#8c1f2b');
      // A tartan: broad and narrow bands in two colours, crossing.
      const bands = [
        { color: 'rgba(243,234,216,0.34)', width: 7, step: 22 },
        { color: 'rgba(74,93,58,0.55)', width: 2.5, step: 22 },
        { color: 'rgba(243,234,216,0.18)', width: 1.2, step: 11 },
      ];
      for (const band of bands) {
        ctx.fillStyle = band.color;
        for (let x = 0; x < geo.width; x += mm(geo, band.step)) {
          ctx.fillRect(x, 0, mm(geo, band.width), geo.height);
        }
        for (let y = 0; y < geo.height; y += mm(geo, band.step)) {
          ctx.fillRect(0, y, geo.width, mm(geo, band.width));
        }
      }
    },
    detail(ctx, geo) {
      keyline(ctx, geo, 'rgba(247,239,221,0.55)', 0.4);
    },
  },
];

function hexRgb(color) {
  const match = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(color || '');
  return match ? match.slice(1).map((channel) => parseInt(channel, 16)) : null;
}

function readableInk(color) {
  const rgb = hexRgb(color) ?? [23, 16, 32];
  const luminance = rgb
    .map((channel) => channel / 255)
    .map((channel) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
    .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
  return luminance > 0.48 ? '#171020' : '#fff8e9';
}

function softInk(color, opacity = 0.68) {
  const [r, g, b] = hexRgb(color) ?? [23, 16, 32];
  return `rgba(${r},${g},${b},${opacity})`;
}

/** Builds a printable frame from a small, locally-saved design description. */
export function customFrameFromDesign(design, logo = null) {
  const baseColor = /^#[\da-f]{6}$/i.test(design.baseColor || '') ? design.baseColor : '#0f3a2b';
  const accentColor = /^#[\da-f]{6}$/i.test(design.accentColor || '') ? design.accentColor : '#e0b667';
  const name = String(design.name || 'Custom frame').trim().slice(0, 32) || 'Custom frame';
  const label = String(design.label || '').trim().slice(0, 28);
  const pattern = ['dots', 'stripes', 'solid'].includes(design.pattern) ? design.pattern : 'dots';

  return {
    id: design.id,
    name,
    swatch: [baseColor, accentColor, accentColor],
    ink: readableInk(baseColor),
    subInk: softInk(readableInk(baseColor), 0.68),
    plate: baseColor,
    base(ctx, geo) {
      fill(ctx, geo, baseColor);
    },
    detail(ctx, geo) {
      if (pattern === 'dots') {
        ctx.fillStyle = softInk(accentColor, 0.56);
        const step = mm(geo, 3.6);
        for (let y = step; y < geo.height; y += step) {
          for (let x = step + (Math.round(y / step) % 2) * step / 2; x < geo.width; x += step) {
            ctx.beginPath();
            ctx.arc(x, y, mm(geo, 0.42), 0, Math.PI * 2);
            ctx.fill();
          }
        }
      } else if (pattern === 'stripes') {
        ctx.save();
        ctx.translate(geo.width / 2, geo.height / 2);
        ctx.rotate(-Math.PI / 4);
        ctx.fillStyle = softInk(accentColor, 0.42);
        const span = Math.hypot(geo.width, geo.height) * 1.4;
        const band = mm(geo, 0.7);
        for (let offset = -span; offset < span; offset += mm(geo, 5.2)) {
          ctx.fillRect(offset, -span, band, span * 2);
        }
        ctx.restore();
      }

      keyline(ctx, geo, accentColor, 0.55);

      if (label || (logo?.complete && logo.naturalWidth)) {
        const pad = mm(geo, 0.65);
        const top = pad;
        const bandHeight = Math.max(mm(geo, 3.1), geo.margin - pad * 2);
        ctx.fillStyle = accentColor;
        ctx.fillRect(pad, top, geo.width - pad * 2, bandHeight);

        const logoSize = logo?.complete && logo.naturalWidth
          ? Math.min(bandHeight * 0.68, mm(geo, 4.2))
          : 0;
        if (logoSize) {
          const scale = Math.min(logoSize / logo.naturalWidth, logoSize / logo.naturalHeight);
          const width = logo.naturalWidth * scale;
          const height = logo.naturalHeight * scale;
          ctx.drawImage(logo, pad + mm(geo, 0.5), top + (bandHeight - height) / 2, width, height);
        }

        if (label) {
          const fontSize = Math.max(mm(geo, 1.4), Math.min(mm(geo, 2.2), bandHeight * 0.56));
          ctx.fillStyle = readableInk(accentColor);
          ctx.font = `600 ${fontSize}px Fraunces, Georgia, serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(
            label,
            geo.width / 2 + (logoSize ? logoSize * 0.35 : 0),
            top + bandHeight / 2,
            geo.width - pad * 2 - logoSize * 2.2
          );
        }
      }
    },
  };
}

export const NO_FRAME = { id: 'none', name: 'No frame', swatch: ['#fffdf9', '#e6ded2', '#cfc4b4'], ink: '#191022', subInk: 'rgba(25,16,34,0.55)' };

export function frameById(id) {
  if (!id || id === 'none') return null;
  return FRAMES.find((frame) => frame.id === id) ?? null;
}