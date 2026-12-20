// ─────────────────────────────────────────────────────────────────────────────
// ATCSCC advisories: GDP, ground stop, AFP, CTOP, reroute and other issued
// advisories, newest first, from /api/tfms/advisories.
//
// Text from the feed is placed with textContent only. Issued text is what the
// ATCSCC sent; composed text is built server-side from TFMS program parameters
// (TmiAdvisories.cs). A composed advisory that an issued one already covers is
// hidden unless "show composed copies" is ticked; when shown it folds under its
// issued twin.
// ─────────────────────────────────────────────────────────────────────────────
(function () {
    const $ = id => document.getElementById(id);
    const NAMES = { GDP: 'GROUND DELAY PROGRAM', GS: 'GROUND STOP', AFP: 'AIRSPACE FLOW PROGRAM',
                    CTOP: 'CTOP', REROUTE: 'REROUTE', GENERAL: 'ADVISORY' };
    const params = new URLSearchParams(location.search);
    $('apt').value = (params.get('apt') || '').toUpperCase();
    if (params.get('program')) $('program').value = params.get('program').toUpperCase();
    if (params.get('hours')) $('hours').value = params.get('hours');
    $('all').checked = params.get('all') === 'true';

    let seen = null, timer = null;

    function el(tag, cls, text) {
        const e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text != null) e.textContent = text;
        return e;
    }
    const zulu = t => t ? new Date(t).toISOString().slice(5, 16).replace('T', ' ').replace('-', '/') + 'Z' : '';
    function ago(t) {
        const m = Math.round((Date.now() - new Date(t).getTime()) / 60000);
        return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : Math.floor(m / 60) + ' h ' + (m % 60) + ' min ago';
    }

    function saveUrl() {
        const p = new URLSearchParams();
        if ($('apt').value.trim()) p.set('apt', $('apt').value.trim().toUpperCase());
        if ($('program').value) p.set('program', $('program').value);
        if ($('hours').value !== '24') p.set('hours', $('hours').value);
        if ($('all').checked) p.set('all', 'true');
        const q = p.toString();
        history.replaceState(null, '', location.pathname + (q ? '?' + q : ''));
    }

    function card(a, composedTwins) {
        const box = el('div', 'adv');
        box.id = 'a-' + btoa(unescape(encodeURIComponent(a.key))).replace(/[^A-Za-z0-9]/g, '');
        const h = el('div', 'adv-h');
        h.appendChild(el('span', 'prog', (NAMES[a.program] || a.program) + (a.element && a.program !== 'GENERAL' ? ' ' + a.element : '')));
        h.appendChild(el('span', 'tag ' + (a.asIssued ? 'issued' : 'composed'), a.asIssued ? 'AS ISSUED' : 'COMPOSED'));
        if (a.action === 'CANCEL' || a.status === 'PURGED') h.appendChild(el('span', 'tag cnx', a.status === 'PURGED' ? 'PURGED' : 'CANCELLED'));
        else if (a.status === 'PROPOSED') h.appendChild(el('span', 'tag prop', 'PROPOSED'));
        if (a.action && !['ADVISORY', 'CANCEL', 'GENERAL', 'ROUTE'].includes(a.action)) h.appendChild(el('span', 'tag', a.action));
        if (a.number != null) h.appendChild(el('span', null, 'ADVZY ' + String(a.number).padStart(3, '0')));
        const when = el('span', 'when', zulu(a.issued) + ' (' + ago(a.issued) + ')');
        if (a.seen > 1) when.title = 'Re-sent by TFMS ' + a.seen + ' times';
        h.appendChild(when);
        box.appendChild(h);
        box.appendChild(el('pre', null, a.text));
        for (const c of composedTwins || []) {
            const d = el('details', 'sub');
            d.appendChild(el('summary', null, 'COMPOSED FROM TFMS PROGRAM DATA'));
            d.appendChild(el('pre', null, c.text));
            box.appendChild(d);
        }
        if (seen && !seen.has(a.key)) box.classList.add('flash');
        return box;
    }

    function render(d) {
        // Programs in force.
        const strip = $('active');
        strip.replaceChildren(el('span', 'k', 'Programs in effect:'));
        if (!d.active.length) strip.appendChild(el('span', null, 'no GDP, ground stop, AFP or CTOP known to be in force'));
        for (const a of d.active) {
            const b = el('button', a.status === 'PROPOSED' ? 'prop' : null);
            b.type = 'button';
            b.appendChild(el('span', 'p', a.program));
            b.appendChild(document.createTextNode((a.element || '') + (a.status === 'PROPOSED' ? ' (proposed)' : '')
                + (a.programEnd || a.validEnd ? ' until ' + zulu(a.programEnd || a.validEnd).slice(6) : '')));
            b.addEventListener('click', () => {
                $('apt').value = a.element || ''; $('program').value = a.program; load(true);
            });
            strip.appendChild(b);
        }

        const list = $('list');
        list.replaceChildren();
        const twins = new Map();
        const top = [];
        for (const a of d.advisories) {
            if (!a.asIssued && a.issuedKey && d.advisories.some(x => x.key === a.issuedKey)) {
                if (!twins.has(a.issuedKey)) twins.set(a.issuedKey, []);
                twins.get(a.issuedKey).push(a);
            } else top.push(a);
        }
        if (!top.length) {
            const msg = d.total === 0
                ? 'No traffic management program messages have arrived since the server started. '
                  + 'TFMS publishes them only when a program is issued, changed or cancelled, so this is '
                  + 'normal on a quiet day. /api/tfms/fi-inventory lists every message kind this feed has delivered.'
                : 'Nothing matches these filters in the selected window.';
            list.appendChild(el('div', 'av-empty', msg));
        }
        for (const a of top) list.appendChild(card(a, twins.get(a.key)));
        seen = new Set(d.advisories.map(a => a.key));
        $('status').textContent = top.length + ' shown · updated ' + new Date().toISOString().slice(11, 16) + 'Z';
    }

    async function load(push) {
        if (push) { saveUrl(); seen = null; }
        const apt = $('apt').value.trim().toUpperCase();
        $('title').textContent = apt ? apt + ' Advisories' : 'ATCSCC Advisories';
        document.title = $('title').textContent;
        $('aptname').textContent = '';
        if (apt && window.AirportNames) AirportNames.lookup([apt]).then(() => {
            $('aptname').textContent = AirportNames.get(apt, null) || '';
        }).catch(() => {});
        const q = new URLSearchParams({ hours: $('hours').value });
        if (apt) q.set('apt', apt);
        if ($('program').value) q.set('program', $('program').value);
        if ($('all').checked) q.set('all', 'true');
        try {
            const r = await fetch('/api/tfms/advisories?' + q);
            if (!r.ok) throw new Error('HTTP ' + r.status);
            render(await r.json());
        } catch (e) {
            $('status').textContent = 'load failed: ' + e.message;
        }
        clearTimeout(timer);
        timer = setTimeout(() => load(false), 30000);
    }

    $('form').addEventListener('submit', ev => { ev.preventDefault(); load(true); });
    for (const id of ['program', 'hours', 'all']) $(id).addEventListener('change', () => load(true));
    $('helpLink').addEventListener('click', ev => { ev.preventDefault(); $('help').hidden = !$('help').hidden; });
    load(false);
})();
