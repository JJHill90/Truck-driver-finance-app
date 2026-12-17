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
    // Upscale only small phone crops. Resizing an already-sharp page turns
    // "TAX INVOICE" into salad and moves the total off the printed figure.
    let page = sharp(source, { failOn: "none" }).rotate();
    if (srcWidth < 720) {
      page = page.resize({ width: Math.min(1600, Math.round(srcWidth * 2)), withoutEnlargement: false });
    }
    const oriented = await page.png().toBuffer();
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
    const heavy = await sharp(oriented)
      .greyscale()
      .normalise()
      .linear(2.6, -80)
      .sharpen()
      .threshold(115)
      .png()
      .toBuffer();
    const hard = await sharp(boosted).threshold(140).png().toBuffer();
    // Mild page first. Heavy contrast is for faded thermal paper and garbles
    // clean navy headings into "TAX NWNOCE" if it is tried first.
    return [oriented, boosted, grey, hard, clahe, heavy, threshold];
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
