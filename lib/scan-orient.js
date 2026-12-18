/**
 * Bake phone EXIF orientation into the pixels before OCR and Vision.
 * sharp().rotate() with no angle applies the orientation tag and clears it.
 * A picture that is already upright is returned unchanged.
 */

async function loadSharp() {
  try {
    return require("sharp");
  } catch {
    return null;
  }
}

function jpegOrientationFromBytes(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16) return 1;
  if (buffer[0] !== 0xff || buffer[1] !== 0xd8) return 1;
  let offset = 2;
  while (offset + 4 < buffer.length) {
    if (buffer[offset] !== 0xff) break;
    const marker = buffer[offset + 1];
    if (marker === 0xd8 || marker === 0x01) {
      offset += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) break;
    const size = buffer.readUInt16BE(offset + 2);
    if (size < 2 || offset + 2 + size > buffer.length) break;
    if (marker === 0xe1 && buffer.toString("ascii", offset + 4, offset + 10) === "Exif\0\0") {
      return orientationFromExif(buffer.subarray(offset + 10, offset + 2 + size));
    }
    offset += 2 + size;
  }
  return 1;
}

function orientationFromExif(exif) {
  if (!exif || exif.length < 14) return 1;
  const little = exif.toString("ascii", 0, 2) === "II";
  const read16 = (at) => (little ? exif.readUInt16LE(at) : exif.readUInt16BE(at));
  const read32 = (at) => (little ? exif.readUInt32LE(at) : exif.readUInt32BE(at));
  if (read16(2) !== 0x002a) return 1;
  const ifd = read32(4);
  if (ifd + 2 > exif.length) return 1;
  const count = read16(ifd);
  for (let i = 0; i < count; i += 1) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > exif.length) break;
    if (read16(entry) !== 0x0112) continue;
    const value = read16(entry + 8);
    return value >= 1 && value <= 8 ? value : 1;
  }
  return 1;
}

/**
 * @returns {Promise<Buffer>} upright pixels. Same buffer when no rotation is needed.
 */
async function bakeExifOrientation(buffer) {
  if (!buffer || buffer.length < 32) return buffer;
  const sharp = await loadSharp();
  if (!sharp) return buffer;
  let meta;
  try {
    meta = await sharp(buffer, { failOn: "none" }).metadata();
  } catch {
    return buffer;
  }
  const orientation = meta.orientation && meta.orientation > 1 ? meta.orientation : jpegOrientationFromBytes(buffer);
  if (!orientation || orientation <= 1) return buffer;
  try {
    const upright = await sharp(buffer, { failOn: "none" }).rotate().png().toBuffer();
    return upright && upright.length > 32 ? upright : buffer;
  } catch {
    return buffer;
  }
}

module.exports = {
  jpegOrientationFromBytes,
  orientationFromExif,
  bakeExifOrientation,
};
