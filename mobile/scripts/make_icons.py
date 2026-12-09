"""Draw the SwimReader radar icon and write every size the web app and the Android
shell need. Re-run after changing the design:  python3 mobile/scripts/make_icons.py
(from the repository root; needs Pillow)."""
import os, re
from PIL import Image, ImageDraw

BG = (11, 13, 16); Y = (204, 204, 68); DIM = (110, 110, 40)
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
WEB = os.path.join(ROOT, 'tools', 'SwimServer', 'wwwroot', 'icons')
RES = os.path.join(ROOT, 'mobile', 'android', 'app', 'src', 'main', 'res')


def scope(size, pad, bg=BG):
    """The scope mark: three range rings, a sweep and three targets. pad is the
    fraction of the canvas left empty around the outer ring."""
    S = size * 4
    im = Image.new('RGBA', (S, S), bg)
    d = ImageDraw.Draw(im)
    c = S / 2; r = S / 2 * (1 - pad); w = max(4, int(S * 0.018))
    for f, col in ((1.0, Y), (0.66, DIM), (0.33, DIM)):
        d.ellipse([c - r * f, c - r * f, c + r * f, c + r * f], outline=col, width=w)
    d.line([c, c, c + r * 0.72, c - r * 0.72], fill=Y, width=w)
    for dx, dy, s in ((-0.38, -0.22, 0.09), (0.30, 0.40, 0.07), (0.45, -0.05, 0.06)):
        x, y, h = c + r * dx, c + r * dy, r * s
        d.polygon([(x, y - h), (x + h, y), (x, y + h), (x - h, y)], outline=Y, width=w)
    return im.resize((size, size), Image.LANCZOS)


def circle(im):
    m = Image.new('L', im.size, 0)
    ImageDraw.Draw(m).ellipse([0, 0, im.size[0] - 1, im.size[1] - 1], fill=255)
    out = Image.new('RGBA', im.size, (0, 0, 0, 0)); out.paste(im, mask=m); return out


def web():
    os.makedirs(WEB, exist_ok=True)
    scope(192, 0.08).convert('RGB').save(os.path.join(WEB, 'icon-192.png'))
    scope(512, 0.08).convert('RGB').save(os.path.join(WEB, 'icon-512.png'))
    scope(512, 0.24).convert('RGB').save(os.path.join(WEB, 'maskable-512.png'))
    scope(180, 0.10).convert('RGB').save(os.path.join(WEB, 'apple-touch-icon.png'))
    scope(48, 0.04).convert('RGB').save(os.path.join(WEB, 'favicon-48.png'))


def android():
    if not os.path.isdir(RES):
        return
    for d in os.listdir(RES):
        p = os.path.join(RES, d)
        for f in os.listdir(p):
            fp = os.path.join(p, f)
            if not f.endswith('.png'):
                continue
            w, h = Image.open(fp).size
            if f == 'ic_launcher.png':
                scope(w, 0.06).convert('RGB').save(fp)
            elif f == 'ic_launcher_round.png':
                circle(scope(w, 0.06)).save(fp)
            elif f == 'ic_launcher_foreground.png':
                # Adaptive icons crop to the inner 66%; keep the mark inside it.
                scope(w, 0.30, bg=(0, 0, 0, 0)).save(fp)
            elif f == 'splash.png':
                im = Image.new('RGB', (w, h), BG)
                m = scope(int(min(w, h) * 0.4), 0.02)
                im.paste(m, ((w - m.size[0]) // 2, (h - m.size[1]) // 2), m)
                im.save(fp)
    bg = os.path.join(RES, 'values', 'ic_launcher_background.xml')
    if os.path.exists(bg):
        s = open(bg).read()
        s = re.sub(r'#[0-9A-Fa-f]{6}', '#0B0D10', s)
        open(bg, 'w').write(s)


if __name__ == '__main__':
    web(); android()
