#!/usr/bin/env python3
"""Generate GoTaxation Hub launcher, store, splash, and web icons.

Uses the approved 1024×1024 master (amber outline truck on deep navy) and
the outline-truck SVG for transparent Android adaptive foregrounds.

Requires Pillow:  python3 -m pip install Pillow
SVG raster uses the repo's sharp dependency (Node).
"""
from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent
REPO = ROOT.parent.parent
ANDROID_RES = ROOT.parent / "android" / "app" / "src" / "main" / "res"
IOS_APPICON = (
    REPO
    / "mobile-driverhub"
    / "ios"
    / "App"
    / "App"
    / "Assets.xcassets"
    / "AppIcon.appiconset"
    / "AppIcon-512@2x.png"
)
IOS_SPLASH_DIR = (
    REPO
    / "mobile-driverhub"
    / "ios"
    / "App"
    / "App"
    / "Assets.xcassets"
    / "Splash.imageset"
)
WEB_ICON = REPO / "public" / "icon-512.png"
MASTER = ROOT / "app-icon-1024.png"
TRUCK_SVG = ROOT / "src-login-truck.svg"

NAVY = (11, 31, 51, 255)
AMBER = (240, 162, 2, 255)
INK = (232, 238, 245, 255)
WHITE = (255, 255, 255, 255)

# Adaptive foreground: keep the mark inside the inner 66% safe zone.
FOREGROUND_MARK_RATIO = 0.50
SPLASH_MARK_RATIO = 0.28

LEGACY = {
    "mdpi": 48,
    "hdpi": 72,
    "xhdpi": 96,
    "xxhdpi": 144,
    "xxxhdpi": 192,
}
FOREGROUND = {
    "mdpi": 108,
    "hdpi": 162,
    "xhdpi": 216,
    "xxhdpi": 324,
    "xxxhdpi": 432,
}
ANDROID_SPLASH = {
    ANDROID_RES / "drawable" / "splash.png": (480, 320),
    ANDROID_RES / "drawable-land-mdpi" / "splash.png": (480, 320),
    ANDROID_RES / "drawable-land-hdpi" / "splash.png": (800, 480),
    ANDROID_RES / "drawable-land-xhdpi" / "splash.png": (1280, 720),
    ANDROID_RES / "drawable-land-xxhdpi" / "splash.png": (1600, 960),
    ANDROID_RES / "drawable-land-xxxhdpi" / "splash.png": (1920, 1280),
    ANDROID_RES / "drawable-port-mdpi" / "splash.png": (320, 480),
    ANDROID_RES / "drawable-port-hdpi" / "splash.png": (480, 800),
    ANDROID_RES / "drawable-port-xhdpi" / "splash.png": (720, 1280),
    ANDROID_RES / "drawable-port-xxhdpi" / "splash.png": (960, 1600),
    ANDROID_RES / "drawable-port-xxxhdpi" / "splash.png": (1280, 1920),
}


def load_master():
    img = Image.open(MASTER).convert("RGB")
    if img.size != (1024, 1024):
        raise SystemExit(f"master icon must be 1024×1024, got {img.size}")
    return img


def raster_truck_svg(size=1024):
    """Rasterise the outline truck SVG to a transparent amber PNG."""
    node = shutil.which("node")
    if not node:
        raise SystemExit("node is required to rasterise src-login-truck.svg")
    script = r"""
const fs = require("fs");
const sharp = require("sharp");
const src = process.argv[1];
const dest = process.argv[2];
const size = Number(process.argv[3]);
let svg = fs.readFileSync(src, "utf8").replace(/#f59e0b/ig, "#F0A202");
sharp(Buffer.from(svg), { density: 384 })
  .resize(size, size, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
  .png()
  .toFile(dest)
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
"""
    tmp = ROOT / ".truck-raster.png"
    subprocess.check_call(
        [node, "-e", script, str(TRUCK_SVG), str(tmp), str(size)],
        cwd=str(REPO),
    )
    img = Image.open(tmp).convert("RGBA")
    tmp.unlink(missing_ok=True)
    return img


def trim_alpha(img):
    bbox = img.getbbox()
    if not bbox:
        raise SystemExit("truck SVG raster is empty")
    return img.crop(bbox)


def paste_centered(canvas, mark, max_w, max_h):
    mw, mh = mark.size
    scale = min(max_w / mw, max_h / mh)
    new_size = (max(1, int(round(mw * scale))), max(1, int(round(mh * scale))))
    fitted = mark.resize(new_size, Image.Resampling.LANCZOS)
    x = (canvas.size[0] - fitted.size[0]) // 2
    y = (canvas.size[1] - fitted.size[1]) // 2
    canvas.alpha_composite(fitted, (x, y))
    return canvas


def resize_master(master, size):
    return master.resize((size, size), Image.Resampling.LANCZOS)


def round_clip(img):
    rgba = img.convert("RGBA")
    mask = Image.new("L", rgba.size, 0)
    ImageDraw.Draw(mask).ellipse((0, 0, rgba.size[0] - 1, rgba.size[1] - 1), fill=255)
    out = Image.new("RGBA", rgba.size, (0, 0, 0, 0))
    out.paste(rgba, mask=mask)
    return out


def compose_foreground(truck, size):
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    mark_box = int(round(size * FOREGROUND_MARK_RATIO))
    return paste_centered(canvas, truck, mark_box, mark_box)


def compose_splash(truck, width, height):
    canvas = Image.new("RGBA", (width, height), NAVY)
    mark_box = int(round(min(width, height) * SPLASH_MARK_RATIO))
    return paste_centered(canvas, truck, mark_box, mark_box).convert("RGB")


def font(size):
    for path in (
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/truetype/noto/NotoSansDisplay-Bold.ttf",
        "DejaVuSans-Bold.ttf",
    ):
        try:
            return ImageFont.truetype(path, size)
        except OSError:
            continue
    return ImageFont.load_default()


def feature_graphic(master):
    w, h = 1024, 500
    img = Image.new("RGBA", (w, h), NAVY)
    mark = master.resize((320, 320), Image.Resampling.LANCZOS).convert("RGBA")
    img.paste(mark, (64, 90))
    draw = ImageDraw.Draw(img)
    title = font(54)
    tag = font(22)
    draw.text((430, 140), "GOTAXATION", fill=WHITE, font=title)
    draw.text((430, 204), "HUB", fill=AMBER, font=title)
    draw.rounded_rectangle((430, 278, 430 + 72, 284), radius=3, fill=AMBER)
    draw.text((430, 310), "Tax records and diesel planning", fill=INK, font=tag)
    draw.text((430, 348), "for Australian truck drivers.", fill=(160, 176, 192, 255), font=tag)
    return img.convert("RGB")


def save_png(img, path, *, mode="rgba"):
    path.parent.mkdir(parents=True, exist_ok=True)
    if mode == "rgb":
        img.convert("RGB").save(path, "PNG")
    elif mode == "opaque-rgba":
        img.convert("RGB").convert("RGBA").save(path, "PNG")
    else:
        img.save(path, "PNG")


def main():
    master = load_master()
    truck = trim_alpha(raster_truck_svg(1024))

    # Keep the approved 1024 master bytes for App Store / iOS (no alpha).
    MASTER_BYTES = MASTER.read_bytes()
    (ROOT / "icon-appstore-1024.png").write_bytes(MASTER_BYTES)
    IOS_APPICON.parent.mkdir(parents=True, exist_ok=True)
    IOS_APPICON.write_bytes(MASTER_BYTES)

    play = resize_master(master, 512)
    save_png(play, ROOT / "icon-play-512.png", mode="opaque-rgba")
    save_png(play, WEB_ICON, mode="rgb")

    for density, size in LEGACY.items():
        folder = ANDROID_RES / f"mipmap-{density}"
        legacy = resize_master(master, size)
        save_png(legacy, folder / "ic_launcher.png", mode="rgb")
        save_png(round_clip(legacy), folder / "ic_launcher_round.png")

    for density, size in FOREGROUND.items():
        folder = ANDROID_RES / f"mipmap-{density}"
        save_png(compose_foreground(truck, size), folder / "ic_launcher_foreground.png")

    for path, size in ANDROID_SPLASH.items():
        save_png(compose_splash(truck, *size), path, mode="rgb")

    splash = compose_splash(truck, 2732, 2732)
    for name in (
        "splash-2732x2732.png",
        "splash-2732x2732-1.png",
        "splash-2732x2732-2.png",
    ):
        save_png(splash, IOS_SPLASH_DIR / name, mode="rgb")

    save_png(feature_graphic(master), ROOT / "feature-graphic-1024x500.png", mode="rgb")
    print("wrote GoTaxation Hub store, Android, iOS, splash, and web icons")


if __name__ == "__main__":
    main()
