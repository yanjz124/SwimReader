'use strict';
// A small GIF89a encoder for POET's File > Export Map as GIF (POET v2.2 User Guide pp 87, 157).
// One frame, no animation. Colors: the image's own when it has at most 256 of them (the map is
// flat fills and lines), otherwise a 6x7x6 color cube. Pure: no DOM, so it loads in node tests.
(function (root) {
    // Palette and per-pixel indexes for RGBA pixels.
    function quantize(rgba) {
        const n = rgba.length >> 2, idx = new Uint8Array(n), map = new Map(), pal = [];
        let exact = true;
        for (let i = 0; i < n; i++) {
            const k = (rgba[i * 4] << 16) | (rgba[i * 4 + 1] << 8) | rgba[i * 4 + 2];
            let v = map.get(k);
            if (v === undefined) {
                if (pal.length >= 256) { exact = false; break; }
                v = pal.length; map.set(k, v); pal.push(k);
            }
            idx[i] = v;
        }
        if (exact) return { pal, idx };
        const cube = [];
        for (let r = 0; r < 6; r++) for (let g = 0; g < 7; g++) for (let b = 0; b < 6; b++)
            cube.push((Math.round(r * 51) << 16) | (Math.round(g * 42.5) << 8) | Math.round(b * 51));
        for (let i = 0; i < n; i++) {
            const r = Math.round(rgba[i * 4] / 51), g = Math.round(rgba[i * 4 + 1] / 42.5), b = Math.round(rgba[i * 4 + 2] / 51);
            idx[i] = r * 42 + g * 6 + b;
        }
        return { pal: cube, idx };
    }

    // GIF LZW: variable code size starting at minCode+1 bits, clear when the table is full.
    function lzw(idx, minCode) {
        const out = [];
        let cur = 0, bits = 0;
        const clear = 1 << minCode, eoi = clear + 1;
        let size = minCode + 1, next = eoi + 1, dict = new Map();
        const emit = c => {
            cur |= c << bits; bits += size;
            while (bits >= 8) { out.push(cur & 255); cur >>>= 8; bits -= 8; }
        };
        emit(clear);
        let w = idx.length ? idx[0] : 0;
        for (let i = 1; i < idx.length; i++) {
            const k = idx[i], key = w * 4096 + k, hit = dict.get(key);
            if (hit !== undefined) { w = hit; continue; }
            emit(w);
            if (next < 4096) {
                dict.set(key, next++);
                if (next > (1 << size) && size < 12) size++;
            } else {
                emit(clear);
                dict = new Map(); size = minCode + 1; next = eoi + 1;
            }
            w = k;
        }
        if (idx.length) emit(w);
        emit(eoi);
        if (bits > 0) out.push(cur & 255);
        return out;
    }

    function encode(width, height, rgba) {
        const { pal, idx } = quantize(rgba);
        let depth = 1;
        while ((1 << depth) < pal.length) depth++;
        const minCode = Math.max(2, depth);
        const bytes = [];
        const str = s => { for (const ch of s) bytes.push(ch.charCodeAt(0)); };
        const u16 = v => bytes.push(v & 255, (v >> 8) & 255);
        str('GIF89a'); u16(width); u16(height);
        bytes.push(0x80 | ((depth - 1) << 4) | (depth - 1), 0, 0);
        for (let i = 0; i < (1 << depth); i++) { const c = pal[i] || 0; bytes.push((c >> 16) & 255, (c >> 8) & 255, c & 255); }
        bytes.push(0x2c); u16(0); u16(0); u16(width); u16(height); bytes.push(0);
        bytes.push(minCode);
        const data = lzw(idx, minCode);
        for (let i = 0; i < data.length; i += 255) {
            const n = Math.min(255, data.length - i);
            bytes.push(n);
            for (let j = 0; j < n; j++) bytes.push(data[i + j]);
        }
        bytes.push(0, 0x3b);
        return new Uint8Array(bytes);
    }

    // Decoder for the tests: palette indexes of the first frame.
    function decodeIndexes(buf) {
        let p = 6;
        const w = buf[p] | (buf[p + 1] << 8), h = buf[p + 2] | (buf[p + 3] << 8), f = buf[p + 4];
        p += 7;
        if (f & 0x80) p += 3 * (1 << ((f & 7) + 1));
        while (buf[p] !== 0x2c) p++;
        p += 10;
        const minCode = buf[p++];
        const data = [];
        for (let n = buf[p++]; n; n = buf[p++]) { for (let j = 0; j < n; j++) data.push(buf[p + j]); p += n; }
        const clear = 1 << minCode, eoi = clear + 1, out = [];
        let size = minCode + 1, table = [], prev = null, bit = 0;
        const reset = () => { table = []; for (let i = 0; i < clear; i++) table.push([i]); table.push(null, null); size = minCode + 1; prev = null; };
        reset();
        for (;;) {
            let c = 0;
            for (let i = 0; i < size; i++, bit++) c |= ((data[bit >> 3] >> (bit & 7)) & 1) << i;
            if (c === clear) { reset(); continue; }
            if (c === eoi || bit > data.length * 8) break;
            let e;
            if (c < table.length && table[c]) e = table[c];
            else e = prev.concat(prev[0]);
            out.push(...e);
            if (prev) { table.push(prev.concat(e[0])); if (table.length === (1 << size) && size < 12) size++; }
            prev = e;
        }
        return { w, h, idx: out };
    }

    root.PoetGif = { encode, quantize, decodeIndexes };
})(typeof window !== 'undefined' ? window : globalThis);
