// Rencana: proyeksi cashflow per bulan (pemasukan − budget − talangan) per kasus roadmap karir.
// Trip & acara ada di menu tersendiri (lihat pages/trip.js).
import * as db from '../db.js';
import * as M from '../model.js';
import { esc, fmtIDR, fmtShort, currentCycle, cycleLabel, addMonths, uid, sum, groupBy } from '../util.js';
import { $, toast, openModal, tile, tiles, card, row, seg, bindSeg, collapsible, lineChart, columns, moneyCls, empty } from '../ui.js';

const st = { open: {}, career: '2a' };
const GROUPS = [['income', 'Pemasukan'], ['needs', 'Needs'], ['wants', 'Wants'], ['giving', 'Giving'], ['saving', 'Tabungan'], ['lifestyle', 'Liburan & gaya hidup'], ['buffer', 'Dana cadangan'], ['other', 'Lainnya']];
const FREQ = [['monthly', 'tiap bulan'], ['spread', 'per tahun, dicicil 12×'], ['yearly', 'sekali setahun (bulan mulai)'], ['lebaran', 'sekali setahun di siklus Lebaran'], ['once', 'sekali (bulan mulai)']];

export function render(el, S) {
  el.innerHTML = cashflowView();
  el.querySelectorAll('[data-toggle]').forEach((n) => n.addEventListener('click', () => { const id = n.dataset.toggle; st.open[id] = !st.open[id]; n.parentElement.classList.toggle('open', st.open[id]); }));
  el.querySelectorAll('[data-cfcareer]').forEach((b) => b.addEventListener('click', () => { st.career = b.dataset.cfcareer; render(el, S); }));
  { const ce = $('cfCareerEdit'); if (ce) ce.onclick = () => careerEdit(el, S); }
  el.querySelectorAll('[data-cfm]').forEach((n) => n.addEventListener('click', () => cashflowDetail(n.dataset.cfm)));
}

// ------------------------------------------------------------------ forecast
function cashflowView() {
  const careers = M.careerCases();
  st.career = careers.some((c) => c.id === st.career) ? st.career : '2a';
  const career = careers.find((c) => c.id === st.career);
  const P = M.cashflowProjection(null, { career });
  const rows = P.rows;
  const total = sum(rows, (r) => r.afterKamar), neg = rows.filter((r) => r.afterKamar < -1000);
  const minR = rows.reduce((m, r) => (!m || r.afterKamar < m.afterKamar ? r : m), null);
  let h = card('Kasus roadmap karir', `<div class="chips" style="margin:0 0 8px">${careers.map((c) => `<button data-cfcareer="${c.id}" class="${c.id === st.career ? 'active' : ''}">${esc(c.id === 'turki' ? 'Turki' : c.id.toUpperCase())}</button>`).join('')}</div>`
    + `<div class="note" style="margin:0"><b>${esc(career.title)}</b>${career.trans ? ` · mulai ${cycleLabel(career.trans, true)} · income ${fmtShort(career.income)}/bln${career.growth ? ' (+' + career.growth + '%/th)' : ''}${career.thr ? ' + THR ' + fmtShort(career.thr) : ''}${career.cost ? ' · biaya ' + fmtShort(career.cost) + '/bln' : ''}` : ''} <button class="refresh" id="cfCareerEdit">ubah angka</button><br>${esc(career.note)}</div>`);
  h += tiles([
    tile('Sisa s/d Des 2030', `<span class="${moneyCls(total)}">${fmtIDR(total)}</span>`, '<div class="m">setelah budget & talangan</div>'),
    tile('Rata-rata / bulan', `<span class="${moneyCls(total / rows.length)}">${fmtIDR(total / rows.length)}</span>`),
    tile('Bulan minus', neg.length ? `<span class="neg">${neg.length} bulan</span>` : '<span class="pos">tidak ada</span>', minR ? `<div class="m">terendah ${cycleLabel(minR.month, true)} ${fmtShort(minR.afterKamar)}</div>` : ''),
  ], 'two');
  h += card('Sisa per bulan', lineChart(rows.map((r) => cycleLabel(r.month)), [
    { name: 'Sisa setelah budget & talangan', color: '#189a5c', values: rows.map((r) => r.afterKamar), area: true },
  ]) + '<div class="note">Bulan yang belum punya budget memakai <b>perkiraan</b> dari pola 2026 (ditandai ≈). Pemasukan: asumsi gaji (naik tiap Januari, THR di siklus Lebaran) dikurangi potongan cuti ke Indonesia.</div>');
  const years = groupBy(rows, (r) => r.month.slice(0, 4));
  for (const [y, rs] of Object.entries(years)) {
    const body = `<div class="tbl c5"><div class="th"><span>Bln</span><span>Masuk</span><span>Budget</span><span>Talangan</span><span>Sisa yang bisa dipakai</span></div>` +
      rs.map((r) => `<div class="tr" data-cfm="${r.month}" role="button"><span>${cycleLabel(r.month)}${r.projected ? ' ≈' : ''}</span><span>${fmtShort(r.income)}</span><span>${fmtShort(r.budget)}</span>
        <span>${r.talangan ? fmtShort(r.talangan) : ''}</span><span class="${moneyCls(r.afterKamar)}">${fmtShort(r.afterKamar)}</span></div>`).join('') + '</div>';
    h += collapsible('cf' + y, `<div class="nm">${y}<span class="amt">sisa ${fmtShort(sum(rs, (r) => r.afterKamar))}</span></div><div class="pct">${rs.filter((r) => r.afterKamar < -1000).length ? rs.filter((r) => r.afterKamar < -1000).length + ' bln minus' : ''}</div>`, body, st.open['cf' + y] ?? y === currentCycle().slice(0, 4));
  }
  return h;
}
function cashflowDetail(m) {
  const r = M.cashflowProjection(null, { career: M.careerCase(st.career) }).rows.find((x) => x.month === m);
  const ln = (s, v, neg) => `<div class="row"><span>${s}</span><span class="${neg ? 'neg' : ''}">${neg ? '−' : ''}${fmtIDR(v)}</span></div>`;
  openModal({ title: 'Cashflow ' + cycleLabel(m, true), sub: r.projected ? 'Budget = perkiraan dari pola 2026' : 'Budget siklus ini',
    fields: [{ k: 'i', type: 'info', value: `<div class="alloc">${ln('Pemasukan' + (r.incomeProjected ? ' (perkiraan)' : ''), r.income)}${r.thr ? ln('· termasuk THR', r.thr) : ''}${r.leaveCut ? ln('· sudah dipotong cuti ke Indonesia', r.leaveCut, true) : ''}
      ${ln('Needs', r.needs, true)}${ln('Wants', r.wants, true)}${ln('Giving', r.giving, true)}${ln('Saving', r.saving, true)}
      ${r.talItems.map((x) => ln('Talangan ' + esc(x.item), x.amount, true)).join('')}${r.careerCost ? ln('Biaya kuliah (kasus ' + esc(r.careerCase || '') + ')', r.careerCost, true) : ''}<div class="sep"></div>${ln('<b>Sisa akhir</b>', r.afterKamar)}${ln('Kumulatif sejak ' + cycleLabel(currentCycle(), true), r.cum)}</div>` }] });
}
function careerEdit(el, S, id = st.career) {
  const c = M.careerCase(id);
  if (!c) return;
  openModal({ title: 'Kasus ' + (id === 'turki' ? 'Turki' : id.toUpperCase()), sub: 'Angka ini asumsi — sesuaikan dengan kondisi nyata.',
    fields: [
      { k: 'title', label: 'Nama kasus', type: 'text', value: c.title },
      { k: 'trans', label: 'Mulai berlaku (siklus)', type: 'month', value: c.trans, note: 'Kosongkan = baseline tanpa perubahan income.' },
      { k: 'income', label: 'Pemasukan / bulan (IDR)', type: 'money', value: c.income || '' },
      { k: 'growth', label: 'Kenaikan gaji / tahun (%)', type: 'number', value: c.growth ?? '', note: 'Naik tiap Januari. Gaji pokok TAID ±6,5%; beasiswa biasanya 0.' },
      { k: 'thr', label: 'THR / tahun (IDR, di siklus Lebaran)', type: 'money', value: c.thr || '' },
      { k: 'cost', label: 'Biaya ekstra / bulan — mis. UKT (IDR)', type: 'money', value: c.cost || '' },
      { k: 'note', label: 'Catatan', type: 'text', value: c.note }],
    onSave: (v) => { M.saveCareerCase(id, { title: v.title, trans: v.trans || '', income: Number(v.income) || 0, growth: Number(v.growth) || 0, thr: Number(v.thr) || 0, cost: Number(v.cost) || 0, note: v.note }); toast('Kasus diperbarui ✓'); render(el, S); } });
}
