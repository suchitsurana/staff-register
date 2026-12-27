// Attendance rules and the PagarBook report reader. No page code here.
(function (root) {
  const MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const DOW = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
  const min = t => +t.slice(0, 2) * 60 + +t.slice(-2);
  const hm = m => String(Math.floor(m / 60) % 24).padStart(2, '0') + ':' + String(Math.round(m) % 60).padStart(2, '0');
  const median = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : null; };
  const dow = (month, d) => new Date(+month.slice(0, 4), +month.slice(5) - 1, d).getDay();
  const daysIn = month => new Date(+month.slice(0, 4), +month.slice(5), 0).getDate();
  const series = id => (/^bmsb/i.test(id) ? 'BMSB' : /^bmsi/i.test(id) ? 'BMSI' : /^bms/i.test(id) ? 'BMS' : 'Other');

  // late: arriving after this time is late. early: leaving before this time is early.
  // The PagarBook report has no shift timings, so they are set in the app and kept with the data.
  const DEFAULT_RULES = {
    half: 6,
    brk: 60, // break minutes allowed in a day
    shifts: {},
  };

  // rows: the sheet as an array of arrays. Day text is "shift|HHMM.device,HHMM.device".
  function parseReport(rows, fileName) {
    const h0 = rows.findIndex(r => r && r.some(c => String(c ?? '').trim() === 'Staff ID'));
    if (h0 < 0) throw new Error('This is not a PagarBook Multi Punch Report: there is no "Staff ID" column.');
    const head = rows[h0].map(c => String(c ?? '').trim());
    const col = n => head.indexOf(n);
    const cId = col('Staff ID'), cName = col('Staff Name'), cType = col('Staff Type');
    const days = [];
    head.forEach((h, c) => {
      const m = h.match(/^(\d{1,2})(?:st|nd|rd|th)\s+([A-Za-z]{3})/);
      if (m) days.push({ d: +m[1], mon: MON.findIndex(x => x.toLowerCase() === m[2].toLowerCase()), c });
    });
    if (!days.length || cName < 0) throw new Error('No day columns were found in this file.');
    if (days.some(x => x.mon !== days[0].mon)) throw new Error('This report covers more than one month. Export one month at a time.');
    const y = String(fileName || '').match(/(20\d\d)/);
    const shifts = [], devices = [], staff = [];
    const idx = (list, v) => { let i = list.indexOf(v); if (i < 0) i = list.push(v) - 1; return i; };
    let cur = null, odd = 0;
    for (const r of rows.slice(h0 + 1)) {
      if (!r) continue;
      const id = String(r[cId] ?? '').trim();
      if (id) { cur = { i: id, n: String(r[cName] ?? '').replace(/\s+/g, ' ').trim(), t: String(r[cType] ?? '').trim(), d: {} }; staff.push(cur); }
      if (!cur) continue;
      for (const { d, c } of days) {
        let t = r[c]; if (t == null || t === '') continue;
        t = String(t).trim(); const m = t.match(/^(\d{1,2}):(\d\d)/);
        if (!m) { odd++; continue; }
        const dev = String(r[c + 1] ?? '').trim(), sh = String(r[c - 1] ?? '').trim() || 'No shift';
        const p = m[1].padStart(2, '0') + m[2] + (dev ? '.' + idx(devices, dev) : '');
        cur.d[d] = cur.d[d] ? cur.d[d] + ',' + p : idx(shifts, sh) + '|' + p;
      }
    }
    const last = Math.max(0, ...staff.flatMap(s => Object.keys(s.d).map(Number)));
    if (!last) throw new Error('No punches were found in this file.');
    const lastT = staff.filter(s => s.d[last]).map(s => { const p = punches(s.d[last]); return min(p.at(-1).t); });
    const upto = Math.max(...lastT);
    return { year: y ? +y[1] : null, mon: days[0].mon, through: last,
      live: median(lastT) < 19 * 60 ? last : 0, upto: hm(upto), shifts, devices, staff, odd,
      punches: staff.reduce((a, s) => a + Object.values(s.d).reduce((b, v) => b + v.split(',').length, 0), 0) };
  }
  function punches(v) {
    return v.split('|')[1].split(',').map(x => { const [t, d] = x.replace('*', '').split('.'); return { t: t.slice(0, 2) + ':' + t.slice(2), dev: d == null ? -1 : +d, kept: x.includes('*') }; });
  }

  // PagarBook keeps the latest punch as the out time, so a punch from the middle of the day disappears in a later
  // report. When a newer report replaces one taken mid-day, those punches are kept here, marked with *.
  function keepMid(rows, oldRows, oldLive) {
    const old = Object.fromEntries(oldRows.map(x => [x.i, x.d]));
    for (const x of rows) for (const [d, v] of Object.entries(x.d)) {
      const o = old[x.i]?.[d]; if (!o) continue;
      const [sh, l] = v.split('|'), now = l.split(','), t = q => q.slice(0, 4); if (now.length < 2) continue;
      const add = o.split('|')[1].split(',').filter((q, i) => (q.includes('*') || (+d === oldLive && i > 0)) && t(q) > t(now[0]) && t(q) < t(now.at(-1)) && !now.some(n => t(n) === t(q)));
      if (add.length) x.d[d] = sh + '|' + [...now, ...add.map(q => q.replace('*', '') + '*')].sort((a, b) => (t(a) < t(b) ? -1 : 1)).join(',');
    }
    return rows;
  }

  // Breaks of one day. Entered breaks win. Otherwise punches between the first and last are paired out, in.
  function breaks(x, entered, live) {
    const b = { pairs: [], open: null, mid: [], total: 0, src: '' };
    const add = (o, i) => { const m = min(i) - min(o); if (m >= 0) { b.pairs.push([o, i, m]); b.total += m; } };
    if (entered?.length) { b.src = 'Entered here'; for (const [o, i] of entered) i ? add(o, i) : (b.open = o); return b; }
    const mid = live ? x.p.slice(1) : x.p.slice(1, -1); if (!mid.length || (x.issue === 'order')) return null;
    if (!live && mid.length % 2 === 0 && !mid.some(q => q.kept)) { b.src = 'PagarBook'; for (let i = 0; i < mid.length; i += 2) add(mid[i].t, mid[i + 1].t); }
    else { b.src = 'Not complete'; b.mid = mid.map(q => q.t); }
    return b;
  }

  // Weekday missed at least twice, on at least half its dates, and more than any other weekday.
  function guessOff(rec, rep) {
    const have = Object.keys(rec.d).map(Number); if (!have.length) return null;
    const a = Math.min(...have), b = Math.max(...have);
    const miss = Array(7).fill(0), all = Array(7).fill(0);
    for (let d = a; d <= Math.max(b, a); d++) {
      if (d === rep.live) continue;
      const w = dow(rep.month, d); all[w]++; if (!rec.d[d]) miss[w]++;
    }
    // Days outside first/last punch still count toward the pattern, but only as extra evidence.
    for (let d = 1; d <= rep.through; d++) if ((d < a && a - d <= 6) || (d > b && d - b <= 6 && d !== rep.live)) { const w = dow(rep.month, d); all[w]++; miss[w]++; }
    const o = miss.map((m, w) => [m, w]).sort((x, y) => y[0] - x[0]);
    return o[0][0] >= 2 && o[0][0] > o[1][0] && o[0][0] >= all[o[0][1]] / 2 ? o[0][1] : null;
  }

  // One person, one day.
  function day(rec, d, rep, rules, prof, off, fix) {
    const raw = rec.d[d], date = rep.month + '-' + String(d).padStart(2, '0');
    const r = { d, code: 'A', p: [], shift: null, in: null, out: null, hrs: null, late: 0, early: 0, issue: '', fix: fix || null };
    if (raw) { r.shift = rep.shifts[+raw.split('|')[0]]; r.p = punches(raw); r.in = r.p[0].t; r.out = r.p.length > 1 ? r.p.at(-1).t : null; }
    if (d > rep.through) { r.code = 'F'; if (!fix) return r; }
    if (!raw && !fix && ((prof?.joined && date < prof.joined) || (prof?.left && date > prof.left))) { r.code = 'X'; return r; }
    if (fix) { if (fix.in) r.in = fix.in; if (fix.out) r.out = fix.out; }
    const live = d === rep.live, isOff = off === dow(rep.month, d);
    if (!r.in && !r.out) r.code = isOff ? 'O' : 'A';
    else {
      if (r.in && r.out) {
        let a = min(r.in), b = min(r.out);
        if (b < a && b < 300) b += 1440;
        if (b < a) { r.issue = 'order'; r.hrs = null; } else r.hrs = (b - a) / 60;
      }
  const c = rules.shifts[r.shift] || {}; r.lateAt = c.late; r.earlyAt = c.early;
      if (live && !fix?.out) { r.code = 'I'; r.hrs = null; if (c.late && min(r.in) > min(c.late)) r.late = min(r.in) - min(c.late); }
      else if (!r.out || !r.in) { r.code = 'M'; r.issue = 'one'; }
      else {
        r.code = r.hrs != null && r.hrs < rules.half ? 'H' : 'P';
        if (!r.issue) {
          if (c.late && min(r.in) > min(c.late)) r.late = min(r.in) - min(c.late);
          const o = min(r.out) < 300 ? min(r.out) + 1440 : min(r.out);
          if (c.early && o < min(c.early)) r.early = min(c.early) - o;
        }
      }
      if (isOff) r.offWorked = true;
    }
    if (fix) {
      if (fix.status && fix.status !== 'keep') { r.code = fix.status; r.late = r.early = 0; if (fix.status !== 'P' && fix.status !== 'H') r.hrs = null; }
      r.issue = '';
    }
    return r;
  }

  function person(rec, rep, rules, prof, fixes) {
    const auto = guessOff(rec, rep);
    const set = prof && prof.off != null && prof.off !== '';
    const off = set ? (+prof.off < 0 ? null : +prof.off) : auto;
    const days = [], t = { P: 0, H: 0, M: 0, O: 0, L: 0, U: 0, A: 0, I: 0, late: 0, early: 0, hrs: 0, hd: 0, offWorked: 0 };
    for (let d = 1; d <= rep.days; d++) {
      const x = day(rec, d, rep, rules, prof, off, fixes?.[d]); days[d] = x;
      if (t[x.code] != null) t[x.code]++;
      if (x.late) t.late++; if (x.early) t.early++; if (x.offWorked) t.offWorked++;
      if (x.hrs != null) { t.hrs += x.hrs; t.hd++; }
    }
    t.avg = t.hd ? t.hrs / t.hd : null;
    t.came = t.P + t.H + t.M + t.I;
    t.counted = t.P + t.M + t.I + t.H / 2 + t.O + t.L;
    const have = Object.keys(rec.d).map(Number);
    return { id: rec.i, name: rec.n, type: rec.t, series: series(rec.i), prof: prof || {}, off, offAuto: !set, days, t,
      first: Math.min(...have), last: Math.max(...have), shift: topShift(rec, rep) };
  }
  function topShift(rec, rep) {
    const n = {}; for (const v of Object.values(rec.d)) { const s = rep.shifts[+v.split('|')[0]]; n[s] = (n[s] || 0) + 1; }
    return Object.entries(n).sort((a, b) => b[1] - a[1])[0]?.[0] || '';
  }

  root.Att = { MON, DOW, min, hm, median, dow, daysIn, series, DEFAULT_RULES, parseReport, punches, guessOff, day, person, breaks, keepMid };
})(typeof window === 'undefined' ? globalThis : window);
