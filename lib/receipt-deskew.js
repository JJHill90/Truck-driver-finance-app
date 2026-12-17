/**
 * Straighten a phone photo before OCR.
 * EXIF orientation is applied first. A small greyscale copy is then searched
 * for the in-plane rotation (about -20° to 20°) that makes text lines
 * horizontal, plus a mild shear when the page is skewed rather than spun.
 * Upright receipts are returned unchanged so a clean scan is not re-encoded.
 */

const SEARCH_WIDTH = 420;

async function loadSharp() {
  try {
    return require("sharp");
  } catch {
    return null;
  }
}

function varianceScore(binary, width, height, angleDeg) {
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cx = (width - 1) / 2;
  const cy = (height - 1) / 2;
  const rows = new Float64Array(height);
  const step = width > 280 ? 2 : 1;
  for (let y = 0; y < height; y += step) {
    const row = y * width;
    const dy = y - cy;
    for (let x = 0; x < width; x += step) {
      if (!binary[row + x]) continue;
      const dx = x - cx;
      const yr = Math.round(sin * dx + cos * dy + cy);
      if (yr >= 0 && yr < height) rows[yr] += 1;
    }
  }
  let sum = 0;
  for (let i = 0; i < height; i += 1) sum += rows[i];
  const mean = sum / height;
  let score = 0;
  for (let i = 0; i < height; i += 1) {
    const delta = rows[i] - mean;
    score += delta * delta;
  }
  return score;
}

/**
 * Angle, in degrees, that should be passed to a clockwise image rotate
 * to put text lines back on the horizontal. 0 means leave the pixels.
 */
function detectSkewDegrees(gray, width, height) {
  const w = width | 0;
  const h = height | 0;
  if (w < 24 || h < 24 || !gray || gray.length < w * h) return 0;
  let dark = 0;
  const total = w * h;
  for (let i = 0; i < total; i += 1) {
    if (gray[i] < 160) dark += 1;
  }
  const inkIsLight = dark > total * 0.55;
  const binary = new Uint8Array(total);
  let ink = 0;
  for (let i = 0; i < total; i += 1) {
    const pixel = gray[i];
    const isInk = inkIsLight ? pixel > 200 : pixel < 150;
    if (isInk) {
      binary[i] = 1;
      ink += 1;
    }
  }
  if (ink < 40 || ink > total * 0.85) return 0;

  const upright = varianceScore(binary, w, h, 0);
  let best = 0;
  let bestScore = upright;
  for (let angle = -20; angle <= 20; angle += 1) {
    const score = varianceScore(binary, w, h, angle);
    if (score > bestScore) {
      bestScore = score;
      best = angle;
    }
  }
  const around = best;
  for (let angle = around - 1; angle <= around + 1; angle += 0.5) {
    const score = varianceScore(binary, w, h, angle);
    if (score > bestScore) {
      bestScore = score;
      best = angle;
    }
  }
  if (bestScore < upright * 1.03) return 0;
  if (Math.abs(best) < 0.8) return 0;
  return Math.round(best * 2) / 2;
}

function detectShear(gray, width, height) {
  const w = width | 0;
  const h = height | 0;
  let n = 0;
  let sumY = 0;
  let sumX = 0;
  let sumYY = 0;
  let sumXY = 0;
  for (let y = 0; y < h; y += 2) {
    let sx = 0;
    let count = 0;
    const row = y * w;
    for (let x = 0; x < w; x += 2) {
      if (gray[row + x] < 150) {
        sx += x;
        count += 1;
      }
    }
    if (count < 4) continue;
    const x = sx / count;
    n += 1;
    sumY += y;
    sumX += x;
    sumYY += y * y;
    sumXY += y * x;
  }
  if (n < 8) return 0;
  const denom = n * sumYY - sumY * sumY;
  if (Math.abs(denom) < 1) return 0;
  const slope = (n * sumXY - sumY * sumX) / denom;
  const degrees = (Math.atan(slope) * 180) / Math.PI;
  if (!Number.isFinite(degrees) || Math.abs(degrees) < 2.5 || Math.abs(degrees) > 18) return 0;
  return Math.round(degrees * 2) / 2;
}

async function sampleGray(sharp, buffer) {
  const { data, info } = await sharp(buffer, { failOn: "none" })
    .rotate()
    .resize({ width: SEARCH_WIDTH, withoutEnlargement: true })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/**
 * EXIF-normalise, then deskew. Returns the original buffer when the page
 * is already upright and has no orientation flag.
 */
async function straightenReceiptPhoto(buffer) {
  if (!buffer || buffer.length < 200) return buffer;
  const sharp = await loadSharp();
  if (!sharp) return buffer;
  let meta;
  try {
    meta = await sharp(buffer, { failOn: "none" }).metadata();
  } catch {
    return buffer;
  }
  const needsExif = meta.orientation && meta.orientation > 1;
  let oriented = buffer;
  if (needsExif) {
    try {
      oriented = await sharp(buffer, { failOn: "none" }).rotate().toBuffer();
    } catch {
      oriented = buffer;
    }
  }
  let sample;
  try {
    sample = await sampleGray(sharp, oriented);
  } catch {
    return oriented;
  }
  const angle = detectSkewDegrees(sample.data, sample.width, sample.height);
  const shear = angle === 0 ? detectShear(sample.data, sample.width, sample.height) : 0;
  if (angle === 0 && shear === 0) return oriented;
  try {
    let pipeline = sharp(oriented, { failOn: "none" });
    if (angle !== 0) {
      pipeline = pipeline.rotate(angle, { background: { r: 255, g: 255, b: 255 } });
    }
    if (shear !== 0) {
      const k = Math.tan((shear * Math.PI) / 180);
      pipeline = pipeline.affine(
        [
          [1, k],
          [0, 1],
        ],
        { background: { r: 255, g: 255, b: 255 } }
      );
    }
    return await pipeline.toBuffer();
  } catch {
    return oriented;
  }
}

module.exports = {
  detectSkewDegrees,
  detectShear,
  straightenReceiptPhoto,
};
