"""Build shared/fonts/ERAMv300-fit.ttf: vEDST's ERAMv300 fitted to whole pixels at each text size.

ERAMv300 (GPL-3.0, github.com/vFlightDataSystems/VATSIM_EDST_frontend) has no hinting, so at the
scope's 8-14 px its strokes fall between pixels: uneven weights, smeared bars. This moves each
glyph's edges so every stroke is a whole number of pixels and every advance is too, one cut per
size, and stores the cuts on the font's optical-size axis. Browsers set that axis to the CSS pixel
size themselves (font-optical-sizing: auto), so pages just name the family.

    pip install fonttools
    python tools/fonts/fit_eram_font.py          (from the repo root)
"""
import os
from fontTools.ttLib import TTFont, newTable
from fontTools.ttLib.tables._f_v_a_r import Axis
from fontTools.ttLib.tables._g_l_y_f import GlyphCoordinates
from fontTools.ttLib.tables.TupleVariation import TupleVariation

FONTS = os.path.join(os.path.dirname(__file__), '..', 'SwimServer', 'wwwroot', 'shared', 'fonts')
# CSS px: (advance, capital width, capital height, stroke), all in pixels
CUTS = {
    7: (5, 4, 5, 1), 8: (6, 5, 6, 1), 9: (6, 5, 7, 1), 10: (7, 6, 7, 1), 11: (8, 7, 8, 1),
    12: (8, 7, 9, 1), 13: (9, 8, 9, 1), 14: (10, 9, 10, 1), 15: (10, 9, 11, 1), 16: (11, 10, 11, 2),
    17: (12, 10, 12, 2), 18: (13, 11, 13, 2), 20: (14, 12, 14, 2), 24: (17, 15, 17, 2),
}
DEFAULT = 10
CAP_W, CAP_H, ADV, STROKE = 551, 605, 637, (70, 135)   # ERAMv300's own measures, font units
DIGIT_W = 441          # its digits are narrower; ours are drawn as wide as the letters, as on the real console
MIN_EDGE = 80                                          # shorter straight runs are corner steps


def rnd(v):
    return int(v + 0.5) if v >= 0 else -int(-v + 0.5)


def stems(pts, ends, axis):
    """Strokes along one axis as (low edge, high edge): straight parallel runs one stroke apart."""
    runs, start = [], 0
    for end in ends:
        ring = pts[start:end + 1]
        start = end + 1
        for i, p in enumerate(ring):
            q = ring[(i + 1) % len(ring)]
            if abs(p[axis] - q[axis]) <= 3 and abs(p[1 - axis] - q[1 - axis]) >= MIN_EDGE:
                a, b = sorted((p[1 - axis], q[1 - axis]))
                runs.append(((p[axis] + q[axis]) / 2, a, b))
    found = []
    for lo, a, b in sorted(runs):
        for hi, c, d in sorted(runs):
            if STROKE[0] <= hi - lo <= STROKE[1] and min(b, d) - max(a, c) > 20:
                if not found or lo >= found[-1][1] - 5:
                    found.append((lo, hi))
                break
    return found


def fit(values, strokes, lo_px, size_px, stroke_px):
    """Map one axis to pixels: outline ends and strokes on pixel edges, the rest in proportion."""
    lo, hi = min(values), max(values)
    if hi - lo < 1:
        return {v: float(lo_px) for v in values}
    scale = size_px / (hi - lo)
    knots = {lo: lo_px, hi: lo_px + size_px}
    for a, b in strokes:
        if a - lo <= 12:
            pa = lo_px
        elif hi - b <= 12:
            pa = lo_px + size_px - stroke_px
        else:
            pa = rnd(lo_px + ((a + b) / 2 - lo) * scale - stroke_px / 2)
        pa = max(lo_px, min(pa, lo_px + size_px - stroke_px))
        knots[a], knots[b] = pa, pa + stroke_px
    ks = sorted(knots)
    # A narrow cut can push strokes together; keep the order so no outline folds over.
    for i in range(1, len(ks)):
        knots[ks[i]] = max(knots[ks[i]], knots[ks[i - 1]])
    out = {}
    for v in values:
        for k0, k1 in zip(ks, ks[1:]):
            if k0 <= v <= k1:
                t = (v - k0) / (k1 - k0) if k1 > k0 else 0
                out[v] = knots[k0] + t * (knots[k1] - knots[k0])
                break
    return out


def cut(pts, ends, px, own_w=CAP_W):
    adv, cap_w, cap_h, st = CUTS[px]
    xs, ys = [p[0] for p in pts], [p[1] for p in pts]
    w = max(st, rnd((max(xs) - min(xs)) * cap_w / own_w))
    h = max(st, rnd((max(ys) - min(ys)) * cap_h / CAP_H))
    left = rnd((max(xs) + min(xs)) / 2 * adv / ADV - w / 2 + 0.01)
    base = rnd(min(ys) * cap_h / CAP_H)
    mx = fit(xs, stems(pts, ends, 0), left, w, st)
    my = fit(ys, stems(pts, ends, 1), base, h, st)
    unit = 1000 / px
    return [(rnd(mx[x] * unit), rnd(my[y] * unit)) for x, y in pts], rnd(adv * unit)


def main():
    font = TTFont(os.path.join(FONTS, 'ERAMv300.ttf'))
    glyf, hmtx = font['glyf'], font['hmtx']
    assert font['head'].unitsPerEm == 1000
    sizes = sorted(CUTS)
    lo, hi = sizes[0], sizes[-1]
    norm = lambda s: (s - DEFAULT) / (DEFAULT - lo if s < DEFAULT else hi - DEFAULT)
    raw = {}
    for name in font.getGlyphOrder():
        coords, ends, _ = glyf[name].getCoordinates(glyf)
        raw[name] = ([tuple(p) for p in coords], list(ends))
    cmap = font.getBestCmap()
    digits = {cmap[ord(c)] for c in '0123456789'}
    variations = {}
    for name, (pts, ends) in raw.items():
        g = glyf[name]
        if g.isComposite():
            raise SystemExit(f'{name}: composite glyphs are not handled')
        old_adv = hmtx[name][0]

        def full(px):
            if pts:
                p, a = cut(pts, ends, px, DIGIT_W if name in digits else CAP_W)
            else:
                p, a = [], rnd(CUTS[px][0] * 1000 / px)
            return p + [(0, 0), (a if old_adv else 0, 0), (0, 0), (0, 0)]
        base = full(DEFAULT)
        tuples = []
        for i, s in enumerate(sizes):
            if s == DEFAULT:
                continue
            before = 0 if s > DEFAULT and sizes[i - 1] == DEFAULT else norm(sizes[i - 1]) if i else -1
            after = norm(sizes[i + 1]) if i + 1 < len(sizes) else 1
            deltas = [(x - bx, y - by) for (x, y), (bx, by) in zip(full(s), base)]
            tuples.append(TupleVariation({'opsz': (before, norm(s), after)}, deltas))
        variations[name] = tuples
        if pts:
            g.coordinates = GlyphCoordinates(base[:-4])
            g.recalcBounds(glyf)
        hmtx[name] = (base[-3][0], g.xMin if pts else 0)

    names = font['name']
    for rec in list(names.names):
        if rec.nameID in (1, 3, 4, 6, 16):
            rec.string = rec.toUnicode().replace('ERAMv300', 'ERAMv300-fit').replace('ERAM v300', 'ERAMv300-fit')
    axis = Axis()
    axis.axisTag, axis.minValue, axis.defaultValue, axis.maxValue = 'opsz', lo, DEFAULT, hi
    axis.axisNameID = names.addMultilingualName({'en': 'Optical Size'}, ttFont=font)
    font['fvar'] = newTable('fvar')
    font['fvar'].axes, font['fvar'].instances = [axis], []
    font['gvar'] = newTable('gvar')
    font['gvar'].version, font['gvar'].reserved, font['gvar'].variations = 1, 0, variations
    font.save(os.path.join(FONTS, 'ERAMv300-fit.ttf'))
    print('glyphs', len(raw), 'cuts', sizes)


if __name__ == '__main__':
    main()
