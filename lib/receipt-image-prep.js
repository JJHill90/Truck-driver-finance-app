/**
 * Extra copies of a receipt photo for Tesseract.
 * EXIF rotate, upscale, greyscale, contrast, CLAHE and a hard threshold.
 * sharp is optional: if it cannot load, the original buffer is the only copy.
 *
 * Optional receiptType:
 * - receipt: thermal till-slip tuning (the default path)
 * - long: keep horizontal text width on a tall narrow docket
 * - a4: keep wide invoice tables and fine print, without thermal sharpening
 */

async function loadSharp() {
  try {
    return require("sharp");
  } catch {
    return null;
  }
}

function receiptTypeOf(options) {
  try {
    const { normalizeReceiptType, currentReceiptType } = require("./scan-receipt-type");
    return normalizeReceiptType(options && options.receiptType) || currentReceiptType();
  } catch {
    return "";
  }
}

/** Long edge for Tesseract copies. Phone captures stay at 1080p; this is the OCR copy. */
const SCAN_LONG_EDGE = 1600;
const LONG_RECEIPT_MIN_WIDTH = 720;
const LONG_RECEIPT_MAX_HEIGHT = 2800;
const A4_LONG_EDGE = 1800;

async function orientAndScale(sharp, source, receiptType) {
  const meta = await sharp(source, { failOn: "none" }).metadata();
  const srcWidth = meta.width || 800;
  const srcHeight = meta.height || 800;
  let page = sharp(source, { failOn: "none" }).rotate();

  if (receiptType === "long") {
    let width = srcWidth;
    let height = srcHeight;
    if (width < LONG_RECEIPT_MIN_WIDTH) {
      const scale = LONG_RECEIPT_MIN_WIDTH / Math.max(1, width);
      width = LONG_RECEIPT_MIN_WIDTH;
      height = Math.round(srcHeight * scale);
    }
    if (height > LONG_RECEIPT_MAX_HEIGHT) {
      const scale = LONG_RECEIPT_MAX_HEIGHT / height;
      const nextWidth = Math.max(1, Math.round(width * scale));
      // Keep enough width for the printed line even if the docket stays tall.
      if (nextWidth >= Math.min(LONG_RECEIPT_MIN_WIDTH, srcWidth) || srcWidth < 360) {
        width = nextWidth;
        height = LONG_RECEIPT_MAX_HEIGHT;
      }
    }
    if (width !== srcWidth || height !== srcHeight) {
      page = page.resize({
        width,
        height,
        fit: "fill",
        withoutEnlargement: false,
      });
    }
    return { page, srcWidth, srcHeight };
  }

  if (receiptType === "a4") {
    const long = Math.max(srcWidth, srcHeight);
    if (long > A4_LONG_EDGE) {
      page = page.resize({
        width: A4_LONG_EDGE,
        height: A4_LONG_EDGE,
        fit: "inside",
        withoutEnlargement: true,
      });
    } else if (srcWidth < 900) {
      page = page.resize({
        width: Math.min(A4_LONG_EDGE, Math.round(srcWidth * 1.35)),
        withoutEnlargement: false,
      });
    }
    return { page, srcWidth, srcHeight };
  }

  return { page, srcWidth, srcHeight, thermal: true };
}

/**
 * @param {Buffer} buffer
 * @param {{ limit?: number, receiptType?: string }} [options] Build only the first N copies. A clear
 * receipt stops after the boosted copy; a blank page must not pay for every
 * contrast transform.
 */
async function prepReceiptImages(buffer, options = {}) {
  const limit = Math.max(1, Math.min(7, Number(options && options.limit) || 7));
  const receiptType = receiptTypeOf(options);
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
    const scaled = await orientAndScale(sharp, source, receiptType);
    const srcWidth = scaled.srcWidth;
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

    let page = scaled.page;
    if (scaled.thermal) {
      // Upscale small or faded phone crops. Resizing an already-sharp page turns
      // "TAX INVOICE" into salad and moves the total off the printed figure.
      if (srcWidth < 720 || ((faded || dim) && srcWidth < 1000)) {
        page = page.resize({
          width: Math.min(SCAN_LONG_EDGE, Math.round(srcWidth * 2)),
          withoutEnlargement: false,
        });
      }
    }

    const oriented = await page.png().toBuffer();
    const out = [];
    out.push(oriented);
    if (out.length >= limit) return out;

    if (receiptType === "a4") {
      const mild = await sharp(oriented)
        .greyscale()
        .normalise()
        .sharpen({ sigma: 0.6 })
        .png()
        .toBuffer();
      out.push(mild);
      if (out.length >= limit) return out;
      const contrast = await sharp(oriented).greyscale().linear(1.25, -12).png().toBuffer();
      out.push(contrast);
      if (out.length >= limit) return out;
      const grey = await sharp(oriented).greyscale().png().toBuffer();
      out.push(grey);
      return out.slice(0, limit);
    }

    let claheSharp = null;
    try {
      claheSharp = await sharp(oriented)
        .greyscale()
        .clahe({ width: 16, height: 16 })
        .sharpen({ sigma: receiptType === "long" ? 0.8 : 1.1 })
        .normalise()
        .png()
        .toBuffer();
    } catch {
      claheSharp = null;
    }
    const boosted = await sharp(oriented)
      .greyscale()
      .normalise()
      .linear(receiptType === "long" ? 1.55 : 1.8, receiptType === "long" ? -36 : -50)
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

async function limitScanBuffer(buffer, options = {}) {
  const sharp = await loadSharp();
  if (!sharp || !buffer || buffer.length < 200) return buffer;
  const receiptType = receiptTypeOf(options);
  try {
    const meta = await sharp(buffer, { failOn: "none" }).metadata();
    const width = meta.width || 0;
    const height = meta.height || 0;
    if (receiptType === "long") {
      let nextW = width;
      let nextH = height;
      if (nextW > 0 && nextW < LONG_RECEIPT_MIN_WIDTH) {
        const scale = LONG_RECEIPT_MIN_WIDTH / nextW;
        nextW = LONG_RECEIPT_MIN_WIDTH;
        nextH = Math.round(nextH * scale);
      }
      if (nextH > LONG_RECEIPT_MAX_HEIGHT) {
        const scale = LONG_RECEIPT_MAX_HEIGHT / nextH;
        const scaledW = Math.max(1, Math.round(nextW * scale));
        if (scaledW >= Math.min(LONG_RECEIPT_MIN_WIDTH, width) || width < 360) {
          nextW = scaledW;
          nextH = LONG_RECEIPT_MAX_HEIGHT;
        }
      }
      if (nextW === width && nextH === height && buffer.length < 1_500_000) return buffer;
      return sharp(buffer, { failOn: "none" })
        .rotate()
        .resize({ width: nextW, height: nextH, fit: "fill" })
        .jpeg({ quality: 86 })
        .toBuffer();
    }
    if (receiptType === "a4") {
      const long = Math.max(width, height);
      if (long <= A4_LONG_EDGE && buffer.length < 1_800_000) return buffer;
      return sharp(buffer, { failOn: "none" })
        .rotate()
        .resize({ width: A4_LONG_EDGE, height: A4_LONG_EDGE, fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 88 })
        .toBuffer();
    }
    const wide = width > 1920 || height > 1920;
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

module.exports = {
  prepReceiptImages,
  limitScanBuffer,
  SCAN_LONG_EDGE,
  LONG_RECEIPT_MIN_WIDTH,
  LONG_RECEIPT_MAX_HEIGHT,
  A4_LONG_EDGE,
};
