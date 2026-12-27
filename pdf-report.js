// Reads the PagarBook "Attendance Report" PDF, which holds one block of month totals per person. No page code here.
(function (root) {
  const MON = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
  const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
  // items: {s, x, y, w, h}. The PDF prints bold text twice and repeats phrases word by word; both are dropped here.
  function lines(items) {
    const L = [];
    for (const i of [...items].sort((a, b) => b.y - a.y || a.x - b.x || b.w - a.w)) {
      if (!i.s.trim()) continue;
      let l = L.find(q => Math.abs(q.y - i.y) < 1.5); if (!l) L.push(l = { y: i.y, h: 0, p: [] });
      l.p.push(i); l.h = Math.max(l.h, i.h);
    }
    for (const l of L) {
      const out = []; let end = -1;
      for (const i of l.p.sort((a, b) => a.x - b.x || b.w - a.w)) {
        if (i.x + i.w <= end + 0.6) continue;
        const last = out.at(-1), gap = i.x - end;
        if (last && gap < 6) { last.s += (gap > 1.2 ? ' ' : '') + i.s; } else out.push({ x: i.x, s: i.s });
        end = i.x + i.w;
      }
      l.p = out.map(o => ({ x: o.x, s: clean(o.s) })); l.s = l.p.map(o => o.s).join(' ');
    }
    return L.sort((a, b) => b.y - a.y);
  }
  function parsePdf(pages) {
    const P = pages.map(lines), all = P.flat(), stamp = all.map(l => l.s.match(/Downloaded from PagarBook at (\d+) (\w{3})\w* (\d{4})/)).find(Boolean);
    if (!all.some(l => /^Attendance Report/.test(l.s)) || !stamp) throw new Error('This PDF is not a PagarBook Attendance Report. Send the PDF as it was downloaded, not a photo or a scan.');
    const rows = [], heads = [], bad = []; let team = '', period = '';
    P.forEach((L, n) => {
      L.forEach((l, k) => {
        const h = l.h > 11 && l.s.match(/^(.+?) ?\((\d+)\)$/);
        if (h && l.y < 745) { team = clean(h[1]); heads.push({ t: team, n: +h[2], got: 0 }); return; }
        if (!/^Present\b/.test(l.s) || !/Absent/.test(l.s) || !/Not Marked/.test(l.s)) return;
        const top = L.slice(0, k).reverse().find(q => q.y - l.y < 60 && /\d\d \w{3} - \d\d \w{3}$/.test(q.s)), val = L.slice(k + 1).find(q => l.y - q.y > 4 && l.y - q.y < 18);
        const brk = L.slice(k + 1).find(q => l.y - q.y > 18 && l.y - q.y < 60 && /^Leave Breakup/.test(q.s));
        const nm = top && clean(top.s.replace(/\d\d \w{3} - \d\d \w{3}$/, ''));
        if (!nm || !val) { bad.push('page ' + (n + 1)); return; }
        const per = top.s.match(/(\d\d \w{3}) - (\d\d \w{3})$/); if (period && period !== per[0]) throw new Error('This PDF covers more than one period. Download one month at a time.'); period = per[0];
        const v = {}; for (const f of l.p) { const c = val.p.reduce((a, b) => Math.abs(b.x - f.x) < Math.abs(a.x - f.x) ? b : a); v[f.s] = Math.abs(c.x - f.x) < 4 ? c.s : null; }
        const num = s => s === '-' ? 0 : /^\d+(\.\d+)?$/.test(s || '') ? +s : NaN, hrs = s => { const m = (s || '').match(/^(\d+):(\d\d) Hrs$/); return s === '-' ? 0 : m ? +m[1] * 60 + +m[2] : NaN; };
        const r = { n: nm, t: team, p: num(v['Present']), a: num(v['Absent']), h: num(v['Half Day']), w: 0, l: 0, u: 0, x: num(v['Not Marked']), f: hrs(v['Fine']), o: hrs(v['Overtime']) };
        const only = Object.keys(v).find(q => /^(Weekly Offs?|Unpaid Leaves?|Leaves?)$/.test(q)), tot = num(v[only]);
        if (brk) for (const [, c, k2] of brk.s.matchAll(/(\d+(?:\.\d+)?) (Weekly Off|Unpaid Leave|[A-Z][A-Za-z ]*?)(?= ?\||$)/g)) r[k2 === 'Weekly Off' ? 'w' : k2 === 'Unpaid Leave' ? 'u' : 'l'] += +c;
        else r[/Weekly/.test(only) ? 'w' : /Unpaid/.test(only) ? 'u' : 'l'] = tot;
        if (![r.p, r.a, r.h, r.x, r.f, r.o, tot].every(Number.isFinite) || Math.abs(r.w + r.l + r.u - tot) > 0.01) bad.push(nm + ' (page ' + (n + 1) + ')');
        rows.push(r); if (heads.length) heads.at(-1).got++;
      });
    });
    if (!rows.length) throw new Error('No staff totals were found in this PDF.');
    for (const h of heads) if (h.n !== h.got) bad.push(h.t + ': the PDF says ' + h.n + ' staff, ' + h.got + ' were read');
    const ab = period.match(/(\d\d) (\w{3}) - (\d\d) (\w{3})/), far = (MON.indexOf(ab[4].toLowerCase()) - MON.indexOf(ab[2].toLowerCase()) + 12) % 12;
    if (far > 1 || (far === 1 && +ab[3] >= +ab[1])) throw new Error('This PDF covers ' + period + ', which is more than one month. Download one month at a time.');
    const [, d2, m2] = period.match(/- (\d\d) (\w{3})/), mi = MON.indexOf(m2.toLowerCase()), y = +stamp[3] - (mi > MON.indexOf(stamp[2].toLowerCase()) ? 1 : 0);
    return { month: y + '-' + String(mi + 1).padStart(2, '0'), period, rows, teams: heads.map(h => h.t), bad };
  }
  // The PDF has no staff IDs. A name is matched only when exactly one person fits.
  function matchNames(rows, staff) {
    const by = f => staff.reduce((m, s) => ((m[f(s.n)] ??= []).push(s.i), m), {}), a = by(clean), b = by(s => clean(s).toLowerCase()), used = {};
    for (const r of rows) { const e = a[r.n] || [], c = b[r.n.toLowerCase()] || []; r.i = e.length === 1 ? e[0] : c.length === 1 ? c[0] : ''; if (r.i) used[r.i] = (used[r.i] || 0) + 1; }
    for (const r of rows) if (r.i && used[r.i] > 1) r.i = '';
    return rows;
  }
  root.PdfReport = { parsePdf, matchNames };
})(typeof window === 'undefined' ? globalThis : window);
