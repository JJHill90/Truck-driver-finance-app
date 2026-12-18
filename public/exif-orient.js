/**
 * Decide whether a browser upload still needs a manual EXIF turn.
 *
 * Chrome, Safari and Android WebView already apply the EXIF orientation tag
 * when they decode a JPEG (createImageBitmap and <img>, including when
 * imageOrientation "none" is ignored). A second canvas rotation turns an
 * EXIF-6 photo upside down. Browsers that leave the stored pixels untouched
 * still need exactly one manual turn.
 *
 * Loaded before enhancements.js. Attaches window.HaulageExif.
 */
(function (root) {
  // 8×4 JPEG with EXIF orientation 6. A decoder that already applied the tag
  // returns 4×8. A decoder that honoured imageOrientation "none" returns 8×4.
  var PROBE_JPEG_BASE64 =
    "/9j/4QC8RXhpZgAASUkqAAgAAAAGABIBAwABAAAABgAAABoBBQABAAAAVgAAABsBBQABAAAAXgAAACgBAwABAAAAAgAAABMCAwABAAAAAQAAAGmHBAABAAAAZgAAAAAAAAA4YwAA6AMAADhjAADoAwAABgAAkAcABAAAADAyMTABkQcABAAAAAECAwAAoAcABAAAADAxMDABoAMAAQAAAP//AAACoAQAAQAAAAgAAAADoAQAAQAAAAQAAAAAAAAA/+IB8ElDQ19QUk9GSUxFAAEBAAAB4GxjbXMEIAAAbW50clJHQiBYWVogB+IAAwAUAAkADgAdYWNzcE1TRlQAAAAAc2F3c2N0cmwAAAAAAAAAAAAAAAAAAPbWAAEAAAAA0y1oYW5keem/Vlo+AbaDI4VVRvdPqgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAKZGVzYwAAAPwAAAAkY3BydAAAASAAAAAid3RwdAAAAUQAAAAUY2hhZAAAAVgAAAAsclhZWgAAAYQAAAAUZ1hZWgAAAZgAAAAUYlhZWgAAAawAAAAUclRSQwAAAcAAAAAgZ1RSQwAAAcAAAAAgYlRSQwAAAcAAAAAgbWx1YwAAAAAAAAABAAAADGVuVVMAAAAIAAAAHABzAFIARwBCbWx1YwAAAAAAAAABAAAADGVuVVMAAAAGAAAAHABDAEMAMAAAWFlaIAAAAAAAAPbWAAEAAAAA0y1zZjMyAAAAAAABDD8AAAXd///zJgAAB5AAAP2S///7of///aIAAAPcAADAcVhZWiAAAAAAAABvoAAAOPIAAAOPWFlaIAAAAAAAAGKWAAC3iQAAGNpYWVogAAAAAAAAJKAAAA+FAAC2xHBhcmEAAAAAAAMAAAACZmkAAPKnAAANWQAAE9AAAApb/9sAQwAQCwwODAoQDg0OEhEQExgoGhgWFhgxIyUdKDozPTw5Mzg3QEhcTkBEV0U3OFBtUVdfYmdoZz5NcXlwZHhcZWdj/9sAQwEREhIYFRgvGhovY0I4QmNjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2Nj/8AAEQgABAAIAwEiAAIRAQMRAf/EABUAAQEAAAAAAAAAAAAAAAAAAAAG/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/EABQBAQAAAAAAAAAAAAAAAAAAAAL/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCIAMH/2Q==";

  function asBytes(buffer) {
    if (buffer instanceof Uint8Array) return buffer;
    return new Uint8Array(buffer);
  }

  function dataView(bytes) {
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  function jpegOrientation(buffer) {
    var bytes = asBytes(buffer);
    if (bytes.length < 16 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return 1;
    var view = dataView(bytes);
    var offset = 2;
    while (offset + 4 < bytes.length) {
      if (bytes[offset] !== 0xff) break;
      var marker = bytes[offset + 1];
      if (marker === 0xd8 || marker === 0x01) {
        offset += 2;
        continue;
      }
      if (marker === 0xd9 || marker === 0xda) break;
      var size = view.getUint16(offset + 2, false);
      if (size < 2 || offset + 2 + size > bytes.length) break;
      if (marker === 0xe1 && offset + 10 <= bytes.length) {
        var label = String.fromCharCode(
          bytes[offset + 4],
          bytes[offset + 5],
          bytes[offset + 6],
          bytes[offset + 7],
          bytes[offset + 8],
          bytes[offset + 9]
        );
        if (label === "Exif\0\0") {
          return orientationFromExif(bytes, offset + 10, size - 8);
        }
      }
      offset += 2 + size;
    }
    return 1;
  }

  function orientationFromExif(bytes, start, length) {
    if (length < 14 || start + length > bytes.length) return 1;
    var exif = new DataView(bytes.buffer, bytes.byteOffset + start, length);
    var little = exif.getUint16(0, false) === 0x4949;
    var read16 = function (at) {
      return exif.getUint16(at, little);
    };
    var read32 = function (at) {
      return exif.getUint32(at, little);
    };
    if (read16(2) !== 0x002a) return 1;
    var ifd = read32(4);
    if (ifd + 2 > exif.byteLength) return 1;
    var count = read16(ifd);
    var i;
    for (i = 0; i < count; i += 1) {
      var entry = ifd + 2 + i * 12;
      if (entry + 12 > exif.byteLength) break;
      if (read16(entry) !== 0x0112) continue;
      var value = read16(entry + 8);
      return value >= 1 && value <= 8 ? value : 1;
    }
    return 1;
  }

  /** Stored JPEG frame size, before EXIF orientation is applied. */
  function jpegFrameSize(buffer) {
    var bytes = asBytes(buffer);
    if (bytes.length < 10 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
    var view = dataView(bytes);
    var offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      var marker = bytes[offset + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2;
        continue;
      }
      if (marker === 0xd9 || marker === 0xda) break;
      var size = view.getUint16(offset + 2, false);
      var isSof =
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc;
      if (isSof && size >= 7 && offset + 9 < bytes.length) {
        return {
          height: view.getUint16(offset + 5, false),
          width: view.getUint16(offset + 7, false),
        };
      }
      if (size < 2) break;
      offset += 2 + size;
    }
    return null;
  }

  function probeJpegBytes() {
    var binary = atob(PROBE_JPEG_BASE64);
    var bytes = new Uint8Array(binary.length);
    var i;
    for (i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  /**
   * True when a decode of the 8×4 orientation-6 probe came back swapped,
   * which means the browser applied EXIF even if "none" was requested.
   */
  function browserAppliedProbe(decodedWidth, decodedHeight) {
    return decodedWidth === 4 && decodedHeight === 8;
  }

  /**
   * @returns {{ rotate: boolean, reason: string }}
   * rotate true → pixels are still the stored JPEG frame; turn them once.
   * rotate false → the decoder already turned them; do not turn again.
   */
  function rotationPlan(input) {
    var src = input || {};
    var orientation = Number(src.orientation) || 1;
    var sofW = Number(src.sofWidth) || 0;
    var sofH = Number(src.sofHeight) || 0;
    var bmpW = Number(src.bitmapWidth) || 0;
    var bmpH = Number(src.bitmapHeight) || 0;
    var browserApplies = src.browserAppliesDespiteNone;
    if (orientation <= 1) return { rotate: false, reason: "none" };
    if (orientation >= 5 && sofW > 0 && sofH > 0 && bmpW > 0 && bmpH > 0 && sofW !== sofH) {
      var raw = bmpW === sofW && bmpH === sofH;
      var swapped = bmpW === sofH && bmpH === sofW;
      if (swapped && !raw) return { rotate: false, reason: "decoder-applied" };
      if (raw && !swapped) return { rotate: true, reason: "raw-pixels" };
    }
    if (browserApplies === true) return { rotate: false, reason: "decoder-applied" };
    if (browserApplies === false) return { rotate: true, reason: "raw-pixels" };
    return { rotate: false, reason: "decoder-applied" };
  }

  function orientedCanvasSize(orientation, srcWidth, srcHeight) {
    var width = Math.max(1, Number(srcWidth) || 1);
    var height = Math.max(1, Number(srcHeight) || 1);
    if (Number(orientation) >= 5) return { width: height, height: width };
    return { width: width, height: height };
  }

  /**
   * Manual EXIF turn. width and height are the decoded bitmap's size
   * (the stored frame when the decoder did not apply orientation).
   */
  function applyOrientationTransform(ctx, orientation, srcWidth, srcHeight) {
    var width = srcWidth;
    var height = srcHeight;
    switch (Number(orientation)) {
      case 2:
        ctx.translate(width, 0);
        ctx.scale(-1, 1);
        break;
      case 3:
        ctx.translate(width, height);
        ctx.rotate(Math.PI);
        break;
      case 4:
        ctx.translate(0, height);
        ctx.scale(1, -1);
        break;
      case 5:
        ctx.rotate(0.5 * Math.PI);
        ctx.scale(1, -1);
        break;
      case 6:
        ctx.rotate(0.5 * Math.PI);
        ctx.translate(0, -height);
        break;
      case 7:
        ctx.rotate(0.5 * Math.PI);
        ctx.translate(width, -height);
        ctx.scale(-1, 1);
        break;
      case 8:
        ctx.rotate(-0.5 * Math.PI);
        ctx.translate(-width, 0);
        break;
      default:
        break;
    }
  }

  /**
   * Same mapping as applyOrientationTransform, on a row-major sample grid.
   * Used to prove a raw EXIF-6 frame is turned once and an already-upright
   * grid is left alone by rotationPlan.
   */
  function orientSamples(cells, width, height, orientation) {
    var w = width;
    var h = height;
    var size = orientedCanvasSize(orientation, w, h);
    var dest = new Array(size.width * size.height);
    var y;
    var x;
    for (y = 0; y < h; y += 1) {
      for (x = 0; x < w; x += 1) {
        var dx = x;
        var dy = y;
        switch (Number(orientation)) {
          case 2:
            dx = w - 1 - x;
            dy = y;
            break;
          case 3:
            dx = w - 1 - x;
            dy = h - 1 - y;
            break;
          case 4:
            dx = x;
            dy = h - 1 - y;
            break;
          case 6:
            dx = h - 1 - y;
            dy = x;
            break;
          case 8:
            dx = y;
            dy = w - 1 - x;
            break;
          default:
            break;
        }
        dest[dy * size.width + dx] = cells[y * w + x];
      }
    }
    return { cells: dest, width: size.width, height: size.height };
  }

  root.HaulageExif = {
    jpegOrientation: jpegOrientation,
    jpegFrameSize: jpegFrameSize,
    probeJpegBytes: probeJpegBytes,
    browserAppliedProbe: browserAppliedProbe,
    rotationPlan: rotationPlan,
    orientedCanvasSize: orientedCanvasSize,
    applyOrientationTransform: applyOrientationTransform,
    orientSamples: orientSamples,
  };
})(typeof window !== "undefined" ? window : globalThis);
