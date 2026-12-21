/*
 * Message Composition Area (MCA) model shared by the ERAM scope (R-position) and EDST
 * (D-position). Each position has its own MCA (TI 6110.101 1.2.6.2: the RA-Position MCA View has
 * the same Preview and Feedback Areas as the R-Position's, TI 6110.100 6.1), so each page makes
 * its own with EramMca.create(); only the behavior is shared.
 *
 *   Preview Area: typed text, READY cursor (underscore, overstrike) or insert bar, BUSY cursor
 *     (hourglass) while a command runs, which locks the area until it answers or CLEAR is
 *     pressed (TI 6110.100 6.1.1).
 *   Feedback Area: accept with a green check, reject and error with a red X; a reject ends with
 *     the command that was entered (Figs 6-3, 6-4).
 *   RECALL puts the last command back in the Preview Area.
 *
 * opts.process(cmd) returns { feedback: [{ type: 'ok'|'err'|'info', text }] } or a Promise of it.
 * opts.render() redraws the page's MCA; previewHtml() and feedbackHtml() give the markup.
 */
// Classic script, no dependencies; also loads in node (globalThis.EramMca) for tests.
var EramMca = (function () {
    'use strict';
    const TGT = '\u25bd';   // a picked target or location, resolved to its FLID on Enter

    function create(opts) {
        opts = opts || {};
        const m = {
            text: '',
            cursor: 0,
            overstrike: true,   // true = overstrike (_), false = insert (|)
            feedback: [],
            lastCommand: '',
            maxChars: opts.maxChars || 120,
            targetFlids: [],    // FLIDs or locations for the ▽ marks, in insertion order
            busy: false,
        };
        const render = () => { if (opts.render) opts.render(m); };
        const tooLong = () => { m.feedback = [{ type: 'err', text: 'MESSAGE TOO LONG' }]; render(); };
        // Index into targetFlids of the ▽ at position pos.
        const tgtIndex = (pos) => { let n = 0; for (let i = 0; i < pos; i++) if (m.text[i] === TGT) n++; return n; };

        m.insertChar = (ch) => {
            if (m.busy) return;
            if (m.overstrike && m.cursor < m.text.length) {
                m.text = m.text.substring(0, m.cursor) + ch + m.text.substring(m.cursor + 1);
            } else {
                if (m.text.length >= m.maxChars) return tooLong();
                m.text = m.text.substring(0, m.cursor) + ch + m.text.substring(m.cursor);
            }
            m.cursor++;
            render();
        };
        m.insertText = (s) => { for (const ch of String(s)) m.insertChar(ch); };
        m.insertTarget = (flid) => {
            if (m.busy) return;
            if (m.text.length > 0 && m.cursor > 0 && m.text[m.cursor - 1] !== ' ') {
                m.text = m.text.substring(0, m.cursor) + ' ' + m.text.substring(m.cursor);
                m.cursor++;
            }
            m.targetFlids.splice(tgtIndex(m.cursor), 0, flid);
            m.text = m.text.substring(0, m.cursor) + TGT + m.text.substring(m.cursor);
            m.cursor++;
            render();
        };
        // Append a word at the end (a FLID picked from a list or data block).
        m.appendWord = (w) => {
            if (m.busy) return;
            if (m.text.length && m.text[m.text.length - 1] !== ' ') m.text += ' ';
            m.text += w;
            m.cursor = m.text.length;
            render();
        };
        m.backspace = () => {
            if (m.busy || m.cursor <= 0) return;
            const ch = m.text[m.cursor - 1];
            if (ch === TGT) m.targetFlids.splice(tgtIndex(m.cursor - 1), 1);
            m.text = m.text.substring(0, m.cursor - 1) + m.text.substring(m.cursor);
            m.cursor--;
            render();
        };
        m.del = () => {
            if (m.busy || m.cursor >= m.text.length) return;
            if (m.text[m.cursor] === TGT) m.targetFlids.splice(tgtIndex(m.cursor), 1);
            m.text = m.text.substring(0, m.cursor) + m.text.substring(m.cursor + 1);
            render();
        };
        m.move = (to) => { m.cursor = Math.max(0, Math.min(m.text.length, to)); render(); };
        m.toggleMode = () => { m.overstrike = !m.overstrike; render(); };
        m.clear = () => {
            m.busy = false;   // CLEAR unlocks the Preview Area (TI 6110.100 6.1.1)
            m.text = ''; m.cursor = 0; m.feedback = []; m.targetFlids = [];
            render();
        };
        m.recall = () => { if (m.busy) return; m.text = m.lastCommand; m.cursor = m.text.length; render(); };
        // Start a command fresh (a function key): clears, then types the prefix.
        m.start = (prefix) => { m.clear(); m.insertText(prefix); };
        m.execute = () => {
            if (m.busy) return;
            const flids = [...m.targetFlids];
            let k = 0;
            const cmd = m.text.replace(new RegExp(TGT, 'g'), () => flids[k++] || '').trim();
            m.lastCommand = m.text;
            m.text = ''; m.cursor = 0; m.targetFlids = [];
            if (!cmd) { render(); return; }
            let result;
            try { result = opts.process(cmd); } catch (e) { result = { feedback: [{ type: 'err', text: 'INVALID ENTRY' }] }; }
            if (result && typeof result.then === 'function') {
                m.busy = true; m.feedback = []; render();
                result.then((r) => { m.busy = false; m.feedback = withEcho((r || {}).feedback, cmd); render(); },
                            () => { m.busy = false; render(); });
            } else {
                m.feedback = withEcho((result || {}).feedback, cmd);
                render();
            }
        };
        // The editing keys both positions share. Returns true when the key was used.
        m.key = (e) => {
            if (e.key === 'Enter' && !e.ctrlKey) { m.execute(); return true; }
            if (e.key === 'Enter' && e.ctrlKey) { m.insertChar('\n'); return true; }
            if (e.key === 'Escape') { m.clear(); return true; }
            if (e.ctrlKey && (e.key === 'r' || e.key === 'R')) { m.recall(); return true; }
            if (e.key === 'ArrowLeft') { m.move(m.cursor - 1); return true; }
            if (e.key === 'ArrowRight') { m.move(m.cursor + 1); return true; }
            if (e.key === 'Home') { m.move(0); return true; }
            if (e.key === 'End') { m.move(m.text.length); return true; }
            if (e.key === 'Backspace') { m.backspace(); return true; }
            if (e.key === 'Delete') { m.del(); return true; }
            if (e.key === 'Insert') { m.toggleMode(); return true; }
            if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) { m.insertChar(e.key.toUpperCase()); return true; }
            return false;
        };
        return m;
    }

    // A reject or error ends with the command that was entered (TI 6110.100 Fig 6-4).
    function withEcho(fb, cmd) {
        fb = fb || [];
        if (fb[0] && fb[0].type === 'err' && (fb[fb.length - 1] || {}).text !== cmd) fb = [...fb, { type: 'info', text: cmd }];
        return fb;
    }

    // Feedback Area layout (TI 6110.100 6.1.2, Figs 6-3 and 6-4): a green check or red X, then
    // the message; an accept puts what was done on the same line ("ACCEPT LF POT AAL236/DAL447"),
    // and every following line is indented under the text after the mark. The manual's reject
    // examples carry no "REJECT" word, so a "REJECT -" prefix is dropped.
    function feedbackLines(fb) {
        const out = [];
        fb = fb || [];
        for (let i = 0; i < fb.length; i++) {
            const f = fb[i];
            let text = String(f.text == null ? '' : f.text);
            if (f.type === 'err') text = text.replace(/^REJECT\s*[-\u2014]\s*(?=\S)/, '');
            if (f.type === 'ok' && text === 'ACCEPT' && fb[i + 1] && fb[i + 1].type === 'info' && fb[i + 1].text) {
                text += ' ' + fb[i + 1].text;
                i++;
            }
            const mark = f.type === 'ok' ? 'ok' : f.type === 'err' ? 'err' : null;
            text.split('\n').forEach((t, k) => out.push({ mark: k === 0 ? mark : null, text: t }));
        }
        return out;
    }
    const escHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    function feedbackHtml(fb) {
        if (!fb || !fb.length) return '';
        const lines = feedbackLines(fb);
        const marked = lines.some((l) => l.mark);
        return lines.map((l) => {
            if (l.mark === 'ok') return '<span style="color:#44cc44;">\u2713</span> ' + escHtml(l.text);
            if (l.mark === 'err') return '<span style="color:#cc4444;">\u2717</span> ' + escHtml(l.text);
            return (marked ? '  ' : '') + escHtml(l.text);
        }).join('\n');
    }
    // Preview text with the READY/insert cursor, or the BUSY cursor alone. A backtick shows as
    // the ERAM location sign.
    function previewHtml(m) {
        const disp = (t) => escHtml(t).replace(/`/g, '\u2D54\uFE0E');
        if (m.busy) return '<span class="mca-busy">\u231B\uFE0E</span>';
        const before = disp(m.text.substring(0, m.cursor));
        if (m.overstrike) {
            const after = m.cursor < m.text.length ? disp(m.text.substring(m.cursor + 1)) : '';
            return before + '<span class="mca-cursor">_</span>' + after;
        }
        return before + '<span class="mca-cursor">|</span>' + disp(m.text.substring(m.cursor));
    }

    // MCA and RA view settings (TI 6110.100 6.1.1, 6.2; TI 6110.101 Figs 1-16, 1-18): WIDTH in
    // characters (MCA 30 or 50, RA 25 or 50), FONT 1-3, BRIGHT 0-100 in steps of 2, PA LINES (MCA).
    // The defaults are the manuals' menu figures (BRIGHT 80 MCA, 76 RA; FONT 2) except WIDTH,
    // where 50 is ours. The pixel sizes and the brightness curve are not published: FONT 1-3 is
    // 12/14/17 px and BRIGHT maps linearly from 20% at 0 to 100% at 100.
    const FONT_PX = [0, 12, 14, 17];
    const VIEW_DEFAULTS = {
        mca: { paLines: 2, width: 50, font: 2, bright: 80 },
        ra: { width: 50, font: 2, bright: 76 },
    };
    function viewStyle(cfg) {
        const px = FONT_PX[cfg.font] || 14;
        return {
            fontSize: px + 'px',
            width: `calc(${cfg.width}ch + 14px)`,
            filter: `brightness(${(0.2 + (cfg.bright || 0) / 125).toFixed(3)})`,
            paMinHeight: cfg.paLines ? `calc(${(cfg.paLines * 1.3).toFixed(2)}em + 8px)` : '',
        };
    }

    return { create, feedbackLines, feedbackHtml, previewHtml, withEcho, TGT, FONT_PX, VIEW_DEFAULTS, viewStyle };
})();
globalThis.EramMca = EramMca;
