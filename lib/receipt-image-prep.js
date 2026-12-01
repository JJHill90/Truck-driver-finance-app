/**
 * Extra copies of a receipt photo for Tesseract.
 * EXIF rotate, upscale, greyscale, contrast, CLAHE and a hard threshold.
 * sharp is optional: if it cannot load, the original buffer is the only copy.
 */

async function loadSharp() {
  try {
    return require("sharp");
  } catch {
    return null;
  }
}

async function prepReceiptImages(buffer) {
  const sharp = await loadSharp();
  if (!sharp || !buffer || !buffer.length) return [buffer];
  try {
    const meta = await sharp(buffer, { failOn: "none" }).metadata();
    const srcWidth = meta.width || 800;
    const srcHeight = meta.height || srcWidth;
    const shortEdge = Math.min(srcWidth, srcHeight);
    const longEdge = Math.max(srcWidth, srcHeight);
    let width = Math.min(2000, srcWidth);
    if (shortEdge > 0 && shortEdge < 1400) {
      const scale = Math.min(1400 / shortEdge, 2400 / longEdge);
      width = Math.round(srcWidth * Math.max(1, scale));
    }
    const oriented = await sharp(buffer, { failOn: "none" })
      .rotate()
      .resize({ width, withoutEnlargement: false })
      .png()
      .toBuffer();
    const grey = await sharp(oriented).greyscale().normalise().png().toBuffer();
    let clahe = grey;
    try {
      clahe = await sharp(oriented).greyscale().clahe({ width: 32, height: 32 }).normalise().png().toBuffer();
    } catch {
      clahe = grey;
    }
    const threshold = await sharp(grey).threshold(128).png().toBuffer();
    const boosted = await sharp(oriented)
      .greyscale()
      .normalise()
      .linear(1.8, -50)
      .sharpen()
      .png()
      .toBuffer();
    const hard = await sharp(boosted).threshold(140).png().toBuffer();
    return [boosted, hard, clahe, threshold, grey];
  } catch {
    return [buffer];
  }
}

async function limitScanBuffer(buffer) {
  const sharp = await loadSharp();
  if (!sharp || !buffer || buffer.length < 200) return buffer;
  try {
    const meta = await sharp(buffer, { failOn: "none" }).metadata();
    const wide = (meta.width || 0) > 2000 || (meta.height || 0) > 2000;
    if (!wide && buffer.length < 1_500_000) return buffer;
    return sharp(buffer, { failOn: "none" })
      .rotate()
      .resize({ width: 2000, height: 2000, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 82 })
      .toBuffer();
  } catch {
    return buffer;
  }
}

module.exports = { prepReceiptImages, limitScanBuffer };
