// Tests mathématiques de conformité ISO/IEC 18004 de presentation/qr.js :
// motifs de recherche, timing, BCH format, Golay version, syndromes Reed-Solomon = 0,
// et décodage inverse complet des octets UTF-8 jusqu'à l'URL d'origine.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const qr = require('./qr.js');
const { EXP, LOG, VERSIONS, bchFormat, bchVersion } = qr._internal;

function gfMul(a, b) {
  return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]];
}

// Évalue un bloc (data + ec) aux racines α^0 .. α^(ecLen-1) : tout syndrome doit valoir 0.
function verifySyndrome(block, ecLen) {
  for (let i = 0; i < ecLen; i++) {
    let sum = 0;
    const root = EXP[i];
    for (let j = 0; j < block.length; j++) sum = gfMul(sum, root) ^ block[j];
    if (sum !== 0) return false;
  }
  return true;
}

// Décodeur minimal indépendant : relit les bits depuis la matrice finale après démasquage.
function decodeMatrix(encoded) {
  const { size, modules, version } = encoded;
  // Relit les 15 bits de format sur copie 1 et copie 2 et vérifie qu'ils sont identiques.
  let fmt1 = 0;
  for (let i = 0; i <= 5; i++) fmt1 = (fmt1 << 1) | modules[8][i];
  fmt1 = (fmt1 << 1) | modules[8][7];
  fmt1 = (fmt1 << 1) | modules[8][8];
  fmt1 = (fmt1 << 1) | modules[7][8];
  for (let i = 5; i >= 0; i--) fmt1 = (fmt1 << 1) | modules[i][8];

  let fmt2 = 0;
  for (let i = 0; i < 7; i++) fmt2 = (fmt2 << 1) | modules[size - 1 - i][8];
  for (let i = 0; i < 8; i++) fmt2 = (fmt2 << 1) | modules[8][size - 8 + i];
  assert.equal(fmt1, fmt2, 'les deux copies du format doivent être identiques');

  const unmaskedFmt = fmt1 ^ 0x5412;
  const eccLevel = (unmaskedFmt >> 13) & 3;
  const mask = (unmaskedFmt >> 10) & 7;
  assert.equal(eccLevel, 0, 'niveau de correction M (= 00)');
  assert.equal(fmt1, bchFormat(mask));

  // Reconstitue les zones fixes exactement selon ISO/IEC 18004.
  const fixed = Array.from({ length: size }, () => new Uint8Array(size));
  const mark = (r, c) => { if (r >= 0 && c >= 0 && r < size && c < size) fixed[r][c] = 1; };
  for (const [r0, c0] of [[0, 0], [0, size - 7], [size - 7, 0]]) {
    for (let dr = -1; dr <= 7; dr++) for (let dc = -1; dc <= 7; dc++) mark(r0 + dr, c0 + dc);
  }
  for (const r of VERSIONS[version][5]) {
    for (const c of VERSIONS[version][5]) {
      if (fixed[r][c]) continue;
      for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) mark(r + dr, c + dc);
    }
  }
  for (let i = 8; i < size - 8; i++) { mark(6, i); mark(i, 6); }
  for (let i = 0; i < 9; i++) { mark(8, i); mark(i, 8); }
  for (let i = 0; i < 8; i++) { mark(8, size - 1 - i); mark(size - 1 - i, 8); }
  mark(size - 8, 8);
  if (version >= 7) {
    for (let i = 0; i < 18; i++) {
      mark(size - 11 + (i % 3), Math.floor(i / 3));
      mark(Math.floor(i / 3), size - 11 + (i % 3));
    }
  }

  const maskFns = [
    (r, c) => (r + c) % 2 === 0,
    (r) => r % 2 === 0,
    (_r, c) => c % 3 === 0,
    (r, c) => (r + c) % 3 === 0,
    (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
    (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
    (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
    (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
  ];
  const fn = maskFns[mask];

  // Relit les bits en zigzag.
  const bits = [];
  let upward = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (let step = 0; step < size; step++) {
      const row = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = col - dx;
        if (fixed[row][c]) continue;
        bits.push(modules[row][c] ^ (fn(row, c) ? 1 : 0));
      }
    }
    upward = !upward;
  }

  const [ecLen, g1, d1, g2, d2] = VERSIONS[version];
  const totalBytes = g1 * (d1 + ecLen) + g2 * (d2 + ecLen);
  const codewords = [];
  for (let i = 0; i < totalBytes; i++) {
    let v = 0;
    for (let k = 0; k < 8; k++) v = (v << 1) | bits[i * 8 + k];
    codewords.push(v);
  }

  // Désentrelace les blocs et vérifie le syndrome Reed-Solomon de chaque bloc.
  const nbBlocks = g1 + g2;
  const blocksData = Array.from({ length: nbBlocks }, () => []);
  const blocksEc = Array.from({ length: nbBlocks }, () => []);
  let idx = 0;
  for (let i = 0; i < Math.max(d1, d2); i++) {
    for (let b = 0; b < nbBlocks; b++) {
      const lim = b < g1 ? d1 : d2;
      if (i < lim) blocksData[b].push(codewords[idx++]);
    }
  }
  for (let i = 0; i < ecLen; i++) {
    for (let b = 0; b < nbBlocks; b++) blocksEc[b].push(codewords[idx++]);
  }
  for (let b = 0; b < nbBlocks; b++) {
    assert.equal(verifySyndrome([...blocksData[b], ...blocksEc[b]], ecLen), true, `syndrome RS invalide bloc ${b}`);
  }

  // Reconstruit le flux de bits de données -> mode octet -> texte UTF-8.
  const flat = blocksData.flat();
  const dataBits = [];
  for (const b of flat) for (let k = 7; k >= 0; k--) dataBits.push((b >> k) & 1);
  const readBits = (pos, len) => {
    let v = 0;
    for (let i = 0; i < len; i++) v = (v << 1) | dataBits[pos + i];
    return v;
  };
  assert.equal(readBits(0, 4), 0b0100, 'mode octet');
  const countBits = version <= 9 ? 8 : 16;
  const len = readBits(4, countBits);
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) bytes[i] = readBits(4 + countBits + i * 8, 8);
  return new TextDecoder().decode(bytes);
}

describe('Encodeur QR code ISO/IEC 18004 (presentation/qr.js)', () => {
  test('valeurs BCH de référence ISO/IEC 18004 (format M/0 et version 7)', () => {
    assert.equal(bchFormat(0), 0x5412);
    assert.equal(bchVersion(7), 0x07c94);
  });

  for (const url of [
    'http://a.fr/',
    'https://pockami.fr/',
    'https://pockami.exemple.fr/application/',
    'https://intranet.direction.exemple.fr/outils/managers/pockami/?canal=pilote',
    'https://intranet.tres-long-domaine-entreprise.exemple.fr/espaces/rh/accompagnement/managers/pockami/version-installable/?source=qr&pilote=trimestre-1',
  ]) {
    test(`encodage, syndromes RS = 0 et décodage exact : ${url.slice(0, 48)}`, () => {
      const encoded = qr.encode(url);
      assert.equal(decodeMatrix(encoded), url);
      // Vérifie les motifs de recherche dans les 3 coins et le module sombre fixe.
      for (const [r0, c0] of [[0, 0], [0, encoded.size - 7], [encoded.size - 7, 0]]) {
        assert.equal(encoded.modules[r0][c0], 1);
        assert.equal(encoded.modules[r0 + 3][c0 + 3], 1);
        assert.equal(encoded.modules[r0 + 1][c0 + 1], 0);
      }
      assert.equal(encoded.modules[encoded.size - 8][8], 1);
    });
  }

  test('toSVG produit un SVG autonome avec marge blanche et aria-label', () => {
    const svg = qr.toSVG('https://pockami.fr/', { label: 'QR code vers Pockami' });
    assert.match(svg, /^<svg[^>]+viewBox="0 0 \d+ \d+"[^>]+role="img"[^>]+aria-label="QR code vers Pockami"/);
    assert.match(svg, /<rect width="\d+" height="\d+" fill="#FFFFFF"\/>/);
    assert.match(svg, /<path d="M[^"]+" fill="#1B1F24"\/>/);
  });
});
