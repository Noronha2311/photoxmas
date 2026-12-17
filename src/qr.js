// A dependency-free QR encoder, byte mode, error correction level M.
//
// Written out rather than pulled from a CDN so the booth works on a venue
// network with no internet, which is the normal case at an event. Byte mode at
// level M covers the URLs this app generates (well under 100 characters) in
// versions 1–6.

const ECC_LEVEL_M = 0; // index into the tables below

// Version 1..10 capacity: [totalCodewords, dataCodewords] at level M.
const CAPACITY_M = {
  1: { total: 26, data: 16, ecPerBlock: 10, blocks: 1 },
  2: { total: 44, data: 28, ecPerBlock: 16, blocks: 1 },
  3: { total: 70, data: 44, ecPerBlock: 26, blocks: 1 },
  4: { total: 100, data: 64, ecPerBlock: 18, blocks: 2 },
  5: { total: 134, data: 86, ecPerBlock: 24, blocks: 2 },
  6: { total: 172, data: 108, ecPerBlock: 16, blocks: 4 },
  7: { total: 196, data: 124, ecPerBlock: 18, blocks: 4 },
  8: { total: 242, data: 154, ecPerBlock: 22, blocks: 4 },
  9: { total: 292, data: 182, ecPerBlock: 22, blocks: 5 },
  10: { total: 346, data: 216, ecPerBlock: 26, blocks: 5 },
};

// Alignment pattern centres per version.
const ALIGNMENT = {
  1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30],
  6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50],
};

// ---------------------------------------------------------------------------
// Galois field arithmetic for Reed–Solomon
// ---------------------------------------------------------------------------

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) EXP[i] = EXP[i - 255];
})();

const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);

function rsGenerator(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], EXP[i]);
    }
    poly = next;
  }
  return poly;
}

function rsEncode(data, ecCount) {
  const generator = rsGenerator(ecCount);
  const remainder = new Array(ecCount).fill(0);
  for (const byte of data) {
    const factor = byte ^ remainder[0];
    remainder.shift();
    remainder.push(0);
    for (let i = 0; i < ecCount; i += 1) {
      remainder[i] ^= gfMul(generator[i + 1], factor);
    }
  }
  return remainder;
}

// ---------------------------------------------------------------------------
// Bit stream
// ---------------------------------------------------------------------------

class BitBuffer {
  constructor() { this.bits = []; }
  push(value, length) {
    for (let i = length - 1; i >= 0; i -= 1) {
      this.bits.push((value >>> i) & 1);
    }
  }
  get length() { return this.bits.length; }
  toBytes() {
    const bytes = [];
    for (let i = 0; i < this.bits.length; i += 8) {
      let byte = 0;
      for (let j = 0; j < 8; j += 1) byte = (byte << 1) | (this.bits[i + j] ?? 0);
      bytes.push(byte);
    }
    return bytes;
  }
}

// ---------------------------------------------------------------------------
// Encoding
// ---------------------------------------------------------------------------

function utf8Bytes(text) {
  return Array.from(new TextEncoder().encode(text));
}

function chooseVersion(byteLength) {
  for (let version = 1; version <= 10; version += 1) {
    const cap = CAPACITY_M[version];
    // 4 bits mode + character count bits (8 for versions 1-9, 16 for 10+)
    const countBits = version < 10 ? 8 : 16;
    const needed = Math.ceil((4 + countBits + byteLength * 8) / 8);
    if (needed <= cap.data) return version;
  }
  return null;
}

function buildDataCodewords(bytes, version) {
  const cap = CAPACITY_M[version];
  const buffer = new BitBuffer();
  buffer.push(0b0100, 4);                       // byte mode
  buffer.push(bytes.length, version < 10 ? 8 : 16);
  for (const byte of bytes) buffer.push(byte, 8);

  const capacityBits = cap.data * 8;
  // Terminator, up to four zero bits.
  buffer.push(0, Math.min(4, capacityBits - buffer.length));
  // Pad to a byte boundary.
  while (buffer.length % 8 !== 0) buffer.push(0, 1);

  const data = buffer.toBytes();
  const padBytes = [0xec, 0x11];
  let padIndex = 0;
  while (data.length < cap.data) {
    data.push(padBytes[padIndex % 2]);
    padIndex += 1;
  }
  return data;
}

function buildCodewords(bytes) {
  const version = chooseVersion(bytes.length);
  if (!version) return null;

  const cap = CAPACITY_M[version];
  const data = buildDataCodewords(bytes, version);

  const blockSize = Math.floor(cap.data / cap.blocks);
  const blocks = [];
  for (let i = 0; i < cap.blocks; i += 1) {
    const start = i * blockSize;
    const chunk = data.slice(start, start + blockSize);
    blocks.push({ data: chunk, ec: rsEncode(chunk, cap.ecPerBlock) });
  }

  // Interleave data then EC codewords, as the spec requires.
  const result = [];
  for (let i = 0; i < blockSize; i += 1) {
    for (const block of blocks) {
      if (i < block.data.length) result.push(block.data[i]);
    }
  }
  for (let i = 0; i < cap.ecPerBlock; i += 1) {
    for (const block of blocks) result.push(block.ec[i]);
  }

  return { version, codewords: result };
}

// ---------------------------------------------------------------------------
// Matrix construction
// ---------------------------------------------------------------------------

function createMatrix(size) {
  return {
    size,
    modules: Array.from({ length: size }, () => new Array(size).fill(false)),
    reserved: Array.from({ length: size }, () => new Array(size).fill(false)),
  };
}

function placeFinder(matrix, row, col) {
  for (let r = -1; r <= 7; r += 1) {
    for (let c = -1; c <= 7; c += 1) {
      const rr = row + r;
      const cc = col + c;
      if (rr < 0 || rr >= matrix.size || cc < 0 || cc >= matrix.size) continue;
      const isBorder = r === 0 || r === 6 || c === 0 || c === 6;
      const isCore = r >= 2 && r <= 4 && c >= 2 && c <= 4;
      matrix.modules[rr][cc] = isBorder || isCore;
      matrix.reserved[rr][cc] = true;
    }
  }
}

function placeAlignment(matrix, version) {
  const centres = ALIGNMENT[version] ?? [];
  for (const row of centres) {
    for (const col of centres) {
      // Skip the three that would collide with finder patterns.
      if ((row === 6 && col === 6) || (row === 6 && col === centres[centres.length - 1])
        || (row === centres[centres.length - 1] && col === 6)) continue;
      for (let r = -2; r <= 2; r += 1) {
        for (let c = -2; c <= 2; c += 1) {
          const isDark = Math.max(Math.abs(r), Math.abs(c)) !== 1;
          matrix.modules[row + r][col + c] = isDark;
          matrix.reserved[row + r][col + c] = true;
        }
      }
    }
  }
}

function placeTiming(matrix) {
  for (let i = 8; i < matrix.size - 8; i += 1) {
    const dark = i % 2 === 0;
    if (!matrix.reserved[6][i]) {
      matrix.modules[6][i] = dark;
      matrix.reserved[6][i] = true;
    }
    if (!matrix.reserved[i][6]) {
      matrix.modules[i][6] = dark;
      matrix.reserved[i][6] = true;
    }
  }
}

function reserveFormat(matrix) {
  const size = matrix.size;
  for (let i = 0; i < 9; i += 1) {
    if (!matrix.reserved[8][i]) matrix.reserved[8][i] = true;
    if (!matrix.reserved[i][8]) matrix.reserved[i][8] = true;
  }
  for (let i = 0; i < 8; i += 1) {
    matrix.reserved[8][size - 1 - i] = true;
    matrix.reserved[size - 1 - i][8] = true;
  }
  matrix.reserved[size - 8][8] = true;
  matrix.modules[size - 8][8] = true; // the dark module
}

function placeFormat(matrix, maskPattern) {
  const size = matrix.size;
  const eccBits = ECC_LEVEL_M === 0 ? 0 : 0; // level M uses bits 00
  const data = (eccBits << 3) | maskPattern;
  const bits = [];
  for (let i = 4; i >= 0; i -= 1) bits.push((data >>> i) & 1);

  // BCH(15,5) error correction for the format information.
  let bch = data << 10;
  for (let i = 14; i >= 10; i -= 1) {
    if ((bch >>> i) & 1) bch ^= 0x537 << (i - 10);
  }
  const formatValue = ((data << 10) | bch) ^ 0x5412;
  const formatBits = [];
  for (let i = 14; i >= 0; i -= 1) formatBits.push((formatValue >>> i) & 1);

  // First copy: around the top-left finder.
  const positionsA = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
  ];
  // Second copy: split between the other two finders.
  const positionsB = [
    [size - 1, 8], [size - 2, 8], [size - 3, 8], [size - 4, 8],
    [size - 5, 8], [size - 6, 8], [size - 7, 8],
    [8, size - 8], [8, size - 7], [8, size - 6], [8, size - 5],
    [8, size - 4], [8, size - 3], [8, size - 2], [8, size - 1],
  ];

  formatBits.forEach((bit, index) => {
    if (positionsA[index]) matrix.modules[positionsA[index][0]][positionsA[index][1]] = !!bit;
    if (positionsB[index]) matrix.modules[positionsB[index][0]][positionsB[index][1]] = !!bit;
  });
}

function placeData(matrix, codewords) {
  const size = matrix.size;
  const bits = [];
  for (const byte of codewords) {
    for (let i = 7; i >= 0; i -= 1) bits.push((byte >>> i) & 1);
  }

  let bitIndex = 0;
  let upward = true;

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5; // the timing column is not data
    for (let step = 0; step < size; step += 1) {
      const row = upward ? size - 1 - step : step;
      for (let offset = 0; offset < 2; offset += 1) {
        const col = right - offset;
        if (matrix.reserved[row][col]) continue;
        const bit = bitIndex < bits.length ? !!bits[bitIndex] : false;
        matrix.modules[row][col] = bit;
        bitIndex += 1;
      }
    }
    upward = !upward;
  }
}

const MASKS = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

function applyMask(matrix, pattern) {
  const mask = MASKS[pattern];
  for (let r = 0; r < matrix.size; r += 1) {
    for (let c = 0; c < matrix.size; c += 1) {
      if (!matrix.reserved[r][c] && mask(r, c)) {
        matrix.modules[r][c] = !matrix.modules[r][c];
      }
    }
  }
}

/** Penalty score from the spec's four rules; lower is better. */
function penalty(matrix) {
  const size = matrix.size;
  let score = 0;
  const get = (r, c) => matrix.modules[r][c];

  // Rule 1: runs of five or more.
  for (let r = 0; r < size; r += 1) {
    let run = 1;
    for (let c = 1; c < size; c += 1) {
      if (get(r, c) === get(r, c - 1)) {
        run += 1;
      } else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  for (let c = 0; c < size; c += 1) {
    let run = 1;
    for (let r = 1; r < size; r += 1) {
      if (get(r, c) === get(r - 1, c)) {
        run += 1;
      } else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) score += 3 + (run - 5);
  }

  // Rule 2: 2×2 blocks of one colour.
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const value = get(r, c);
      if (value === get(r, c + 1) && value === get(r + 1, c) && value === get(r + 1, c + 1)) {
        score += 3;
      }
    }
  }

  // Rule 3: finder-like patterns.
  const patterns = [
    [true, false, true, true, true, false, true, false, false, false, false],
    [false, false, false, false, true, false, true, true, true, false, true],
  ];
  const matches = (cells) => patterns.some((pattern) =>
    pattern.every((value, index) => cells[index] === value));
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c <= size - 11; c += 1) {
      const cells = [];
      for (let i = 0; i < 11; i += 1) cells.push(get(r, c + i));
      if (matches(cells)) score += 40;
    }
  }
  for (let c = 0; c < size; c += 1) {
    for (let r = 0; r <= size - 11; r += 1) {
      const cells = [];
      for (let i = 0; i < 11; i += 1) cells.push(get(r + i, c));
      if (matches(cells)) score += 40;
    }
  }

  // Rule 4: dark/light balance.
  let dark = 0;
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) if (get(r, c)) dark += 1;
  }
  const ratio = (dark * 100) / (size * size);
  score += Math.floor(Math.abs(ratio - 50) / 5) * 10;

  return score;
}

/**
 * Encodes text and returns a matrix of booleans (true = dark).
 * @returns {{size:number, modules:boolean[][]}|null}
 */
export function encode(text) {
  const bytes = utf8Bytes(text);
  const built = buildCodewords(bytes);
  if (!built) return null;

  const { version, codewords } = built;
  const size = version * 4 + 17;

  let best = null;
  let bestScore = Infinity;

  for (let pattern = 0; pattern < 8; pattern += 1) {
    const matrix = createMatrix(size);
    placeFinder(matrix, 0, 0);
    placeFinder(matrix, 0, size - 7);
    placeFinder(matrix, size - 7, 0);
    placeAlignment(matrix, version);
    placeTiming(matrix);
    reserveFormat(matrix);
    placeData(matrix, codewords);
    applyMask(matrix, pattern);
    placeFormat(matrix, pattern);

    const score = penalty(matrix);
    if (score < bestScore) {
      bestScore = score;
      best = matrix;
    }
  }

  return best;
}

/** Draws a QR matrix onto a canvas, with a quiet zone. */
export function drawToCanvas(canvas, matrix, moduleSize = 6, quietModules = 4) {
  if (!matrix) return;
  const total = (matrix.size + quietModules * 2) * moduleSize;
  canvas.width = total;
  canvas.height = total;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, total, total);
  ctx.fillStyle = '#171020';

  for (let row = 0; row < matrix.size; row += 1) {
    for (let col = 0; col < matrix.size; col += 1) {
      if (!matrix.modules[row][col]) continue;
      ctx.fillRect(
        (col + quietModules) * moduleSize,
        (row + quietModules) * moduleSize,
        moduleSize,
        moduleSize
      );
    }
  }
}