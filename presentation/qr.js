// Générateur de QR code vectoriel autonome (ISO/IEC 18004, versions 1 à 10, niveau M, mode octet).
// Zéro dépendance, zéro appel réseau : génère un SVG net directement dans le navigateur.
(function (root) {
  'use strict';

  // Tables GF(256) (polynôme primitif 0x11D).
  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  for (let i = 0, x = 1; i < 255; i++) {
    EXP[i] = x;
    EXP[i + 255] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }

  function gfMul(a, b) {
    return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]];
  }

  function rsGenerator(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
      const next = new Array(poly.length + 1).fill(0);
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], EXP[i]);
      }
      poly = next;
    }
    return poly;
  }

  function rsEncode(data, ecCount) {
    const gen = rsGenerator(ecCount);
    const rem = new Uint8Array(ecCount);
    for (let i = 0; i < data.length; i++) {
      const factor = data[i] ^ rem[0];
      for (let j = 0; j < ecCount - 1; j++) rem[j] = rem[j + 1] ^ gfMul(gen[j + 1], factor);
      rem[ecCount - 1] = gfMul(gen[ecCount], factor);
    }
    return rem;
  }

  // Versions 1 à 10, correction M : [ecParBloc, nbBlocsG1, dataG1, nbBlocsG2, dataG2, alignements]
  const VERSIONS = [
    null,
    [10, 1, 16, 0, 0, []],
    [16, 1, 28, 0, 0, [6, 18]],
    [26, 1, 44, 0, 0, [6, 22]],
    [18, 2, 32, 0, 0, [6, 26]],
    [24, 2, 43, 0, 0, [6, 30]],
    [16, 4, 27, 0, 0, [6, 34]],
    [18, 4, 31, 0, 0, [6, 22, 38]],
    [22, 2, 38, 2, 39, [6, 24, 42]],
    [22, 3, 36, 2, 37, [6, 26, 46]],
    [26, 4, 43, 1, 44, [6, 28, 50]],
  ];

  function toUtf8Bytes(text) {
    if (typeof TextEncoder !== 'undefined') return Array.from(new TextEncoder().encode(text));
    const out = [];
    for (let i = 0; i < text.length; i++) {
      let c = text.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
    return out;
  }

  function pickVersion(byteLen) {
    for (let v = 1; v < VERSIONS.length; v++) {
      const [, g1, d1, g2, d2] = VERSIONS[v];
      const totalDataBytes = g1 * d1 + g2 * d2;
      const countBits = v <= 9 ? 8 : 16;
      const neededBits = 4 + countBits + byteLen * 8;
      if (neededBits <= totalDataBytes * 8) return v;
    }
    throw new Error('URL trop longue pour le QR code (max 213 octets).');
  }

  function buildCodewords(bytes, version) {
    const [ecLen, g1, d1, g2, d2] = VERSIONS[version];
    const totalDataBytes = g1 * d1 + g2 * d2;
    const countBits = version <= 9 ? 8 : 16;

    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
    };
    pushBits(0b0100, 4); // mode octet
    pushBits(bytes.length, countBits);
    for (const b of bytes) pushBits(b, 8);
    // Terminateur (jusqu'à 4 zéros) puis alignement sur l'octet.
    const maxBits = totalDataBytes * 8;
    for (let i = 0; i < 4 && bits.length < maxBits; i++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);

    const data = [];
    for (let i = 0; i < bits.length; i += 8) {
      let v = 0;
      for (let k = 0; k < 8; k++) v = (v << 1) | bits[i + k];
      data.push(v);
    }
    const pads = [0xec, 0x11];
    for (let p = 0; data.length < totalDataBytes; p++) data.push(pads[p & 1]);

    // Découpage en blocs et calcul Reed-Solomon.
    const dataBlocks = [];
    const ecBlocks = [];
    let offset = 0;
    const addBlocks = (count, len) => {
      for (let i = 0; i < count; i++) {
        const blk = data.slice(offset, offset + len);
        offset += len;
        dataBlocks.push(blk);
        ecBlocks.push(rsEncode(blk, ecLen));
      }
    };
    addBlocks(g1, d1);
    addBlocks(g2, d2);

    // Entrelacement des octets de données puis des octets de correction.
    const out = [];
    const maxDataLen = Math.max(d1, d2);
    for (let i = 0; i < maxDataLen; i++) {
      for (const blk of dataBlocks) if (i < blk.length) out.push(blk[i]);
    }
    for (let i = 0; i < ecLen; i++) {
      for (const blk of ecBlocks) out.push(blk[i]);
    }
    return out;
  }

  function bchFormat(mask) {
    // Niveau M = 00 -> 5 bits = mask (0..7)
    const data = mask & 7;
    let rem = data << 10;
    for (let i = 14; i >= 10; i--) {
      if ((rem >> i) & 1) rem ^= 0x537 << (i - 10);
    }
    return ((data << 10) | rem) ^ 0x5412;
  }

  function bchVersion(version) {
    let rem = version << 12;
    for (let i = 17; i >= 12; i--) {
      if ((rem >> i) & 1) rem ^= 0x1f25 << (i - 12);
    }
    return (version << 12) | rem;
  }

  const MASKS = [
    (r, c) => (r + c) % 2 === 0,
    (r) => r % 2 === 0,
    (_r, c) => c % 3 === 0,
    (r, c) => (r + c) % 3 === 0,
    (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
    (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
    (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
    (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
  ];

  function createBaseGrid(version) {
    const size = version * 4 + 17;
    const grid = Array.from({ length: size }, () => new Uint8Array(size));
    const fixed = Array.from({ length: size }, () => new Uint8Array(size));

    const set = (r, c, val) => {
      if (r >= 0 && c >= 0 && r < size && c < size) {
        grid[r][c] = val ? 1 : 0;
        fixed[r][c] = 1;
      }
    };

    // Motifs de recherche (3 coins) + séparateurs blancs.
    const finder = (r0, c0) => {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
          const border = dr === 0 || dr === 6 || dc === 0 || dc === 6;
          const center = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
          set(r0 + dr, c0 + dc, inBox && (border || center));
        }
      }
    };
    finder(0, 0);
    finder(0, size - 7);
    finder(size - 7, 0);

    // Motifs d'alignement.
    const aligns = VERSIONS[version][5];
    for (const r of aligns) {
      for (const c of aligns) {
        if (fixed[r][c]) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
            set(r + dr, c + dc, dark);
          }
        }
      }
    }

    // Motifs de synchronisation.
    for (let i = 8; i < size - 8; i++) {
      if (!fixed[6][i]) set(6, i, i % 2 === 0);
      if (!fixed[i][6]) set(i, 6, i % 2 === 0);
    }

    // Réserve les zones de format + module sombre fixe.
    for (let i = 0; i < 9; i++) {
      if (!fixed[8][i]) set(8, i, 0);
      if (!fixed[i][8]) set(i, 8, 0);
    }
    for (let i = 0; i < 8; i++) {
      if (!fixed[8][size - 1 - i]) set(8, size - 1 - i, 0);
      if (!fixed[size - 1 - i][8]) set(size - 1 - i, 8, 0);
    }
    set(size - 8, 8, 1);

    // Information de version (versions 7 à 10).
    if (version >= 7) {
      const vBits = bchVersion(version);
      for (let i = 0; i < 18; i++) {
        const bit = (vBits >> i) & 1;
        const a = size - 11 + (i % 3);
        const b = Math.floor(i / 3);
        set(a, b, bit);
        set(b, a, bit);
      }
    }

    return { size, grid, fixed };
  }

  function placeData(grid, fixed, codewords) {
    const size = grid.length;
    let bitIdx = 0;
    const totalBits = codewords.length * 8;
    let upward = true;

    for (let col = size - 1; col > 0; col -= 2) {
      if (col === 6) col--; // saute la colonne de synchronisation
      for (let step = 0; step < size; step++) {
        const row = upward ? size - 1 - step : step;
        for (let dx = 0; dx < 2; dx++) {
          const c = col - dx;
          if (fixed[row][c]) continue;
          let bit = 0;
          if (bitIdx < totalBits) {
            bit = (codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1;
            bitIdx++;
          }
          grid[row][c] = bit;
        }
      }
      upward = !upward;
    }
  }

  function applyFormat(grid, mask) {
    const size = grid.length;
    const fmt = bchFormat(mask);
    const bit = (i) => (fmt >> i) & 1;

    // Copie 1 (autour du motif haut-gauche)
    for (let i = 0; i <= 5; i++) grid[8][i] = bit(14 - i);
    grid[8][7] = bit(8);
    grid[8][8] = bit(7);
    grid[7][8] = bit(6);
    for (let i = 0; i <= 5; i++) grid[5 - i][8] = bit(5 - i);

    // Copie 2 (bas-gauche et haut-droite)
    for (let i = 0; i < 7; i++) grid[size - 1 - i][8] = bit(14 - i);
    for (let i = 0; i < 8; i++) grid[8][size - 8 + i] = bit(7 - i);
  }

  function penalty(grid) {
    const n = grid.length;
    let score = 0;

    // Règle 1 : suites horizontales et verticales >= 5.
    for (let r = 0; r < n; r++) {
      let runR = 1, runC = 1;
      for (let c = 1; c < n; c++) {
        if (grid[r][c] === grid[r][c - 1]) runR++;
        else { if (runR >= 5) score += 3 + (runR - 5); runR = 1; }
        if (grid[c][r] === grid[c - 1][r]) runC++;
        else { if (runC >= 5) score += 3 + (runC - 5); runC = 1; }
      }
      if (runR >= 5) score += 3 + (runR - 5);
      if (runC >= 5) score += 3 + (runC - 5);
    }

    // Règle 2 : blocs 2x2 uniformes.
    for (let r = 0; r < n - 1; r++) {
      for (let c = 0; c < n - 1; c++) {
        const v = grid[r][c];
        if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) score += 3;
      }
    }

    // Règle 3 : motifs proches des coins de recherche.
    const matchPattern = (arr, i) => {
      const p1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
      const p2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
      let ok1 = true, ok2 = true;
      for (let k = 0; k < 11; k++) {
        if (arr[i + k] !== p1[k]) ok1 = false;
        if (arr[i + k] !== p2[k]) ok2 = false;
      }
      return (ok1 ? 40 : 0) + (ok2 ? 40 : 0);
    };
    const colBuf = new Uint8Array(n);
    for (let r = 0; r < n; r++) {
      for (let c = 0; c <= n - 11; c++) score += matchPattern(grid[r], c);
      for (let k = 0; k < n; k++) colBuf[k] = grid[k][r];
      for (let c = 0; c <= n - 11; c++) score += matchPattern(colBuf, c);
    }

    // Règle 4 : équilibre clair/sombre.
    let dark = 0;
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) dark += grid[r][c];
    const pct = (dark * 100) / (n * n);
    score += Math.floor(Math.abs(pct - 50) / 5) * 10;

    return score;
  }

  function encode(text) {
    const bytes = toUtf8Bytes(String(text || ''));
    const version = pickVersion(bytes.length);
    const codewords = buildCodewords(bytes, version);
    const { size, grid: base, fixed } = createBaseGrid(version);
    placeData(base, fixed, codewords);

    let bestGrid = null;
    let bestMask = 0;
    let bestScore = Infinity;

    for (let m = 0; m < 8; m++) {
      const cand = base.map((row) => Uint8Array.from(row));
      const fn = MASKS[m];
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (!fixed[r][c] && fn(r, c)) cand[r][c] ^= 1;
        }
      }
      applyFormat(cand, m);
      const sc = penalty(cand);
      if (sc < bestScore) {
        bestScore = sc;
        bestMask = m;
        bestGrid = cand;
      }
    }

    return { version, mask: bestMask, size, modules: bestGrid, codewords };
  }

  function toSVG(text, opts) {
    const o = opts || {};
    const margin = typeof o.margin === 'number' ? o.margin : 4;
    const fg = o.fg || '#1B1F24';
    const bg = o.bg || '#FFFFFF';
    const label = o.label || 'QR code';
    const { size, modules } = encode(text);
    const total = size + margin * 2;
    const parts = [];

    // Regroupe les modules sombres contigus par ligne pour un tracé compact et sans jointure.
    for (let r = 0; r < size; r++) {
      let c = 0;
      while (c < size) {
        if (!modules[r][c]) { c++; continue; }
        const start = c;
        while (c < size && modules[r][c]) c++;
        const len = c - start;
        parts.push(`M${start + margin} ${r + margin}h${len}v1h-${len}z`);
      }
    }

    const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" role="img" aria-label="${esc(label)}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="${bg}"/><path d="${parts.join('')}" fill="${fg}"/></svg>`;
  }

  const api = { encode, toSVG, _internal: { rsEncode, bchFormat, bchVersion, VERSIONS, EXP, LOG } };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.PockamiQR = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
