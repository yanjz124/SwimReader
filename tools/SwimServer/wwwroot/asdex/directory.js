// Curated short names for the cards. Anything missing here (a new ASDE-X site, or an airport that
// changed identifier — see shared/airport-names.js) is filled in from the server's directory, so
// this table never has to be exhaustive and a rename can't leave a blank card.
const AIRPORT_NAMES = {
    KATL:'ATLANTA',KBDL:'BRADLEY',KBOS:'BOSTON',KBWI:'BALTIMORE',
    KCLE:'CLEVELAND',KCLT:'CHARLOTTE',KCVG:'CINCINNATI',KDCA:'WASHINGTON REAGAN',
    KDEN:'DENVER',KDFW:'DALLAS FT WORTH',KDTW:'DETROIT',KEWR:'NEWARK',
    KFLL:'FT LAUDERDALE',KHOU:'HOUSTON HOBBY',KIAH:'HOUSTON INTL',
    KIAD:'WASHINGTON DULLES',KJFK:'NEW YORK JFK',KLAS:'LAS VEGAS',KLAX:'LOS ANGELES',KLGA:'LAGUARDIA',
    KMCI:'KANSAS CITY',KMCO:'ORLANDO',KMEM:'MEMPHIS',KMIA:'MIAMI',KMKE:'MILWAUKEE',
    KMDW:'CHICAGO MIDWAY',KMSP:'MINNEAPOLIS',KMSY:'NEW ORLEANS',
    KORD:'CHICAGO O\'HARE',KPDX:'PORTLAND',KPHL:'PHILADELPHIA',
    KPHX:'PHOENIX',KPIT:'PITTSBURGH',KPVD:'PROVIDENCE',
    KSAN:'SAN DIEGO',KSDF:'LOUISVILLE',KSEA:'SEATTLE',KSFO:'SAN FRANCISCO',
    KSLC:'SALT LAKE CITY',KSNA:'ORANGE COUNTY',KSTL:'ST LOUIS',
    KTPA:'TAMPA',PANC:'ANCHORAGE',PHNL:'HONOLULU',
};

const statusEl = document.getElementById('status');
const countBar = document.getElementById('count-bar');
const grid     = document.getElementById('grid');

async function refresh() {
    try {
        const r = await fetch('/api/asdex');
        if (!r.ok) throw new Error(r.status);
        const airports = await r.json();

        statusEl.textContent = 'LIVE';
        statusEl.className = 'ok';

        if (!airports.length) {
            countBar.textContent = '';
            grid.innerHTML = '<div class="empty">No ASDE-X airports active</div>';
            return;
        }

        airports.sort((a, b) => a.airport.localeCompare(b.airport));
        const total = airports.reduce((s, a) => s + a.count, 0);
        countBar.textContent = `${airports.length} airports  •  ${total} tracks`;

        grid.innerHTML = airports.map(a => {
            const icao = a.airport;
            const name = AIRPORT_NAMES[icao] || '';
            const href = '/asdex/' + icao.toLowerCase();
            return `<a class="card" href="${href}" data-icao="${icao}">
                <div class="card-icao">${icao}</div>
                <div class="card-name">${name}</div>
                <div class="card-count"><span>${a.count}</span>TRACKS</div>
            </a>`;
        }).join('');
        // Anything the curated table above doesn't name — a new field, or one that changed
        // identifier — gets filled from the server's airport directory.
        window.AirportNames?.fill(grid);
        window.StddsLinks?.apply('SMES', grid, c => c.dataset.icao);
    } catch (e) {
        statusEl.textContent = 'ERROR';
        statusEl.className = '';
    }
}

refresh();
let _pollTimer = SwimLive.every(refresh, 5000);
window.idleOnPause = () => { clearInterval(_pollTimer); };
window.idleOnResume = () => { refresh(); _pollTimer = SwimLive.every(refresh, 5000); };
