// Airport tab strip shared by the per-airport traffic-management pages: TBFM metering board,
// TBFM timeline, TBFM metering report, prediction accuracy, demand chart, demand vs capacity review, ATCSCC advisories, EDCT compliance, preferred route check, TFDM departure queue and TFDM surface board, plus the TBFM TSD
// (/tfm/tsd/{apt}). Styles are in shared/aptnav.css. Each page holds an
// empty <nav class="aptnav" id="aptnav"> right under its header and calls
// AptNav.render(airport, current) once it knows the airport (again if the airport changes).
//
// Every target accepts the FAA LID, so a leading K is dropped for the links; PANC and PHNL keep
// all four letters, the same rule as NasRoutes.Lid.
(function () {
    const TABS = [
        { key: 'tbfm',   label: 'METERING',  href: a => '/tbfm/' + a.toLowerCase() },
        { key: 'tgui',   label: 'TIMELINE',  href: a => '/tbfm/' + a.toLowerCase() + '/tgui' },
        { key: 'report', label: 'REPORT',    href: a => '/tbfm/' + a.toLowerCase() + '/report' },
        { key: 'accuracy', label: 'ACCURACY', href: a => '/tbfm/' + a.toLowerCase() + '/accuracy' },
        { key: 'idst',   label: 'RELEASE',   href: a => '/tbfm/' + a.toLowerCase() + '/idst' },
        { key: 'demand', label: 'DEMAND',    href: a => '/tfm/demand?apt=' + encodeURIComponent(a) },
        { key: 'review', label: 'REVIEW',    href: a => '/tfm/review/' + a.toLowerCase() },
        { key: 'advzy',  label: 'ADVZY',     href: a => '/tfm/advisories?apt=' + encodeURIComponent(a) },
        { key: 'compliance', label: 'COMPLIANCE', href: a => '/tfm/compliance?apt=' + encodeURIComponent(a) },
        { key: 'prd',    label: 'PRD',       href: a => '/tfm/prd?apt=' + encodeURIComponent(a) },
        { key: 'queue',  label: 'DEP QUEUE', href: a => '/tfdm/' + a.toLowerCase() + '/queue' },
        { key: 'tfdm',   label: 'SURFACE',   href: a => '/tfdm/' + a.toLowerCase() },
        { key: 'tsd',    label: 'TSD',       href: a => '/tfm/tsd/' + a.toLowerCase() },
    ];
    function lid(a) {
        a = String(a || '').trim().toUpperCase();
        return a.length === 4 && a[0] === 'K' ? a.slice(1) : a;
    }
    function render(apt, current, el) {
        el = el || document.getElementById('aptnav');
        if (!el) return;
        const a = lid(apt);
        el.replaceChildren();
        if (!a) { el.hidden = true; return; }
        el.hidden = false;
        const id = document.createElement('span');
        id.className = 'aptnav-id';
        id.textContent = a;
        el.appendChild(id);
        for (const t of TABS) {
            const link = document.createElement('a');
            link.href = t.href(a);
            link.textContent = t.label;
            if (t.key === current) { link.className = 'on'; link.setAttribute('aria-current', 'page'); }
            el.appendChild(link);
        }
    }
    window.AptNav = { render: render, lid: lid };
})();
