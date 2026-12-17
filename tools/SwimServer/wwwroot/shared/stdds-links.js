// The FAA's own link status for STDDS sites (ISMC), for the TAIS / ASDE-X / TDLS directories.
//
// Two jobs: badge a card whose site the FAA reports as not Normal/Online, and list the sites
// that are down. The list matters more than the badge, because a site the FAA has stopped
// publishing usually has no tracks and so no card at all -- it would simply be missing from
// the grid, which reads exactly like a quiet facility.
//
// Usage, after each grid render:  StddsLinks.apply('TAIS', grid, card => card.dataset.site)
window.StddsLinks = (function () {
    let cache = null, cacheAt = 0, inflight = null;

    // Styles live here, not in a stylesheet, so the pages need only this one script tag.
    const css = document.createElement('style');
    css.textContent = '.link-badge{margin-top:6px;font-size:10px;letter-spacing:1px;color:#ff6b6b}'
        + '.link-note{margin:8px 20px 0;padding:6px 10px;border:1px solid #a35a00;color:#ffa23e;font-size:12px}'
        + '.link-note b{color:#ff6b6b;font-weight:normal}';
    document.head.appendChild(css);

    async function load() {
        if (cache && Date.now() - cacheAt < 30000) return cache;
        if (!inflight) {
            inflight = fetch('/api/stdds/status').then(r => r.ok ? r.json() : null)
                .catch(() => null)
                .then(d => { inflight = null; if (d) { cache = d; cacheAt = Date.now(); } return cache; });
        }
        return inflight;
    }

    function esc(s) { return String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

    async function apply(service, grid, siteOf) {
        const d = await load();
        if (!d || !grid) return;
        const sites = (d.sites && d.sites[service]) || {};
        for (const card of grid.querySelectorAll('.card')) {
            const site = (siteOf(card) || '').toUpperCase();
            const st = sites[site] || (site.length === 3 ? sites['K' + site] : null);
            card.querySelector('.link-badge')?.remove();
            if (st === 'down') {
                const b = document.createElement('div');
                b.className = 'link-badge';
                b.textContent = 'FAA LINK DOWN';
                b.title = 'The FAA reports this site\'s STDDS link as not Normal/Online (ISMC).';
                card.appendChild(b);
            }
        }

        let note = document.getElementById('stddsLinkNote');
        const down = (d.problems || []).filter(p => p.service === service);
        if (!down.length) { note?.remove(); return; }
        if (!note) {
            note = document.createElement('div');
            note.id = 'stddsLinkNote';
            note.className = 'link-note';
            grid.parentNode.insertBefore(note, grid);
        }
        note.innerHTML = 'FAA reports ' + down.length + ' ' + esc(service) + ' link' + (down.length > 1 ? 's' : '')
            + ' not normal: ' + down.map(p => `<b title="${esc(p.status)} / ${esc(p.mode)}">${esc(p.site)}</b>`).join(', ')
            + '. Missing or empty sites there are an FAA outage, not this server.';
    }

    return { apply, load };
})();
