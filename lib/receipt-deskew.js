/**
 * Straighten a phone photo before OCR.
 * EXIF orientation is applied first. A small greyscale copy is then searched
 * for the in-plane rotation (about -36° to 36°) that makes text lines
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

function otsuThreshold(gray) {
  const hist = new Uint32Array(256);
  for (let i = 0; i < gray.length; i += 1) hist[gray[i]] += 1;
  const total = gray.length;
  let sum = 0;
  for (let i = 0; i < 256; i += 1) sum += i * hist[i];
  let sumB = 0;
  let weightB = 0;
  let max = 0;
  let threshold = 128;
  for (let i = 0; i < 256; i += 1) {
    weightB += hist[i];
    if (!weightB) continue;
    const weightF = total - weightB;
    if (!weightF) break;
    sumB += i * hist[i];
    const meanB = sumB / weightB;
    const meanF = (sum - sumB) / weightF;
    const between = weightB * weightF * (meanB - meanF) * (meanB - meanF);
    if (between > max) {
      max = between;
      threshold = i;
    }
  }
  return threshold;
}

function cropBinary(binary, width, height) {
  let minX = width;
  let minY = height;
  let maxX = 0;
  let maxY = 0;
  let ink = 0;
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      if (!binary[row + x]) continue;
      ink += 1;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (ink < 40) return null;
  const x0 = Math.max(0, minX - 2);
  const y0 = Math.max(0, minY - 2);
  const x1 = Math.min(width - 1, maxX + 2);
  const y1 = Math.min(height - 1, maxY + 2);
  const w = x1 - x0 + 1;
  const h = y1 - y0 + 1;
  if (w < 24 || h < 24) return null;
  if (w === width && h === height) return { binary, width, height };
  const cropped = new Uint8Array(w * h);
  for (let y = 0; y < h; y += 1) {
    cropped.set(binary.subarray((y + y0) * width + x0, (y + y0) * width + x0 + w), y * w);
  }
  return { binary: cropped, width: w, height: h };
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
  let sum = 0;
  const total = w * h;
  for (let i = 0; i < total; i += 1) sum += gray[i];
  const mean = sum / total;
  const threshold = otsuThreshold(gray);
  const inkIsLight = mean < 110;
  const binary = new Uint8Array(total);
  let ink = 0;
  for (let i = 0; i < total; i += 1) {
    const pixel = gray[i];
    const isInk = inkIsLight ? pixel >= threshold : pixel <= threshold;
    if (isInk) {
      binary[i] = 1;
      ink += 1;
    }
  }
  if (ink < 40 || ink > total * 0.85) return 0;
  const cropped = cropBinary(binary, w, h) || { binary, width: w, height: h };
  const pixels = cropped.binary;
  const cw = cropped.width;
  const ch = cropped.height;

  const upright = varianceScore(pixels, cw, ch, 0);
  let best = 0;
  let bestScore = upright;
  for (let angle = -36; angle <= 36; angle += 2) {
    const score = varianceScore(pixels, cw, ch, angle);
    if (score > bestScore) {
      bestScore = score;
      best = angle;
    }
  }
  const around = best;
  for (let angle = around - 2; angle <= around + 2; angle += 0.5) {
    const score = varianceScore(pixels, cw, ch, angle);
    if (score > bestScore) {
      bestScore = score;
      best = angle;
    }
  }
  if (bestScore < upright * 1.02) return 0;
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
  let working = oriented;
  if (angle !== 0) {
    try {
      working = await sharp(oriented, { failOn: "none" })
        .rotate(angle, { background: { r: 255, g: 255, b: 255 } })
        .toBuffer();
    } catch {
      working = oriented;
    }
  }
  let shearSample = sample;
  if (working !== oriented) {
    try {
      shearSample = await sampleGray(sharp, working);
    } catch {
      shearSample = sample;
    }
  }
  const shear = detectShear(shearSample.data, shearSample.width, shearSample.height);
  // A dark header bar on an upright tax invoice looks sloped to the shear
  // fit and stretches "TAX INVOICE" into unreadable letters. Shear is only
  // for a page that was also rotated.
  if (angle === 0 || shear === 0) return angle === 0 ? oriented : working;
  try {
    let pipeline = sharp(working, { failOn: "none" });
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
