// Tabungan: pockets (+ saving log), talangan, core assets (gold/SDB/tanah), loans.
import * as db from '../db.js';
import * as M from '../model.js';
import { esc, fmtIDR, fmtTL, fmtShort, parseAmount, todayStr, currentCycle, cycleLabel, cycleOf, addMonths, uid, sum, pct, groupBy, MONTHS } from '../util.js';
import { $, toast, openModal, closeModal, tile, tiles, card, row, seg, bindSeg, bar, collapsible, moneyCls, empty } from '../ui.js';

const st = { sub: 'pockets', open: null, logAll: false, logPocket: '', sec: {}, moCycle: null, sc: null, career: '2a' };

export function render(el, S) {
  // shortcut dari Budget → Proyeksi membuka tab Proyeksi di sini
  try { const hint = localStorage.getItem('hub.savingSub'); if (hint) { localStorage.removeItem('hub.savingSub'); if (['pockets', 'talangan', 'proyeksi', 'assets'].includes(hint)) st.sub = hint; } } catch (e) {}
  if (!['pockets', 'talangan', 'proyeksi', 'assets'].includes(st.sub)) st.sub = 'pockets';
  let h = seg('sSeg', [['pockets', 'Kantong'], ['talangan', 'Talangan'], ['proyeksi', 'Proyeksi'], ['assets', 'Aset']], st.sub);
  if (st.sub === 'pockets') h += pocketsView();
  if (st.sub === 'talangan') h += talanganView();
  if (st.sub === 'proyeksi') h += savingProjectionView();
  if (st.sub === 'assets') h += assetsView();
  el.innerHTML = h;
  bindSeg(el, 'sSeg', (k) => { st.sub = k; render(el, S); });
  if (st.sub === 'proyeksi') {
    el.querySelectorAll('[data-cfsc]').forEach((b) => b.addEventListener('click', () => { st.sc = b.dataset.cfsc; render(el, S); }));
    el.querySelectorAll('[data-cfcareer]').forEach((b) => b.addEventListener('click', () => { st.career = b.dataset.cfcareer; render(el, S); }));
    { const ce = $('cfCareerEdit'); if (ce) ce.onclick = () => careerEditS(el, S); }
    el.querySelectorAll('[data-cfm]').forEach((n) => n.addEventListener('click', () => savingMonthDetail(n.dataset.cfm)));
  }
  const on = (sel, fn) => el.querySelectorAll(sel).forEach((n) => n.addEventListener('click', (e) => { e.stopPropagation(); fn(n.dataset, n); }));
  on('[data-pocket]', (d) => { st.open = st.open === d.pocket ? null : d.pocket; render(el, S); });
  on('[data-cal]', (d) => calibrate(d.cal));
  on('[data-plan]', (d) => editPlan(d.plan));
  on('[data-phd]', (d) => editPhd(d.phd));
  on('[data-log]', (d) => editLog(d.log));
  on('#addLog', () => editLog(null));
  on('#moDep', () => monthlyDeposit());
  on('#logMore', () => { st.logAll = !st.logAll; render(el, S); });
  const lp = $('logPocket'); if (lp) lp.onchange = () => { st.logPocket = lp.value; render(el, S); };
  on('[data-tal]', (d) => editTalangan(d.tal));
  on('#addTal', () => editTalangan(null));
  on('#addGold', () => addGold());
  on('#fetchGold', () => fetchGold());
  on('#editSdb', () => editSdb());
  on('[data-inst]', (d) => editInstallment(d.inst));
  on('#addInst', () => editInstallment(null));
  el.querySelectorAll('[data-instpaid]').forEach((n) => n.addEventListener('change', () => { const r = db.get('installments', n.dataset.instpaid); db.put('installments', { ...r, paid: n.checked ? 1 : 0 }); }));
  el.querySelectorAll('[data-toggle]').forEach((n) => n.addEventListener('click', () => { const id = n.dataset.toggle; st.sec[id] = !st.sec[id]; n.parentElement.classList.toggle('open', st.sec[id]); }));
}

// ------------------------------------------------------------------ pockets
function pocketsView() {
  const P = M.pockets();
  const g = M.gold(), tn = M.installments('Tanah');
  const realBal = (pp) => Number(pp.calOri) || pp.actual; // saldo dikalibrasi (dicek) kalau ada, else tercatat
  const talOutstanding = sum(M.talanganOpen(), (t) => t.sisa); // sisa talangan yang masih dipakai (belum balik ke kantong)
  const totalReal = sum(P, (p) => realBal(p));
  const totOri = sum(P, (p) => p.ori), totBorrowed = sum(P, (p) => p.borrowed);
  let h = tiles([
    tile('Total kantong', fmtIDR(totalReal), `<div class="m">saldo riil (dikalibrasi)</div>`),
    tile('Total + talangan', fmtIDR(totalReal + talOutstanding), `<div class="m">+ sisa talangan ${fmtIDR(talOutstanding)}</div>`),
    tile('Aset inti', fmtIDR(g.net + tn.paid), `<div class="m">emas + tanah</div>`),
  ]);
  h += `<div class="note">Dari total <b>${fmtIDR(totalReal)}</b>: <b>saldo asli ${fmtIDR(totOri)}</b> + cicilan talangan yang parkir <b>${fmtIDR(totBorrowed)}</b>. Talangan masih di luar: <b>${fmtIDR(talOutstanding)}</b> → nilai penuh <b>${fmtIDR(totalReal + talOutstanding)}</b>.</div>`;
  h += `<div class="flex2"><button class="btn" id="moDep">✓ Setoran bulanan sekaligus</button><button class="btn ghost" id="addLog">+ Catat manual</button></div>`;
  h += card('Kantong — ketuk untuk rincian', P.map((p) => {
    const open = st.open === p.name;
    const sisaOut = sum(p.talangan, (t) => Number(t.sisa) || 0); // talangan kantong ini yang masih di luar
    const right = sisaOut ? `talangan di luar ${fmtIDR(sisaOut)}` : (p.goal ? 'goal ' + fmtIDR(p.goal) : 'target ' + currentCycle().slice(0, 4) + ': ' + fmtIDR(p.targetYear));
    let x = `<div class="comp${open ? ' open' : ''}"><div data-pocket="${esc(p.name)}" role="button" tabindex="0">
      <div class="row1"><span>${esc(p.name)}${Number(p.calOri) ? ' <span class="badge g">dicek</span>' : ''}${p.talangan.length ? ` <span class="badge w">${p.talangan.length} talangan</span>` : ''}</span><span>${fmtIDR(realBal(p))}</span></div>
      <div class="row2"><span>asli <b>${fmtIDR(p.ori)}</b>${p.borrowed ? ' · talangan parkir ' + fmtIDR(p.borrowed) : ''}</span><span>${right}</span></div>
      ${bar(p.goal ? p.ori : p.actual, p.goal || p.targetYear)}</div>`;
    if (open) {
      const checked = Number(p.calOri) || p.actual;
      x += `<div class="det"><div class="s"><span><b>Komposisi</b> <button class="refresh" data-cal="${esc(p.name)}">kalibrasi</button></span><span><b>${fmtIDR(checked)}</b></span></div>`;
      if (p.calDate) x += `<div class="s sub"><span>Dicek ${esc(p.calDate)} · selisih vs catatan ${fmtIDR(Number(p.calOri) - p.actual)}</span><span></span></div>`;
      const bibitPocket = /emergency|wifey/i.test(p.name);
      const jmo = Number(p.calJmo) || 0;
      if (bibitPocket) {
        // Saldo utama kantong (sudah termasuk talangan yg sudah dicicil balik) dipecah per lokasi: Bibit likuid + JMO.
        // Lalu "Talangan yang Belum Dilunasi" = yang MASIH di luar (sisa), dirinci per talangan.
        const liquid = Number(p.calLiquid) || (checked - jmo); // saldo riil di Bibit — yang bisa dipakai
        const sisaOut = sum(p.talangan, (t) => Number(t.sisa) || 0); // talangan yg belum balik
        const grand = liquid + jmo + sisaOut; // total yang harusnya terkumpul (Bibit + JMO + Talangan)
        const talDetail = p.talangan.filter((t) => Number(t.sisa) > 0)
          .map((t) => `<div class="s sub2"><span>${esc(t.item)}</span><span>${fmtIDR(Number(t.sisa) || 0)}</span></div>`).join('');
        x += `<div class="s sub"><span>Saldo Bibit <span class="m">bisa dipakai</span> (${pct(liquid, grand)}%)</span><span><b>${fmtIDR(liquid)}</b></span></div>`;
        if (jmo > 0) x += `<div class="s sub"><span>JMO (sulit dicairkan) (${pct(jmo, grand)}%)</span><span>${fmtIDR(jmo)}</span></div>`;
        if (sisaOut > 0) x += `<div class="s sub"><span>Talangan yang Belum Dilunasi <span class="m">(masih di luar)</span> (${pct(sisaOut, grand)}%)</span><span>${fmtIDR(sisaOut)}</span></div>${talDetail}`;
        const totLabel = ['Bibit', jmo > 0 ? 'JMO' : null, sisaOut > 0 ? 'Talangan' : null].filter(Boolean).join(' + ');
        x += `<div class="s"><span><b>Total ${esc(p.name)}</b> <span class="m">${totLabel}</span></span><span><b>${fmtIDR(grand)}</b></span></div>`;
      } else {
        x += `<div class="s sub"><span>Uang asli kantong (${pct(p.ori, checked)}%)</span><span><b>${fmtIDR(p.ori)}</b></span></div>
              <div class="s sub"><span>Cicilan talangan yang parkir di sini (${pct(p.borrowed, checked)}%)</span><span>${fmtIDR(p.borrowed)}</span></div>`;
        p.talangan.forEach((t) => { x += `<div class="s sub"><span>${esc(t.item)} <span class="badge w">sisa ${fmtIDR(t.sisa)}</span></span><span>${fmtIDR(t.collected)}</span></div>`; });
      }
      x += `<div class="s"><span><b>Rencana target</b> <button class="refresh" data-plan="${esc(p.name)}">atur</button></span><span></span></div>` + planLines(p);
      if (Number(p.tuitionTL)) x += phdLines(p);
      x += '</div>';
    }
    return x + '</div>';
  }).join(''));
  const allLogs = M.savingLogSorted();
  const logs = allLogs.filter((l) => !st.logPocket || l.pocket === st.logPocket || l.talanganTo === st.logPocket);
  const net = sum(logs, (l) => Number(l.amount) || 0);
  const shown = st.logAll ? logs : logs.slice(0, 15);
  h += card('Log tabungan', `<div class="flex2">
      <select id="logPocket"><option value="">Semua kantong (${allLogs.length})</option>${M.pocketsList().map((p) => `<option${p.name === st.logPocket ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
      <button class="btn small ghost" id="logMore">${st.logAll ? 'Ringkas' : 'Semua (' + logs.length + ')'}</button></div>` +
    (st.logPocket ? `<div class="note">${esc(st.logPocket)}: ${logs.length} catatan · net <b>${fmtIDR(net)}</b></div>` : '') +
    (shown.length ? shown.map((l) => row(esc(l.desc) + (l.talanganTo ? ' <span class="badge w">talangan</span>' : ''),
      `${esc(l.date)} · ${esc(l.pocket || '?')}${l.talanganTo ? ' → ' + esc(l.talanganTo) : ''}${Number(l.onBudget) ? '' : ' · di luar budget'}`,
      `<span class="${moneyCls(l.amount)}">${fmtIDR(l.amount)}</span>`, '', ` data-log="${l.id}" role="button"`)).join('') : empty('Belum ada catatan')));
  return h;
}
function eta(months) { const c = addMonths(currentCycle(), months); return cycleLabel(c, true); }
function planLines(p) {
  if (!Number(p.goal)) return '<div class="s sub"><span>Belum ada goal — ketuk atur</span><span></span></div>';
  const rem = Math.max(p.goal - p.ori, 0);
  let h = `<div class="s sub"><span>Goal (uang asli)</span><span>${fmtIDR(p.goal)}</span></div><div class="s sub"><span>Kurang</span><span>${fmtIDR(rem)}</span></div>`;
  if (rem <= 0) h += '<div class="s sub"><span class="pos"><b>Goal tercapai 🎉</b></span><span></span></div>';
  else if (Number(p.monthly) > 0) { const n = Math.ceil(rem / p.monthly); h += `<div class="s sub"><span>Dengan ${fmtIDR(p.monthly)}/bln</span><span><b>${n} bln → ${eta(n)}</b></span></div>`; }
  return h;
}
function nextTuition() {
  const now = new Date(), y = now.getFullYear();
  const cands = [new Date(y, 1, 1), new Date(y, 8, 1), new Date(y + 1, 1, 1)].filter((d) => d > now);
  const d = cands[0];
  return { date: d, label: (d.getMonth() === 1 ? 'Spring 1 Feb ' : 'Fall 1 Sep ') + d.getFullYear() };
}
function phdLines(p) {
  const rate = Number(p.tuitionRate) || M.rateFor(currentCycle()) || 1;
  const due = nextTuition(), semTL = Number(p.tuitionTL) / 2, need = semTL * rate;
  const short = Math.max(need - p.ori, 0);
  let n = 0; for (let d = new Date(new Date().getFullYear(), new Date().getMonth() + (new Date().getDate() >= 15 ? 1 : 0), 15); d < due.date; d.setMonth(d.getMonth() + 1)) n++;
  n = Math.max(n, 1);
  return `<div class="s"><span><b>Rencana SPP PhD</b> <button class="refresh" data-phd="${esc(p.name)}">ubah</button></span><span></span></div>
    <div class="s sub"><span>SPP / tahun</span><span>${fmtTL(p.tuitionTL)}</span></div>
    <div class="s sub"><span>Semester berikut (${due.label})</span><span>${fmtTL(semTL)} ≈ <b>${fmtIDR(need)}</b></span></div>
    <div class="s sub"><span>Ada di kantong</span><span>${fmtIDR(p.ori)}</span></div>
    ${short <= 0 ? '<div class="s sub"><span class="pos"><b>SPP aman ✓</b></span><span></span></div>'
      : `<div class="s sub"><span>Kurang · ${n} gajian lagi</span><span class="neg">${fmtIDR(short)}</span></div><div class="s sub"><span><b>Sisihkan per gajian</b></span><span><b>${fmtIDR(short / n)}</b></span></div>`}`;
}
const pocketRow = (name) => db.all('pockets').find((p) => p.name === name);
function calibrate(name) {
  const p = M.pockets().find((x) => x.name === name), raw = pocketRow(name), isEF = /emergency/i.test(name);
  const fields = isEF
    ? [{ k: 'jmo', label: 'Saldo JMO (dicek)', type: 'money', value: raw.calJmo || '' }, { k: 'liquid', label: 'Saldo Bibit / likuid (dicek)', type: 'money', value: raw.calLiquid || '' }]
    : [{ k: 'ori', label: 'Saldo dicek (IDR)', type: 'money', value: raw.calOri || '', note: 'Tercatat di app: ' + fmtIDR(p.actual) }];
  openModal({ title: 'Kalibrasi — ' + name, sub: 'Isi saldo nyata dari rekening. Cicilan talangan tetap dilacak terpisah.', fields,
    onSave: (v) => {
      const patch = isEF ? { calJmo: v.jmo || 0, calLiquid: v.liquid || 0, calOri: (v.jmo || 0) + (v.liquid || 0) } : { calOri: v.ori || 0 };
      db.put('pockets', { ...raw, ...patch, calDate: todayStr() }); toast('Dikalibrasi ✓');
    } });
}
function editPlan(name) {
  const p = M.pockets().find((x) => x.name === name), raw = pocketRow(name);
  const calc = (a) => {
    const v = a.read(); const rem = Math.max((v.goal || 0) - p.ori, 0);
    let s = `Uang asli sekarang <b>${fmtIDR(p.ori)}</b> · kurang <b>${fmtIDR(rem)}</b>`;
    if (v.months) s += `<br>Selesai dalam ${v.months} bln → <b>${fmtIDR(rem / v.months)}</b>/bln`;
    if (v.monthly) s += `<br>Dengan ${fmtIDR(v.monthly)}/bln → <b>${Math.ceil(rem / v.monthly)} bln</b> (${eta(Math.ceil(rem / v.monthly))})`;
    a.set('calc', s);
  };
  openModal({ title: 'Rencana — ' + name, sub: 'Progres dihitung dari uang asli kantong (tanpa talangan).',
    fields: [{ k: 'goal', label: 'Goal total (IDR)', type: 'money', value: raw.goal || '', onchange: (_, a) => calc(a) },
      { k: 'monthly', label: 'Tabungan per bulan (IDR)', type: 'money', value: raw.monthly || '', onchange: (_, a) => calc(a) },
      { k: 'months', label: 'ATAU: selesai dalam berapa bulan?', type: 'number', value: '', onchange: (_, a) => calc(a) },
      { k: 'calc', type: 'info', init: calc },
      { k: 'apply', label: 'Tulis jumlah bulanan ke target budget (siklus ini s/d Desember)', type: 'check', value: false }],
    onSave: (v) => {
      if (!v.goal) throw new Error('Isi goal');
      const monthly = v.monthly || (v.months ? Math.max(v.goal - p.ori, 0) / v.months : 0);
      db.put('pockets', { ...raw, goal: v.goal, monthly });
      if (v.apply) for (let c = currentCycle(); c.slice(0, 4) === currentCycle().slice(0, 4); c = addMonths(c, 1)) {
        const id = c + '|' + name; const x = db.get('pocket_targets', id) || { id, cycle: c, pocket: name, paid: 0, timing: '', payfrom: '' };
        db.put('pocket_targets', { ...x, target: Math.round(monthly) });
      }
      toast('Rencana disimpan ✓');
    } });
}
function editPhd(name) {
  const raw = pocketRow(name);
  openModal({ title: 'Rencana SPP PhD', sub: 'Fall ±1 Sep, Spring ±1 Feb; semester = ½ SPP tahunan',
    fields: [{ k: 'tl', label: 'SPP per tahun (TL)', type: 'number', value: raw.tuitionTL || 33300 }, { k: 'rate', label: 'Kurs (kosong = kurs siklus ini)', type: 'number', value: raw.tuitionRate || '' }],
    onSave: (v) => { db.put('pockets', { ...raw, tuitionTL: v.tl || 0, tuitionRate: v.rate || 0 }); toast('Tersimpan ✓'); } });
}
function editLog(id) {
  const l = id ? db.get('saving_log', id) : { id: uid('sl-'), date: todayStr(), desc: '', amount: 0, onBudget: 1, pocket: M.pocketsList()[0]?.name || '', talanganTo: '', note: '', talangan: '' };
  const pockets = M.pocketsList().map((p) => p.name);
  const open = M.talanganOpen();
  // pick talangan + mode → fill desc/amount/pocket: monthly share, or the whole remaining balance
  const fillTal = (a) => { const v = a.read(), t = open.find((x) => x.id === v.tal); if (!t) return; const all = v.mode === 'lunas';
    a.set('desc', (all ? 'Lunasi ' : 'Nabung ') + t.item); a.set('amount', Math.round(all ? t.sisa : t.perMonth)); a.set('pocket', t.usage); a.set('pay', true); };
  openModal({ title: id ? 'Ubah log tabungan' : 'Setoran / penarikan tabungan', sub: 'Setoran bulanan = positif. Penarikan / pembayaran = negatif.',
    fields: [
      ...(id ? [] : [{ k: 'tal', label: 'Cicilan talangan (opsional — isi otomatis)', type: 'select', allowEmpty: true,
        options: open.map((t) => [t.id, `${t.item} · ${fmtIDR(t.perMonth)}/bln · sisa ${fmtIDR(t.sisa)}`]), value: '', onchange: (v, a) => fillTal(a) },
      { k: 'mode', label: 'Cara bayar talangan', type: 'select', value: 'cicil', onchange: (v, a) => fillTal(a),
        options: [['cicil', 'Cicilan biasa (sisa ÷ sisa bulan)'], ['lunas', 'Lunasi semua sisa']] }]),
      { k: 'date', label: 'Tanggal', type: 'date', value: l.date },
      { k: 'desc', label: 'Keterangan', type: 'text', value: l.desc },
      { k: 'amount', label: 'Jumlah (IDR, negatif = keluar)', type: 'money', value: l.amount || '' },
      { k: 'pocket', label: 'Kantong', type: 'select', options: pockets, value: l.pocket, allowEmpty: true,
        onchange: (v, a) => { if (!id) { const t = M.pocketTarget(currentCycle(), v); if (t && !a.read().amount) a.set('amount', t); } } },
      { k: 'onBudget', label: 'Hitung ke budget tabungan bulan ini', type: 'check', value: !!Number(l.onBudget) },
      { k: 'talanganTo', label: 'Talangan ke kantong lain (kalau uang ini sebenarnya untuk kantong lain)', type: 'select', options: pockets, value: l.talanganTo, allowEmpty: true },
      ...(id ? [] : [{ k: 'pay', label: 'Catat juga sebagai cicilan talangan bulan ini (mengurangi sisa utang)', type: 'check', value: false }]),
      { k: 'note', label: 'Catatan', type: 'text', value: l.note }],
    onSave: (v) => {
      if (!v.desc) throw new Error('Isi keterangan');
      if (!v.amount) throw new Error('Isi jumlah');
      if (v.pay && v.tal) {
        // same records as ticking it in Budget → Saving (saving log + talangan payment + Saving transaction),
        // so the Budget total, the account balance and the remaining debt all move together. Adds to any payment already made this cycle.
        const c = cycleOf(v.date), ex = db.get('talangan_pay', v.tal + '|' + c), amt = Math.abs(Number(v.amount));
        M.recordTalangan(c, v.tal, (ex ? Number(ex.amount) : 0) + amt, true, { desc: v.desc, note: v.note || 'Catat manual' });
        const t = open.find((x) => x.id === v.tal); // paid off in full → close it
        if (t && amt >= t.sisa - 0.5) { db.put('talangan', { ...db.get('talangan', v.tal), done: 1 }); toast('Talangan ' + t.item + ' lunas ✓ · tercatat di Budget'); return; }
        toast('Tersimpan ✓ · tercatat di Budget'); return;
      }
      db.put('saving_log', { ...l, date: v.date, desc: v.desc, amount: Number(v.amount), pocket: v.pocket, onBudget: v.onBudget ? 1 : 0, talanganTo: v.talanganTo, note: v.note, talangan: v.tal || l.talangan || '' });
      toast('Tersimpan ✓');
    },
    onDelete: id ? () => db.del('saving_log', id) : null });
}

// ------------------------------------------------------------------ setoran bulanan (batch)
// Satu layar: semua kantong + talangan bulan itu, jumlah terisi otomatis dari target/cicilan.
// Centang & ubah seperlunya, simpan sekaligus → masuk Log Tabungan + kurangi sisa talangan.
export function monthlyDeposit(cycle) { st.moCycle = cycle || currentCycle(); renderMonthly(); }
// Dikelompokkan per kantong: setoran murni + cicilan talangan yang masuk ke kantong itu.
// Kantong dgn talangan tetap muncul walau target 0 (mis. Emergency Fund).
function moGroups(c) {
  const K = M.kamarPlanFor(c);
  const openTal = M.talanganOpen();
  const groups = [];
  M.pocketsList().forEach((p) => {
    let amt = M.pocketTarget(c, p.name);
    if (p.name === M.KAMAR_POCKET && !amt && K) amt = Math.round(K.own || 0);
    amt = Math.round(amt) || 0;
    const pureDone = db.where('saving_log', (l) => Number(l.onBudget) && String(l.date).slice(0, 7) === c && l.pocket === p.name && !l.talangan).length > 0;
    const tals = openTal.filter((t) => t.usage === p.name && M.talanganDue(t, c)).map((t) => ({ key: 't:' + t.id, id: t.id, name: t.item, amt: Math.round(t.perMonth) || 0, done: !!db.get('talangan_pay', t.id + '|' + c) }));
    const pure = (amt > 0 || pureDone) ? { key: 'p:' + p.name, pocket: p.name, amt, done: pureDone } : null;
    if (pure || tals.length) groups.push({ name: p.name, pure, tals });
  });
  return groups;
}
function renderMonthly() {
  const c = st.moCycle, m = $('modal');
  const groups = moGroups(c);
  const line = (key, label, amt, done) => `<div class="tx"><div class="l"><label class="inl"><input type="checkbox" data-mo="${key}" checked>
      <span>${esc(label)}${done ? ' <span class="badge g">sudah</span>' : ''}</span></label></div>
    <div class="r"><input data-moamt="${key}" inputmode="decimal" value="${amt || ''}" style="width:118px;text-align:right"></div></div>`;
  const rows = [];
  const body = groups.map((g) => {
    let h = `<div class="grp">${esc(g.name)}</div>`;
    if (g.pure) { h += line(g.pure.key, 'Setoran kantong', g.pure.amt, g.pure.done); rows.push({ key: g.pure.key, kind: 'p', pocket: g.pure.pocket }); }
    g.tals.forEach((t) => { h += line(t.key, '↳ Talangan ' + t.name, t.amt, t.done); rows.push({ key: t.key, kind: 't', id: t.id }); });
    return h;
  }).join('');
  const total = groups.reduce((a, g) => a + (g.pure ? g.pure.amt : 0) + sum(g.tals, (t) => t.amt), 0);
  m.innerHTML = `<div class="grab"></div><h2>Setoran bulanan</h2>
    <div class="cal-nav" style="justify-content:center;margin:2px 0 8px"><button class="btn small ghost" id="moPrev">‹</button><b>${cycleLabel(c, true)}</b><button class="btn small ghost" id="moNext">›</button></div>
    <div class="sub">Per kantong: setoran murni + cicilan talangannya. Centang yang disetor, ubah bila perlu, lalu simpan sekaligus.</div>
    <div class="mbody">${body || empty('Tidak ada target/talangan bulan ini')}
      <div class="btotal"><span>Total setoran</span><span id="moTotal">${fmtIDR(total)}</span></div></div>
    <div class="mbtns"><button class="btn ghost" id="moCancel">Tutup</button><button class="btn" id="moSave">Simpan semua</button></div>`;
  $('overlay').classList.add('show');
  $('moCancel').onclick = closeModal;
  $('moPrev').onclick = () => { st.moCycle = addMonths(c, -1); renderMonthly(); };
  $('moNext').onclick = () => { st.moCycle = addMonths(c, 1); renderMonthly(); };
  const recalc = () => { let t = 0; m.querySelectorAll('[data-mo]').forEach((cb) => { if (cb.checked) t += parseAmount(m.querySelector(`[data-moamt="${cb.dataset.mo}"]`).value); }); $('moTotal').textContent = fmtIDR(t); };
  m.querySelectorAll('[data-mo],[data-moamt]').forEach((el) => el.addEventListener('input', recalc));
  m.querySelectorAll('[data-mo]').forEach((el) => el.addEventListener('change', recalc));
  $('moSave').onclick = () => {
    const c2 = st.moCycle; let n = 0;
    rows.forEach((r) => {
      const cb = m.querySelector(`input[data-mo="${r.key}"]`);
      if (!cb || !cb.checked) return;
      const amt = parseAmount(m.querySelector(`[data-moamt="${r.key}"]`).value);
      if (!amt) return;
      if (r.kind === 'p') {
        M.recordSaving(c2, r.pocket, amt, true);
        const tid = c2 + '|' + r.pocket, tr = db.get('pocket_targets', tid) || { id: tid, cycle: c2, pocket: r.pocket, target: 0, timing: '', payfrom: '' };
        db.put('pocket_targets', { ...tr, paid: 1 });
      } else M.recordTalangan(c2, r.id, amt, true);
      n++;
    });
    toast(n + ' setoran disimpan ✓');
    closeModal();
  };
}

// ------------------------------------------------------------------ talangan
function talanganView() {
  const all = M.talanganAll(), open = all.filter((t) => !t.done);
  let h = tiles([tile('Talangan aktif', open.length + ' item'), tile('Total sisa utang', fmtIDR(sum(open, (t) => t.sisa))), tile('Cicilan / bln', fmtIDR(sum(open, (t) => t.perMonth)))]);
  h += card('Daftar talangan', all.map((t) => row((t.done ? '✅ ' : '') + esc(t.item) + ` <span class="badge">${esc(t.usage)}</span>`,
    `${fmtIDR(t.harga)} · ${t.duration} bln · ${fmtIDR(t.perMonth)}/bln${t.start ? ' · ' + esc(String(t.start).slice(0, 7)) + ' → ' + esc(t.doneIn) : ''}<br>dibayar ${fmtIDR(t.paidTotal)} (${t.payments.length}×) · sisa <b>${fmtIDR(t.sisa)}</b>`,
    `<button class="edit-ico" data-tal="${t.id}">✎</button>`, '', t.done ? ' style="opacity:.55"' : '')).join('') + '<button class="btn fab-add ghost" id="addTal">+ Talangan baru</button>');
  h += '<div class="note">Talangan = kantong yang menalangi dulu, lalu dicicil balik tiap bulan. Cicilan otomatis masuk ke Rencana (proyeksi arus kas).</div>';
  return h;
}
function editTalangan(id) {
  const t = id ? db.get('talangan', id) : { id: uid('tal-'), item: '', harga: 0, duration: 12, start: todayStr(), usage: M.pocketsList()[0]?.name || '', done: 0, note: '', order: db.all('talangan').length + 1 };
  const pays = db.where('talangan_pay', (p) => p.talangan === t.id);
  const cur = currentCycle();
  openModal({ title: id ? t.item : 'Talangan baru', sub: 'Pembayaran cicilan dicatat per siklus',
    fields: [
      { k: 'item', label: 'Item', type: 'text', value: t.item },
      { k: 'harga', label: 'Harga (IDR)', type: 'money', value: t.harga || '' },
      { k: 'duration', label: 'Durasi (bulan)', type: 'number', value: t.duration },
      { k: 'start', label: 'Mulai cicil (bulan pertama cicilan)', type: 'date', value: String(t.start || '').slice(0, 10) },
      { k: 'usage', label: 'Kantong yang menalangi', type: 'select', options: M.pocketsList().map((p) => p.name), value: t.usage },
      { k: 'infoSplit', type: 'info', value: '↑ Jadwal cicilan otomatis dari "Mulai cicil" + "Durasi". ↓ Kolom di bawah HANYA untuk mencatat pembayaran yang sudah benar-benar disetor — bukan untuk mengatur kapan cicilan mulai (dropdown ini sengaja selalu balik ke siklus berjalan).' },
      { k: 'payCycle', label: 'Catat pembayaran nyata — untuk siklus (opsional)', type: 'select', options: Array.from({ length: 30 }, (_, i) => addMonths(cur, 6 - i)).map((c) => [c, cycleLabel(c, true)]), value: cur },
      { k: 'payVal', label: 'Jumlah yang benar-benar dibayar (kosongkan = tidak mencatat, 0 = hapus)', type: 'money', value: '' },
      { k: 'info', type: 'info', value: pays.length ? 'Sudah dibayar: ' + pays.sort((a, b) => (a.cycle < b.cycle ? -1 : 1)).map((p) => cycleLabel(p.cycle) + ' ' + fmtIDR(p.amount)).join(' · ') : 'Belum ada pembayaran' },
      { k: 'done', label: 'Lunas', type: 'check', value: !!Number(t.done) },
      { k: 'note', label: 'Catatan', type: 'text', value: t.note }],
    onSave: (v) => {
      if (!v.item) throw new Error('Isi nama item');
      db.put('talangan', { ...t, item: v.item, harga: v.harga || 0, duration: v.duration || 1, start: v.start, usage: v.usage, done: v.done ? 1 : 0, note: v.note });
      if (v.payVal !== '') {
        const pid = t.id + '|' + v.payCycle;
        if (Number(v.payVal) === 0) db.del('talangan_pay', pid);
        else db.put('talangan_pay', { id: pid, talangan: t.id, cycle: v.payCycle, amount: v.payVal });
      }
      toast('Tersimpan ✓');
    },
    onDelete: id ? () => { db.del('talangan', id); pays.forEach((p) => db.del('talangan_pay', p.id)); } : null });
}

// ------------------------------------------------------------------ assets
function assetsView() {
  const g = M.gold(), tn = M.installments('Tanah');
  const units = db.setting('goldUnits', { antam: 40, ubs: 5, galeri: 5 });
  let h = tiles([tile('Emas bersih (− SDB)', fmtIDR(g.net), `<div class="m">bruto ${fmtIDR(g.gross)}</div>`), tile('Tanah dibayar', fmtIDR(tn.paid), `<div class="m">dari ${fmtIDR(tn.paid + tn.unpaid)}</div>`)], 'two');
  const goldBody = (g.latest ? row('Terakhir: ' + esc(g.latest.date), `ANTAM ${fmtIDR(g.latest.antam)} · UBS ${fmtIDR(g.latest.ubs)} · Galeri24 ${fmtIDR(g.latest.galeri)}`,
    '<b>' + fmtIDR(g.latest.total) + '</b>', `<span class="${moneyCls(g.latest.ret)}">${(g.latest.ret * 100).toFixed(1)}%</span> · ${fmtIDR(Math.round(g.latest.total / (units.antam + units.ubs + units.galeri)))}/g`) : '') +
    g.rows.slice(0, -1).reverse().slice(0, 10).map((x) => row(esc(x.date), '', fmtIDR(x.total), (x.ret * 100).toFixed(1) + '%', ' style="opacity:.7"')).join('') +
    `<div class="flex2"><button class="btn small ghost" id="addGold">+ Catat harga</button><button class="btn small ghost" id="fetchGold">⟳ Ambil harga buyback</button></div>
     <div class="note">Emas tidak dijual — dicatat untuk nilai kekayaan. Harga otomatis butuh endpoint kecil (lihat SETUP.md), selain itu isi manual dari galeri24.co.id.</div>`;
  h += collapsible('asGold', `<div class="nm">Emas<span class="amt">${fmtIDR(g.net)}</span></div>`, goldBody, st.sec.asGold);
  const sdbBody = row('Jaminan kunci (sekali)', '', fmtIDR(g.sdb.keyFee)) + row(`Sewa tahunan + PPN ${g.sdb.ppnPct}%`, fmtIDR(g.sdb.annualWithPpn) + ' × ' + g.sdb.years + ' th', fmtIDR(g.sdb.annualWithPpn * g.sdb.years)) +
    `<div class="btotal"><span>Total biaya SDB</span><span class="neg">${fmtIDR(g.sdb.total)}</span></div><button class="btn small ghost" id="editSdb">ubah</button>`;
  h += collapsible('asSdb', `<div class="nm">Biaya Safe Deposit Box<span class="amt">${fmtIDR(g.sdb.total)}</span></div>`, sdbBody, st.sec.asSdb);
  const tanahBody = `<div class="note">Dibayar ${fmtIDR(tn.paid)} · sisa ${fmtIDR(tn.unpaid)}</div>` + tn.rows.map((r) => `<div class="chk${Number(r.paid) ? ' done' : ''}"><input type="checkbox" data-instpaid="${r.id}"${Number(r.paid) ? ' checked' : ''}>
    <div class="t" data-inst="${r.id}">${esc(r.date)}</div><div class="r">${fmtIDR(r.value)}</div></div>`).join('') + '<button class="btn fab-add small ghost" id="addInst">+ cicilan</button>';
  h += collapsible('asTanah', `<div class="nm">Tanah — cicilan<span class="amt">${fmtIDR(tn.paid)}</span></div>`, tanahBody, st.sec.asTanah);
  return h;
}
function addGold(prefill) {
  const calc = (a) => { const v = a.read(); a.set('tot', 'Total: <b>' + fmtIDR((v.antam || 0) + (v.ubs || 0) + (v.galeri || 0)) + '</b>'); };
  openModal({ title: 'Catat harga emas', sub: 'Nilai total per merek (bukan per gram)',
    fields: [{ k: 'date', label: 'Tanggal', type: 'date', value: todayStr() },
      { k: 'antam', label: 'ANTAM (IDR)', type: 'money', value: prefill?.antam || '', onchange: (_, a) => calc(a) },
      { k: 'ubs', label: 'UBS (IDR)', type: 'money', value: prefill?.ubs || '', onchange: (_, a) => calc(a) },
      { k: 'galeri', label: 'Galeri24 (IDR)', type: 'money', value: prefill?.galeri || '', onchange: (_, a) => calc(a) },
      { k: 'tot', type: 'info', init: calc }],
    onSave: (v) => { if (!v.antam && !v.ubs && !v.galeri) throw new Error('Isi minimal satu'); db.put('gold', { id: uid('gold-'), date: v.date, antam: v.antam || 0, ubs: v.ubs || 0, galeri: v.galeri || 0, note: prefill ? 'otomatis' : '' }); toast('Tercatat ✓'); } });
}
async function fetchGold() {
  const url = db.setting('goldEndpoint', '');
  if (!url) { toast('Endpoint harga emas belum diatur (Pengaturan). Buka galeri24.co.id lalu catat manual.', 4500); return window.open('https://galeri24.co.id/harga-emas', '_blank'); }
  try {
    toast('Mengambil harga…');
    const r = await fetch(url).then((x) => x.json());
    if (!r.ok) throw new Error('parse gagal');
    const u = db.setting('goldUnits', { antam: 40, ubs: 5, galeri: 5 });
    addGold({ antam: r.antamPerGram * u.antam, ubs: r.ubsPerGram * u.ubs, galeri: r.galeriPerGram * u.galeri });
  } catch (e) { toast('Gagal ambil harga: ' + e.message, 4000); }
}
function editSdb() {
  const s = db.setting('sdb', { keyFee: 750000, annualFee: 200000, ppnPct: 11, years: 1 });
  openModal({ title: 'Biaya Safe Deposit Box', sub: 'Dikurangkan dari nilai emas',
    fields: [{ k: 'keyFee', label: 'Jaminan kunci (sekali)', type: 'money', value: s.keyFee }, { k: 'annualFee', label: 'Sewa tahunan sebelum PPN', type: 'money', value: s.annualFee },
      { k: 'ppnPct', label: 'PPN (%)', type: 'number', value: s.ppnPct }, { k: 'years', label: 'Sudah berapa tahun', type: 'number', value: s.years }],
    onSave: (v) => { db.setSetting('sdb', { keyFee: v.keyFee || 0, annualFee: v.annualFee || 0, ppnPct: v.ppnPct || 0, years: v.years || 0 }); toast('Tersimpan ✓'); } });
}
function editInstallment(id) {
  const r = id ? db.get('installments', id) : { id: uid('inst-'), asset: 'Tanah', date: todayStr(), value: 0, paid: 0 };
  openModal({ title: id ? 'Cicilan ' + r.asset : 'Cicilan baru', fields: [{ k: 'asset', label: 'Aset', type: 'text', value: r.asset }, { k: 'date', label: 'Tanggal', type: 'date', value: r.date },
    { k: 'value', label: 'Jumlah', type: 'money', value: r.value || '' }, { k: 'paid', label: 'Sudah dibayar', type: 'check', value: !!Number(r.paid) }],
    onSave: (v) => { db.put('installments', { ...r, ...v, paid: v.paid ? 1 : 0 }); }, onDelete: id ? () => db.del('installments', id) : null });
}

// (Pinjaman & piutang dipindah ke menu Kredit → tab Pinjaman — lihat pages/kredit.js)

// ------------------------------------------------------------------ proyeksi tabungan (kasus karir + Needs/Wants/Giving per bulan)
function savingProjectionView() {
  const scs = db.all('scenarios').filter((s) => Number(s.active) !== 0);
  st.sc = st.sc && db.get('scenarios', st.sc) ? st.sc : scs[0]?.id;
  const careers = M.careerCases();
  st.career = careers.some((c) => c.id === st.career) ? st.career : '2a';
  const career = careers.find((c) => c.id === st.career);
  const rows = M.cashflowProjection(st.sc, { career }).rows;
  let h = card('Kasus roadmap karir', `<div class="chips" style="margin:0 0 8px">${careers.map((c) => `<button data-cfcareer="${c.id}" class="${c.id === st.career ? 'active' : ''}">${esc(c.id === 'turki' ? 'Turki' : c.id.toUpperCase())}</button>`).join('')}</div>`
    + `<div class="note" style="margin:0"><b>${esc(career.title)}</b>${career.trans ? ` · mulai ${cycleLabel(career.trans, true)} · income ${fmtShort(career.income)}/bln${career.growth ? ' (+' + career.growth + '%/th)' : ''}${career.thr ? ' + THR ' + fmtShort(career.thr) : ''}${career.cost ? ' · biaya ' + fmtShort(career.cost) + '/bln' : ''}` : ''} <button class="refresh" id="cfCareerEdit">ubah angka</button><br>${esc(career.note)}</div>`);
  const years = groupBy(rows, (r) => r.month.slice(0, 4));
  for (const [y, rs] of Object.entries(years)) {
    const body = `<div class="tbl"><div class="th"><span>Bln</span><span>Masuk</span><span>Needs</span><span>Wants</span><span>Giving</span><span>Sisa</span></div>` +
      rs.map((r) => `<div class="tr" data-cfm="${r.month}" role="button"><span>${cycleLabel(r.month)}${r.projected ? ' ≈' : ''}</span><span>${fmtShort(r.income)}</span><span>${fmtShort(r.needs)}</span><span>${fmtShort(r.wants)}</span><span>${fmtShort(r.giving)}</span><span class="${moneyCls(r.net)}">${fmtShort(r.net)}</span></div>`).join('') + '</div>';
    h += collapsible('sp' + y, `<div class="nm">${y}<span class="amt">sisa ${fmtShort(sum(rs, (r) => r.net))}</span></div><div class="pct">${rs.filter((r) => r.net < -1000).length ? rs.filter((r) => r.net < -1000).length + ' bln minus' : ''}</div>`, body, st.sec['sp' + y] ?? y === currentCycle().slice(0, 4));
  }
  h += '<div class="note">Pilih kasus karir di atas → tabel per bulan ngikut income kasus itu. Needs/Wants/Giving dari budget (atau perkiraan pola 2026 kalau belum ada, ditandai ≈). Ketuk baris bulan buat rincian & lompat ke bulan itu; tiap tahun bisa dilipat.</div>';
  return h;
}
function savingMonthDetail(m) {
  const r = M.cashflowProjection(st.sc, { career: M.careerCase(st.career) }).rows.find((x) => x.month === m);
  if (!r) return;
  const ln = (s, v, neg, cls) => `<div class="row"><span>${s}</span><span class="${cls || (neg ? 'neg' : '')}">${neg ? '−' : ''}${fmtIDR(v)}</span></div>`;
  const grpHd = (g) => `<div class="row"><span style="opacity:.55;font-size:12px;letter-spacing:.02em">${esc(g)}</span><span></span></div>`;
  // breakdown per-line sebuah panel (Needs/Wants/Giving), dikelompokkan per grup — hanya kalau budget nyata ada
  const panelBreak = (panel) => {
    const lines = M.panelLines(m, panel).filter((l) => Number(l.idr));
    if (!lines.length) return `<div class="note" style="margin:4px 2px">Belum ada rincian${r.projected ? ' (perkiraan pola 2026)' : ''}.</div>`;
    const gs = groupBy(lines, (l) => l.grp || 'Lainnya');
    return Object.entries(gs).map(([g, ls]) => grpHd(g) + ls.map((l) => ln('↳ ' + esc(l.label), Number(l.idr), true)).join('')).join('');
  };
  // rincian saving per kantong — Kamar dikecualikan (ada di menu Rencana)
  const sb = M.savingBudget(m).filter((s) => s.name !== M.KAMAR_POCKET && Number(s.value) > 0);
  const savingBreak = sb.length
    ? sb.map((s) => ln('↳ ' + esc(s.name), Number(s.value), true)).join('')
    : `<div class="note" style="margin:4px 2px">Belum ada target kantong bulan ini${r.projected ? ' (perkiraan pola 2026)' : ''}.</div>`;
  const talBreak = (r.talItems && r.talItems.length)
    ? r.talItems.map((x) => ln('↳ ' + esc(x.item), Number(x.amount), true)).join('')
    : `<div class="note" style="margin:4px 2px">Tidak ada cicilan talangan bulan ini.</div>`;
  const cHd = (nm, amt) => `<div class="nm">${nm}<span class="amt">${fmtIDR(amt)}</span></div><div class="pct"></div>`;
  const summary = `<div class="alloc">${ln('Pemasukan' + (r.incomeProjected ? ' (perkiraan)' : ''), r.income)}${r.thr ? ln('· termasuk THR', r.thr) : ''}${r.leaveCut ? ln('· sudah dipotong cuti ke Indonesia', r.leaveCut, true) : ''}
    <div class="sep"></div>${ln('Needs', r.needs, true)}${ln('Wants', r.wants, true)}${ln('Giving', r.giving, true)}${ln('Saving (kantong)', r.saving, true)}${r.talangan ? ln('Talangan', r.talangan, true) : ''}${r.careerCost ? ln('Biaya kuliah (' + esc((r.careerCase || '').toUpperCase()) + ')', r.careerCost, true) : ''}<div class="sep"></div>${ln('<b>Sisa setelah budget</b>', r.net, false, moneyCls(r.net))}</div>`;
  const body = summary
    + `<div class="note" style="margin:8px 2px 2px">Ketuk tiap bagian buat rincian:</div>`
    + collapsible('smd-needs', cHd('Rincian Needs', r.needs), `<div class="alloc">${panelBreak('NEEDS')}</div>`, false)
    + collapsible('smd-wants', cHd('Rincian Wants', r.wants), `<div class="alloc">${panelBreak('WANTS')}</div>`, false)
    + collapsible('smd-giving', cHd('Rincian Giving', r.giving), `<div class="alloc">${panelBreak('GIVING')}</div>`, false)
    + collapsible('smd-save', cHd('Rincian Saving', r.saving), `<div class="alloc">${savingBreak}</div>`, true)
    + collapsible('smd-tal', cHd('Rincian Talangan', r.talangan || 0), `<div class="alloc">${talBreak}</div>`, false);
  openModal({ title: 'Proyeksi ' + cycleLabel(m, true), sub: r.projected ? 'Budget = perkiraan dari pola 2026' : 'Budget siklus ini',
    fields: [{ k: 'i', type: 'info', value: body }] });
  const mel = $('modal');
  mel.querySelectorAll('[data-toggle]').forEach((n) => n.addEventListener('click', () => n.parentElement.classList.toggle('open')));
}
function careerEditS(el, S) {
  const id = st.career, c = M.careerCase(id);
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
