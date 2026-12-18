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

function angleFromBinary(binary, width, height) {
  const cropped = cropBinary(binary, width, height) || { binary, width, height };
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
  // A pale upright docket can beat the upright score by a few percent on
  // shadow noise. A real skew (a page turned 8–20°) jumps the score.
  if (!(upright > 0) || bestScore < upright * 1.15) return 0;
  if (Math.abs(best) < 0.8) return 0;
  return Math.round(best * 2) / 2;
}

const PAPER_LUMINANCE = 168;

function countMask(mask) {
  let n = 0;
  for (let i = 0; i < mask.length; i += 1) n += mask[i];
  return n;
}

function dilateHorizontal(mask, width, height, radius) {
  const out = new Uint8Array(width * height);
  const r = radius | 0;
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    let run = 0;
    for (let x = 0; x < width; x += 1) {
      if (mask[row + x]) run = r + 1;
      if (run > 0) {
        out[row + x] = 1;
        run -= 1;
      }
    }
    run = 0;
    for (let x = width - 1; x >= 0; x -= 1) {
      if (mask[row + x]) run = r + 1;
      if (run > 0) {
        out[row + x] = 1;
        run -= 1;
      }
    }
  }
  return out;
}

function dilateVertical(mask, width, height, radius) {
  const out = new Uint8Array(width * height);
  const r = radius | 0;
  for (let x = 0; x < width; x += 1) {
    let run = 0;
    for (let y = 0; y < height; y += 1) {
      const i = y * width + x;
      if (mask[i]) run = r + 1;
      if (run > 0) {
        out[i] = 1;
        run -= 1;
      }
    }
    run = 0;
    for (let y = height - 1; y >= 0; y -= 1) {
      const i = y * width + x;
      if (mask[i]) run = r + 1;
      if (run > 0) {
        out[i] = 1;
        run -= 1;
      }
    }
  }
  return out;
}

function dilateMask(mask, width, height, radius) {
  if (radius <= 0) return mask;
  return dilateVertical(dilateHorizontal(mask, width, height, radius), width, height, radius);
}

function invertMask(mask) {
  const out = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i += 1) out[i] = mask[i] ? 0 : 1;
  return out;
}

function erodeMask(mask, width, height, radius) {
  if (radius <= 0) return mask;
  const dilated = dilateMask(invertMask(mask), width, height, radius);
  const out = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i += 1) out[i] = dilated[i] ? 0 : 1;
  return out;
}

function closeMask(mask, width, height, radius) {
  return erodeMask(dilateMask(mask, width, height, radius), width, height, radius);
}

function borderMostlyDark(gray, width, height) {
  let dark = 0;
  let n = 0;
  const mark = (i) => {
    n += 1;
    if (gray[i] < 150) dark += 1;
  };
  for (let x = 0; x < width; x += 1) {
    mark(x);
    mark((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y += 1) {
    mark(y * width);
    mark(y * width + width - 1);
  }
  return n > 0 && dark / n >= 0.62;
}

/**
 * Bright paper sitting inside a darker desk. Returns the paper mask, or null
 * when the page already fills the frame (upright scan on white).
 */
function findDeskPaper(gray, width, height) {
  const w = width | 0;
  const h = height | 0;
  const total = w * h;
  if (w < 48 || h < 48 || !gray || gray.length < total) return null;
  if (!borderMostlyDark(gray, w, h)) return null;
  const mask = new Uint8Array(total);
  let bright = 0;
  for (let i = 0; i < total; i += 1) {
    if (gray[i] >= PAPER_LUMINANCE) {
      mask[i] = 1;
      bright += 1;
    }
  }
  const ratio = bright / total;
  if (ratio < 0.1 || ratio > 0.8) return null;
  return mask;
}

function maskAreaAtAngle(mask, width, height, angleDeg) {
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cx = (width - 1) / 2;
  const cy = (height - 1) / 2;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const step = width > 280 ? 2 : 1;
  for (let y = 0; y < height; y += step) {
    const row = y * width;
    const dy = y - cy;
    for (let x = 0; x < width; x += step) {
      if (!mask[row + x]) continue;
      const dx = x - cx;
      const xr = cos * dx - sin * dy;
      const yr = sin * dx + cos * dy;
      if (xr < minX) minX = xr;
      if (xr > maxX) maxX = xr;
      if (yr < minY) minY = yr;
      if (yr > maxY) maxY = yr;
    }
  }
  if (!Number.isFinite(minX)) return Infinity;
  return (maxX - minX) * (maxY - minY);
}

function minAreaAngle(mask, width, height) {
  const upright = maskAreaAtAngle(mask, width, height, 0);
  let best = 0;
  let bestArea = upright;
  for (let angle = -36; angle <= 36; angle += 1) {
    const area = maskAreaAtAngle(mask, width, height, angle);
    if (area < bestArea) {
      bestArea = area;
      best = angle;
    }
  }
  const around = best;
  for (let angle = around - 1; angle <= around + 1; angle += 0.5) {
    const area = maskAreaAtAngle(mask, width, height, angle);
    if (area < bestArea) {
      bestArea = area;
      best = angle;
    }
  }
  if (!(bestArea < upright * 0.97)) return 0;
  if (Math.abs(best) < 0.8) return 0;
  return Math.round(best * 2) / 2;
}

/**
 * Skew of the dark ink that sits inside the bright paper, not the desk.
 * The paper mask is closed so text holes fill, then eroded so the edge and
 * drop shadow are not treated as ink.
 */
function skewInsidePaper(gray, width, height, bright) {
  const closed = closeMask(bright, width, height, 3);
  let inset = erodeMask(closed, width, height, 3);
  if (countMask(inset) < 80) inset = closed;
  const ink = new Uint8Array(width * height);
  let n = 0;
  for (let i = 0; i < gray.length; i += 1) {
    if (inset[i] && gray[i] < 150) {
      ink[i] = 1;
      n += 1;
    }
  }
  if (n >= 40) {
    const fromText = angleFromBinary(ink, width, height);
    if (fromText !== 0) return fromText;
  }
  return minAreaAngle(closed, width, height);
}

/**
 * Angle, in degrees, that should be passed to a clockwise image rotate
 * to put text lines back on the horizontal. 0 means leave the pixels.
 */
function detectSkewDegrees(gray, width, height) {
  const w = width | 0;
  const h = height | 0;
  if (w < 24 || h < 24 || !gray || gray.length < w * h) return 0;
  const desk = findDeskPaper(gray, w, h);
  if (desk) return skewInsidePaper(gray, w, h, desk);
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
  return angleFromBinary(binary, w, h);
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

function solidPaperMask(gray, width, height) {
  const bright = new Uint8Array(width * height);
  for (let i = 0; i < gray.length; i += 1) {
    if (gray[i] >= PAPER_LUMINANCE) bright[i] = 1;
  }
  const scale = Math.max(1, width / SEARCH_WIDTH);
  const closeR = Math.max(2, Math.round(3 * scale));
  const insetR = Math.max(3, Math.round(6 * scale));
  const closed = closeMask(bright, width, height, closeR);
  const inset = erodeMask(closed, width, height, insetR);
  if (countMask(inset) >= width * height * 0.06) return inset;
  return closed;
}

/**
 * Rotate so the paper is level, fill the new corners with white, then crop
 * to the paper. The crop mask is rotated on black so the white fill is not
 * mistaken for more paper.
 */
async function cropDeskReceipt(sharp, buffer, angle) {
  const { data, info } = await sharp(buffer, { failOn: "none" }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const width = info.width;
  const height = info.height;
  const solid = solidPaperMask(data, width, height);
  const raw = Buffer.alloc(width * height);
  for (let i = 0; i < solid.length; i += 1) raw[i] = solid[i] ? 255 : 0;
  const maskPng = await sharp(raw, { raw: { width, height, channels: 1 } }).png().toBuffer();
  const background = { r: 255, g: 255, b: 255 };
  const rotatedColor = angle
    ? await sharp(buffer, { failOn: "none" }).rotate(angle, { background }).png().toBuffer()
    : await sharp(buffer, { failOn: "none" }).png().toBuffer();
  const rotatedMask = angle
    ? await sharp(maskPng, { failOn: "none" }).rotate(angle, { background: "#000000" }).greyscale().raw().toBuffer({ resolveWithObject: true })
    : { data: raw, info: { width, height } };
  const mw = rotatedMask.info.width;
  const mh = rotatedMask.info.height;
  const channels = rotatedMask.info.channels || 1;
  const pixels = rotatedMask.data;
  let minX = mw;
  let minY = mh;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < mh; y += 1) {
    const row = y * mw * channels;
    for (let x = 0; x < mw; x += 1) {
      if (pixels[row + x * channels] < 128) continue;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < minX || maxY < minY) return rotatedColor;
  const colorMeta = await sharp(rotatedColor).metadata();
  const colorW = colorMeta.width || mw;
  const colorH = colorMeta.height || mh;
  const sx = colorW / mw;
  const sy = colorH / mh;
  const left = Math.max(0, Math.floor(minX * sx));
  const top = Math.max(0, Math.floor(minY * sy));
  const right = Math.min(colorW, Math.ceil((maxX + 1) * sx));
  const bottom = Math.min(colorH, Math.ceil((maxY + 1) * sy));
  const cropW = right - left;
  const cropH = bottom - top;
  if (cropW < 48 || cropH < 48) return rotatedColor;
  if (left === 0 && top === 0 && cropW === colorW && cropH === colorH) return rotatedColor;
  return sharp(rotatedColor).extract({ left, top, width: cropW, height: cropH }).png().toBuffer();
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
  const desk = findDeskPaper(sample.data, sample.width, sample.height);
  const angle = desk
    ? skewInsidePaper(sample.data, sample.width, sample.height, desk)
    : detectSkewDegrees(sample.data, sample.width, sample.height);
  if (desk) {
    try {
      return await cropDeskReceipt(sharp, oriented, angle);
    } catch {
      return oriented;
    }
  }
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
