'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('./load')('tdls/pdc-parse.js', 'TdlsPdc');
const M = require('./load')('dsp/dsp-model.js', 'DspModel');

const CAF = '001 AAL615 3607 KPHL A321/L P1240 450 210 KPHL PHL J60 PSB KPIT\n' +
    'CLEARED PHL1 DEPARTURE MAINTAIN 5000FT EXP 210 10 MIN AFT DP.DPFRQ 124.35 CTC GND';
const AMD = '002 DAL805 2211 KPHL MD90/L P1300 354 280 -STOEN REEFI EMI J48 MOL FLASK WINNG1 KATL- KPHL KATL\n' +
    'CLEARED PHL1 DEPARTURE MAINTAIN 5000FT EXP 280 10 MIN AFT DP.DPFRQ 124.35 CTC GND';
const msg = (body, time) => ({ type: 'CPDLC', time, dataBody: body });

test('clearance: none, cleared as filed, and amended (R01)', () => {
    assert.equal(M.clearance([], P.parse).csi, '');
    const caf = M.clearance([msg(CAF, '2017-06-04T12:20:00Z')], P.parse);
    assert.equal(caf.csi, 'CAF');
    assert.equal(caf.cleared, true);
    assert.equal(caf.route, '');
    const amd = M.clearance([msg(AMD, '2017-06-04T12:25:00Z')], P.parse);
    assert.equal(amd.csi, 'R01');
    assert.equal(amd.route, 'STOEN REEFI EMI J48 MOL FLASK WINNG1 KATL');
});

test('routeSummary keeps the first four fixes and the destination', () => {
    assert.equal(M.routeSummary('STOEN REEFI EMI J48 CSN WINNG1 KATL', 'KATL'), 'STOEN-REEFI-EMI-CSN--KATL');
});

test('dspType drops the CWT category of the terminal strip', () => {
    assert.equal(M.dspType('F/A320/L'), 'A320/L');
    assert.equal(M.dspType('MD90/L'), 'MD90/L');
});

test('build joins strips, TDLS and TFDM, drops departed flights, sorts by call sign', () => {
    const strips = [
        { kind: 'dep', acid: 'DAL805', cid: '354', beacon: '2211', type: 'F/MD90/L', pTime: 'P1300', reqAlt: '280',
            orig: 'PHL', origIcao: 'KPHL', dest: 'ATL', destIcao: 'KATL', route: 'KPHL STOEN REEFI EMI J48 CSN WINNG1 KATL', rev: 2 },
        { kind: 'dep', acid: 'AAL615', cid: '120', origIcao: 'KPHL', type: 'A321/L', pTime: 'P1240', orig: 'PHL', route: 'PHL J60 PSB KPIT', destIcao: 'KPIT' },
        { kind: 'dep', acid: 'GONE1', orig: 'PHL' },
        { kind: 'arr', acid: 'ARR1' },
    ];
    const tdls = [
        { aircraftId: 'DAL805', messages: [msg(AMD, '2017-06-04T12:25:00Z'), { type: 'DEPART', gate: 'E5', runway: '27L' }] },
        { aircraftId: 'AAL615', messages: [msg(CAF, '2017-06-04T12:20:00Z')] },
        { aircraftId: 'GONE1', messages: [{ type: 'DEPART', takeoffTime: '2017-06-04T12:00:00Z' }] },
    ];
    const tfdm = [{ callsign: 'AAL615', origin: 'KPHL', rwyAssigned: '27L', moveAreaEntry: '2017-06-04T12:29:00Z', depSeq: '3' }];
    // An arrival with the same call sign must not lend its runway to the departure.
    tfdm.push({ callsign: 'DAL805', origin: 'KATL', dest: 'KPHL', rwyActual: '9R', runwayEntry: '2017-06-04T10:00:00Z' });
    const rows = M.build(strips, tdls, tfdm, P.parse);
    assert.deepEqual(rows.map(r => r.acid), ['AAL615', 'DAL805']);
    const [a, d] = rows;
    assert.equal(a.csi, 'CAF');
    assert.equal(a.status, 'S');
    assert.equal(a.listTime, '1229');
    assert.equal(a.rwy, '27L');
    assert.equal(M.rowClass(a), 'caf');
    assert.equal(d.csi, 'R01');
    assert.equal(d.status, 'P');
    assert.equal(d.gate, 'E5');
    assert.equal(d.type, 'MD90/L');
    assert.equal(d.ptime, '1300');
    assert.equal(d.route, 'STOEN REEFI EMI J48 CSN WINNG1 KATL');
    assert.equal(d.summary, 'STOEN-REEFI-EMI-CSN--KATL');
    assert.equal(M.rowClass(d), 'amd');
    assert.deepEqual(M.paneRunways(rows, 3), ['27L', null, null]);
    assert.deepEqual(M.runwayList(rows, '27L').map(r => r.acid), ['AAL615', 'DAL805']);
});
