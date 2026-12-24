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

/** Long edge for Tesseract copies. Phone captures stay at 1080p; this is the OCR copy. */
const SCAN_LONG_EDGE = 1600;

/**
 * @param {Buffer} buffer
 * @param {{ limit?: number }} [options] Build only the first N copies. A clear
 * receipt stops after the boosted copy; a blank page must not pay for every
 * contrast transform.
 */
async function prepReceiptImages(buffer, options = {}) {
  const limit = Math.max(1, Math.min(7, Number(options && options.limit) || 7));
  const sharp = await loadSharp();
  if (!sharp || !buffer || !buffer.length) return [buffer];
  let source = buffer;
  try {
    const { straightenReceiptPhoto } = require("./receipt-deskew");
    source = await straightenReceiptPhoto(buffer);
  } catch {
    source = buffer;
  }
  try {
    const meta = await sharp(source, { failOn: "none" }).metadata();
    const srcWidth = meta.width || 800;
    let faded = srcWidth < 720;
    let dim = false;
    try {
      const stats = await sharp(source, { failOn: "none" }).greyscale().stats();
      const channel = stats.channels[0] || {};
      faded = faded || (channel.max - channel.min < 190 && channel.stdev < 58);
      dim = (channel.mean || 0) > 0 && channel.mean < 125;
    } catch {
      /* keep the width check */
    }
    // Upscale small or faded phone crops. Resizing an already-sharp page turns
    // "TAX INVOICE" into salad and moves the total off the printed figure.
    let page = sharp(source, { failOn: "none" }).rotate();
    if (srcWidth < 720 || ((faded || dim) && srcWidth < 1000)) {
      page = page.resize({
        width: Math.min(SCAN_LONG_EDGE, Math.round(srcWidth * 2)),
        withoutEnlargement: false,
      });
    }
    const oriented = await page.png().toBuffer();
    const out = [];
    out.push(oriented);
    if (out.length >= limit) return out;
    let claheSharp = null;
    try {
      claheSharp = await sharp(oriented)
        .greyscale()
        .clahe({ width: 16, height: 16 })
        .sharpen({ sigma: 1.1 })
        .normalise()
        .png()
        .toBuffer();
    } catch {
      claheSharp = null;
    }
    const boosted = await sharp(oriented)
      .greyscale()
      .normalise()
      .linear(1.8, -50)
      .sharpen()
      .png()
      .toBuffer();
    // Dim indoor phone photos lose faint thermal print on a hard stretch.
    // CLAHE lifts the shadowed slip before the later threshold copies.
    if ((faded || dim) && claheSharp) {
      out.push(claheSharp);
      if (out.length >= limit) return out;
      out.push(boosted);
      if (out.length >= limit) return out;
    } else {
      out.push(boosted);
      if (out.length >= limit) return out;
    }
    const hard = await sharp(boosted).threshold(140).png().toBuffer();
    out.push(hard);
    if (out.length >= limit) return out;
    if (!claheSharp) claheSharp = boosted;
    if (!(faded || dim)) {
      out.push(claheSharp);
      if (out.length >= limit) return out;
    }
    if (out.length >= limit) return out;
    let clahe = boosted;
    try {
      clahe = await sharp(oriented).greyscale().clahe({ width: 32, height: 32 }).normalise().png().toBuffer();
    } catch {
      clahe = boosted;
    }
    out.push(clahe);
    if (out.length >= limit) return out;
    const heavy = await sharp(oriented)
      .greyscale()
      .normalise()
      .linear(2.6, -80)
      .sharpen()
      .threshold(115)
      .png()
      .toBuffer();
    out.push(heavy);
    if (out.length >= limit) return out;
    const grey = await sharp(oriented).greyscale().normalise().png().toBuffer();
    const threshold = await sharp(grey).threshold(128).png().toBuffer();
    out.push(threshold);
    if (out.length >= limit) return out;
    out.push(grey);
    return out.slice(0, limit);
  } catch {
    return [buffer];
  }
}

async function limitScanBuffer(buffer) {
  const sharp = await loadSharp();
  if (!sharp || !buffer || buffer.length < 200) return buffer;
  try {
    const meta = await sharp(buffer, { failOn: "none" }).metadata();
    const wide = (meta.width || 0) > 1920 || (meta.height || 0) > 1920;
    if (!wide && buffer.length < 1_500_000) return buffer;
    return sharp(buffer, { failOn: "none" })
      .rotate()
      .resize({ width: 1920, height: 1920, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 82 })
      .toBuffer();
  } catch {
    return buffer;
  }
}

module.exports = { prepReceiptImages, limitScanBuffer, SCAN_LONG_EDGE };
