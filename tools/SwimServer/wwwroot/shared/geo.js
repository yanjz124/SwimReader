// SwimGeo: the map math the ERAM scope and the EDST (GPD, Wind Grid, SIG list) share.
//
//   SwimGeo.distNm(lat1, lon1, lat2, lon2)   great-circle distance in NM
//   SwimGeo.bearing(lat1, lon1, lat2, lon2)  initial true bearing, 0-360
//   SwimGeo.rings(geometry)                  a GeoJSON Polygon or MultiPolygon as a list of rings
//                                            ([lon, lat] points, as in GeoJSON); [] for anything else
//   SwimGeo.inPoly(pt, ring)                 even-odd point in polygon, pt and ring in one order
//
// SwimGeo.flat(lat0, lon0, scale, w, h) is the flat (equirectangular) projection the EDST's
// canvas views use: scale is px per NM, the center at (w/2, h/2). Returns { P(lat, lon) -> [x, y],
// inv(x, y) -> [lat, lon] }.
//
// Classic script, no dependencies; also loads in node (globalThis.SwimGeo) for tests.
var SwimGeo = (function () {
    'use strict';
    const R_NM = 3440.065;
    const RAD = Math.PI / 180;

    function distNm(lat1, lon1, lat2, lon2) {
        const dLat = (lat2 - lat1) * RAD, dLon = (lon2 - lon1) * RAD;
        const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLon / 2) ** 2;
        return 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) * R_NM;
    }

    function bearing(lat1, lon1, lat2, lon2) {
        const dLon = (lon2 - lon1) * RAD;
        const y = Math.sin(dLon) * Math.cos(lat2 * RAD);
        const x = Math.cos(lat1 * RAD) * Math.sin(lat2 * RAD) - Math.sin(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.cos(dLon);
        return (Math.atan2(y, x) / RAD + 360) % 360;
    }

    function rings(geom) {
        if (!geom) return [];
        if (geom.type === 'Polygon') return geom.coordinates;
        if (geom.type === 'MultiPolygon') return geom.coordinates.flat();
        return [];
    }

    function inPoly(pt, ring) {
        let c = false;
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            const a = ring[i], b = ring[j];
            if ((a[0] > pt[0]) !== (b[0] > pt[0]) && pt[1] < (b[1] - a[1]) * (pt[0] - a[0]) / (b[0] - a[0]) + a[1]) c = !c;
        }
        return c;
    }

    function flat(lat0, lon0, scale, w, h) {
        const cosL = Math.cos(lat0 * RAD);
        return {
            P: (lat, lon) => [w / 2 + (lon - lon0) * 60 * cosL * scale, h / 2 - (lat - lat0) * 60 * scale],
            inv: (x, y) => [lat0 - (y - h / 2) / 60 / scale, lon0 + (x - w / 2) / 60 / cosL / scale],
        };
    }

    return { distNm, bearing, rings, inPoly, flat };
})();
globalThis.SwimGeo = SwimGeo;
