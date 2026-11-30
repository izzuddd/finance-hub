// Domain logic: everything the sheets used to compute with formulas, computed from the tables.
import * as db from './db.js';
import { addMonths, cycleOf, currentCycle, monthsBetween, sum, groupBy, parseDate, todayStr } from './util.js';

// memo: derived values are recomputed only after the data changes
let VER = 0;
const CACHE = new Map();
db.onChange(() => { VER++; CACHE.clear(); });
function memo(key, fn) {
  if (CACHE.has(key)) return CACHE.get(key);
  const v = fn(); CACHE.set(key, v); return v;
}

// ------------------------------------------------------------------ accounts & rates
export const accounts = () => db.all('accounts').filter((a) => a.active !== 0).sort((a, b) => a.order - b.order);
export const accountNames = () => accounts().map((a) => a.name);
export const account = (name) => db.all('accounts').find((a) => a.name === name);
export const isTRY = (name) => memo('try|' + name, () => (account(name)?.currency || (/AKBANK|\(TL\)/i.test(name || '') ? 'TRY' : 'IDR')) === 'TRY');
export const categories = () => db.all('categories').filter((c) => c.active !== 0).sort((a, b) => a.order - b.order);
export const categoryNames = () => categories().map((c) => c.name);
export function categoryGroup(name) {
  const c = db.all('categories').find((x) => x.name === name);
  if (c) return c.group;
  if (!name) return '';
  return name.includes(' - ') ? name.split(' - ')[0] : name;
}

export function rateFor(cycle) { return memo('rate|' + cycle, () => rateFor_(cycle)); }
function rateFor_(cycle) {
  const rows = db.all('rates').filter((r) => r.cycle <= cycle && Number(r.rate) > 0).sort((a, b) => (a.cycle < b.cycle ? 1 : -1));
  return rows.length ? Number(rows[0].rate) : 0;
}
export const hasOwnRate = (cycle) => !!db.all('rates').find((r) => r.cycle === cycle && Number(r.rate) > 0);
export function setRate(cycle, rate) { db.put('rates', { id: cycle, cycle, rate: Number(rate) || 0 }); }
export const TL_BUFFER_LABEL = 'Buffer kurs TL';
export const TL_BACKUP_LABEL = 'Backup TL';
export const TL_BUFFER_GROUP = 'Others';
const isReconLine = (l) => l.label === TL_BUFFER_LABEL || l.label === TL_BACKUP_LABEL;
/** Apply an effective TL→IDR rate to a cycle: revalue every TL budget line at the new rate (idr = tl × rate),
 *  while keeping the cycle's TOTAL rupiah budget unchanged by parking the difference in a Needs/Others
 *  "Buffer kurs TL" line. Returns the figures so the caller can report them. */
export function applyTLRate(cycle, rate) {
  const r = Number(rate) || 0;
  // kalibrasi top-up & buffer kurs saling menggantikan → buang baris Backup TL kalau ada
  const bk = budgetLines(cycle).find((l) => l.label === TL_BACKUP_LABEL);
  if (bk) db.del('budget', bk.id);
  const tlLines = budgetLines(cycle).filter((l) => Number(l.tl) > 0 && !isReconLine(l));
  const oldSum = sum(tlLines, (l) => Number(l.idr) || 0);
  setRate(cycle, r);
  let newSum = 0;
  tlLines.forEach((l) => { const idr = Math.round(Number(l.tl) * r); newSum += idr; if (idr !== Number(l.idr)) db.put('budget', { ...l, idr }); });
  const delta = newSum - oldSum; // extra rupiah the TL lines now cost (negative if cheaper)
  const bufId = 'b-' + cycle + '-tlbuffer';
  const ex = db.get('budget', bufId) || budgetLines(cycle).find((l) => l.panel === 'NEEDS' && (l.grp || '') === TL_BUFFER_GROUP && l.label === TL_BUFFER_LABEL);
  const bufNew = (ex ? Number(ex.idr) || 0 : 0) - delta; // preserve total: buffer absorbs the opposite of the change
  if (Math.abs(bufNew) < 1000) { if (ex) db.del('budget', ex.id); }
  else db.put('budget', { id: ex?.id || bufId, cycle, panel: 'NEEDS', grp: TL_BUFFER_GROUP, label: TL_BUFFER_LABEL, idr: bufNew, tl: 0, paid: 0, timing: ex?.timing || '', payfrom: ex?.payfrom || '', order: ex?.order ?? 900 });
  return { oldSum, newSum, delta, buffer: Math.abs(bufNew) < 1000 ? 0 : bufNew, rate: r };
}
/** Kalibrasi top-up TL: input rupiah & TL yang BENAR-BENAR di-top-up bulan itu. Kurs siklus = rupiah ÷ TL
 *  (rate menyesuaikan top-up nyata). Semua pos TL dinilai ulang dengan kurs ini; selisih antara total top-up
 *  dan nilai pos TL diparkir di baris "Backup TL" (Needs/Others), supaya SELURUH rupiah top-up ikut terhitung
 *  di total budget. Menggantikan baris Buffer kurs TL bila ada. */
export function calibrateTL(cycle, topupIDR, topupTL) {
  const idr = Math.round(Number(topupIDR) || 0);
  const tl = Number(topupTL) || 0;
  const rate = tl > 0 ? idr / tl : 0;
  if (!(rate > 0)) throw new Error('Isi rupiah & TL top-up yang benar');
  setRate(cycle, rate);
  const tlLines = budgetLines(cycle).filter((l) => Number(l.tl) > 0 && !isReconLine(l));
  let newSum = 0;
  tlLines.forEach((l) => { const v = Math.round(Number(l.tl) * rate); newSum += v; if (v !== Number(l.idr)) db.put('budget', { ...l, idr: v }); });
  // kalibrasi menggantikan buffer kurs — buang baris Buffer kurs TL lama bila ada
  const buf = budgetLines(cycle).find((l) => l.label === TL_BUFFER_LABEL);
  if (buf) db.del('budget', buf.id);
  const backup = Math.round(idr - newSum); // sisa top-up yang belum masuk pos TL → Backup TL
  const bkId = 'b-' + cycle + '-tlbackup';
  const ex = db.get('budget', bkId) || budgetLines(cycle).find((l) => l.panel === 'NEEDS' && (l.grp || '') === TL_BUFFER_GROUP && l.label === TL_BACKUP_LABEL);
  if (Math.abs(backup) < 1000) { if (ex) db.del('budget', ex.id); }
  else db.put('budget', { id: ex?.id || bkId, cycle, panel: 'NEEDS', grp: TL_BUFFER_GROUP, label: TL_BACKUP_LABEL, idr: backup, tl: 0, paid: 0, timing: ex?.timing || '', payfrom: ex?.payfrom || '', order: ex?.order ?? 901 });
  db.setSetting('tlTopup|' + cycle, { idr, tl });
  return { rate, newSum, backup: Math.abs(backup) < 1000 ? 0 : backup, idr, tl, budgetTL: sum(tlLines, (l) => Number(l.tl)) };
}
export const tlTopup = (cycle) => db.setting('tlTopup|' + cycle, null);
/** IDR value of a transaction: TRY accounts × the cycle rate (like the sheet's column G). */
export function txIDR(t) {
  if (t.idr !== '' && t.idr != null && !isNaN(Number(t.idr))) return Number(t.idr); // manual IDR override (per-row rate)
  return isTRY(t.account) ? Number(t.amount) * rateFor(t.cycle) : Number(t.amount);
}

// ------------------------------------------------------------------ transactions
export const txOfCycle = (cycle) => memo('tx|' + cycle, () => db.where('transactions', (t) => t.cycle === cycle));
export function txSorted(list) {
  return list.slice().sort((a, b) => (a.date !== b.date ? (a.date < b.date ? 1 : -1) : (b._u || 0) - (a._u || 0)));
}
export function cyclesWithData() { return memo('cycles', cyclesWithData_); }
function cyclesWithData_() {
  const s = new Set(db.all('transactions').map((t) => t.cycle));
  db.all('budget').forEach((b) => s.add(b.cycle));
  return [...s].filter(Boolean).sort();
}
export function saveTx(tx) {
  tx.cycle = cycleOf(tx.date);
  return db.put('transactions', tx);
}
// Auto-record saat Saving/Giving dicentang di Budget → masuk Catat (transaksi, konvensi: dari Bank Jago).
// Saving juga buat catatan kantong (saving_log). Id deterministik → idempotent, hapus saat di-uncheck.
export function recordSaving(cycle, pocket, amount, on) {
  const slug = pocket.replace(/\W+/g, '').toLowerCase();
  const slId = 'sl-bud-' + cycle + '-' + slug, txId = 'tx-sav-' + cycle + '-' + slug;
  if (on) {
    if (!(amount > 0)) return false;
    // tanggal mencentang kalau masih di bulan siklus ini; kalau beda bulan, pakai tgl 15 (biar tak nyasar siklus)
    const date = todayStr().slice(0, 7) === cycle ? todayStr() : cycle + '-15';
    const tr = db.get('pocket_targets', cycle + '|' + pocket) || {};
    const src = tr.payfrom || 'Bank Jago', dest = tr.savedTo || ''; // disimpan ke rekening pilihan (Bank Jago Saver / Bibit) via transfer
    db.put('saving_log', { id: slId, date, desc: 'Setoran ' + pocket, amount, pocket, onBudget: 1, talanganTo: '', note: 'otomatis dari Budget', talangan: '' });
    saveTx({ id: txId, date, desc: pocket, category: 'Saving', amount: -Math.abs(amount), account: src, to: dest, note: 'otomatis dari Budget', link: '' });
    return true;
  }
  if (db.get('saving_log', slId)) db.del('saving_log', slId);
  if (db.get('transactions', txId)) db.del('transactions', txId);
  return true;
}
export function recordGiving(line, on) {
  const txId = 'tx-giv-' + line.id;
  if (on) {
    const acc = line.payfrom || 'Bank Jago';
    const amt = isTRY(acc) ? Number(line.tl) || 0 : Number(line.idr) || 0;
    if (!(amt > 0)) return;
    const date = todayStr().slice(0, 7) === line.cycle ? todayStr() : line.cycle + '-15';
    saveTx({ id: txId, date, desc: line.label, category: 'Giving', amount: -Math.abs(amt), account: acc, to: '', note: 'otomatis dari Budget', link: '' });
  } else if (db.get('transactions', txId)) db.del('transactions', txId);
}
/** Cicilan talangan: dicatat terpisah dari setoran murni kantong — transaksi kategori Saving
 *  (desc "Talangan …") + talangan_pay (kurangi sisa) + saving_log. Rekening ikut setting kantong tujuannya. */
export function recordTalangan(cycle, talId, amount, on) {
  const slId = 'sl-bud-' + cycle + '-tal-' + talId, txId = 'tx-tal-' + cycle + '-' + talId, payId = talId + '|' + cycle;
  if (on) {
    const t = db.get('talangan', talId);
    if (!(amount > 0) || !t) return false;
    const pocket = t.usage || '', tr = db.get('pocket_targets', cycle + '|' + pocket) || {};
    const src = tr.payfrom || 'Bank Jago', dest = tr.savedTo || '';
    const date = todayStr().slice(0, 7) === cycle ? todayStr() : cycle + '-15';
    db.put('saving_log', { id: slId, date, desc: 'Nabung ' + t.item, amount, pocket, onBudget: 1, talanganTo: '', note: 'otomatis dari Budget', talangan: talId });
    db.put('talangan_pay', { id: payId, talangan: talId, cycle, amount });
    saveTx({ id: txId, date, desc: 'Talangan ' + t.item, category: 'Saving', amount: -Math.abs(amount), account: src, to: dest, note: 'otomatis dari Budget', link: '' });
    return true;
  }
  if (db.get('saving_log', slId)) db.del('saving_log', slId);
  if (db.get('talangan_pay', payId)) db.del('talangan_pay', payId);
  if (db.get('transactions', txId)) db.del('transactions', txId);
  return true;
}

// ------------------------------------------------------------------ balances (Cycle setup / Real-time saldo)
export function initialBalance(cycle, acc) {
  const r = db.get('balances', cycle + '|' + acc);
  return r ? Number(r.initial) || 0 : null;
}
export function balanceMovement(cycle, acc) {
  let m = 0;
  const rate = rateFor(cycle);
  for (const t of txOfCycle(cycle)) {
    const amt = Number(t.amount) || 0;
    // A row with both `account` and `to` is a transfer: move |amt| from `account` to `to`,
    // regardless of the stored sign. Most transfers store a negative amount; a few legacy/
    // imported rows store it positive (e.g. a refund landing in Bank Jago Saver), which used
    // to make the destination LOSE money instead of gaining it.
    if (t.account && t.to) {
      const native = Math.abs(amt); // stored in the SOURCE account's currency
      if (t.account === acc) m -= native;
      if (t.to === acc) {
        // Cross-currency transfer (e.g. Rp → ₺ AKBANK top-up): credit the destination in ITS OWN
        // currency, converted at the cycle rate, so the money is conserved in IDR terms. Without
        // this, Rp 5.000.000 into AKBANK was booked as ₺5.000.000 (≈ Rp 1,8 M at the rate).
        const srcTRY = isTRY(t.account), dstTRY = isTRY(t.to);
        let credit = native;
        if (srcTRY && !dstTRY) credit = native * rate;              // ₺ → Rp
        else if (!srcTRY && dstTRY) credit = rate ? native / rate : 0; // Rp → ₺
        m += credit;
      }
    } else {
      if (t.account === acc) m += amt;
      if (t.to === acc) m -= amt;
    }
  }
  return m;
}
/** Real-time balance (native currency) of an account in a cycle. Falls back to the previous cycle's end
 *  as the opening balance when the initial balance was not filled in. */
export function balanceOf(cycle, acc, depth = 0) { return memo('bal|' + cycle + '|' + acc, () => balanceOf_(cycle, acc, depth)); }
function balanceOf_(cycle, acc, depth) {
  let init = initialBalance(cycle, acc);
  if (init == null) init = depth < 36 && cycle > '2000-01' && cyclesWithData().some((c) => c < cycle) ? balanceOf(addMonths(cycle, -1), acc, depth + 1) : 0;
  return init + balanceMovement(cycle, acc);
}
export function accountsNow(cycle = currentCycle()) {
  const rate = rateFor(cycle);
  return accounts().map((a) => {
    const v = balanceOf(cycle, a.name);
    return { ...a, value: v, idr: a.currency === 'TRY' ? v * rate : v };
  });
}
export function totals(cycle = currentCycle()) {
  const list = accountsNow(cycle);
  const total = sum(list.filter((a) => a.kind !== 'investment'), (a) => a.idr);
  const usable = sum(list.filter((a) => a.usable !== 0 && a.kind !== 'investment'), (a) => a.idr);
  return { total, usable, list };
}

// ------------------------------------------------------------------ spending per cycle (the Stats sheet)
const GROUP_ORDER = ['Needs', 'Wants', 'Invest', 'Giving', 'Saving', 'Loan', 'Income', 'Pulkam', 'Transfer'];
export function cycleSummary(cycle) { return memo('sum|' + cycle, () => cycleSummary_(cycle)); }
function cycleSummary_(cycle) {
  const byCat = {}, byGroup = {};
  for (const t of txOfCycle(cycle)) {
    if (!t.category) continue;
    const v = txIDR(t);
    byCat[t.category] = (byCat[t.category] || 0) + v;
    const g = categoryGroup(t.category);
    byGroup[g] = (byGroup[g] || 0) + v;
  }
  const g = (k) => byGroup[k] || 0;
  const totalExpenses = g('Needs') + g('Wants') + g('Giving') + g('Saving') + g('Loan');
  const income = g('Income');
  return { cycle, byCat, byGroup, needs: -g('Needs'), wants: -g('Wants'), giving: -g('Giving'), saving: -g('Saving'),
    loan: g('Loan'), invest: -g('Invest'), income, totalExpenses: -totalExpenses, surplus: totalExpenses + income };
}
export function subsOf(cycle, group) {
  const s = cycleSummary(cycle);
  return categories().filter((c) => c.group === group).map((c) => ({ name: c.name, spent: -(s.byCat[c.name] || 0) }));
}

// ------------------------------------------------------------------ budget
export const budgetLines = (cycle) => db.where('budget', (b) => b.cycle === cycle).sort((a, b) => (a.panel === b.panel ? a.order - b.order : a.panel < b.panel ? -1 : 1));
export const panelLines = (cycle, panel) => budgetLines(cycle).filter((b) => b.panel === panel).sort((a, b) => a.order - b.order);
export const panelTotal = (cycle, panel) => sum(panelLines(cycle, panel), (b) => b.idr);
export const incomeLines = (cycle) => db.where('income', (i) => i.cycle === cycle).sort((a, b) => (a.id < b.id ? -1 : 1));
export function incomeTotal(cycle) { return sum(incomeLines(cycle), (i) => i.amount); }
export function incomeLeg(cycle, leg) { return sum(incomeLines(cycle).filter((i) => i.leg === leg), (i) => i.amount); }

export const pocketsList = () => db.all('pockets').filter((p) => p.active !== 0).sort((a, b) => a.order - b.order);
export function pocketTarget(cycle, pocket) { const r = db.get('pocket_targets', cycle + '|' + pocket); return r ? Number(r.target) || 0 : 0; }
/** On-budget saving deposited in a calendar month (the SAVING sheet's ACTUAL column). */
export function pocketMonthActual(cycle, pocket) {
  let v = 0;
  for (const l of db.all('saving_log')) {
    if (!l.onBudget || String(l.date).slice(0, 7) !== cycle) continue;
    if (l.pocket === pocket) v += Number(l.amount) || 0;
    if (l.talanganTo === pocket) v -= Number(l.amount) || 0;
  }
  return v;
}
export function savingBudget(cycle) {
  const anyDeposit = db.all('saving_log').some((l) => Number(l.onBudget) && String(l.date).slice(0, 7) === cycle);
  return pocketsList().map((p) => {
    const tr = db.get('pocket_targets', cycle + '|' + p.name) || {};
    // instalments attributable to THIS cycle (recorded payment, else planned) — so a just-paid 1-month
    // talangan still shows its amount in the cycle it was paid instead of Rp 0.
    const tal = talanganAll().filter((t) => t.usage === p.name).map((t) => ({ ...t, perMonth: talanganInstalment(t, cycle) })).filter((t) => t.perMonth > 0);
    const actual = pocketMonthActual(cycle, p.name);
    // like the sheet's SAVING panel: once deposits are logged for the cycle, the budget = actual deposits
    const value = anyDeposit ? actual : Number(tr.target) || 0;
    return { pocket: p, name: p.name, value, deposited: anyDeposit, target: Number(tr.target) || 0, actual, paid: tr.paid ? 1 : 0, timing: tr.timing || '', payfrom: tr.payfrom || '',
      talangan: tal, talTotal: sum(tal, (t) => t.perMonth) };
  });
}
export function componentBudgets(cycle) {
  const sb = savingBudget(cycle);
  return { needs: panelTotal(cycle, 'NEEDS'), wants: panelTotal(cycle, 'WANTS'), giving: panelTotal(cycle, 'GIVING'),
    saving: sum(sb, (s) => s.value) };
}
/** Copy budget lines, income lines and pocket targets of one cycle into another (next cycle / year rollover). */
export function copyBudget(from, to, { overwrite = false } = {}) {
  if (!overwrite && budgetLines(to).length) return 0;
  if (overwrite) budgetLines(to).forEach((b) => db.del('budget', b.id));
  const rows = budgetLines(from).map((b) => ({ ...b, id: 'b-' + to + '-' + b.id.split('-').pop() + '-' + Math.random().toString(36).slice(2, 6), cycle: to, paid: 0, _u: undefined, _d: undefined }));
  db.putMany('budget', rows);
  if (!incomeLines(to).length) db.putMany('income', incomeLines(from).map((i) => ({ ...i, id: 'inc-' + to + '-' + i.id.split('-').pop(), cycle: to, source: 'copy' })));
  pocketsList().forEach((p) => {
    if (!db.get('pocket_targets', to + '|' + p.name)) {
      const src = db.get('pocket_targets', from + '|' + p.name) || {};
      db.put('pocket_targets', { id: to + '|' + p.name, cycle: to, pocket: p.name, target: Number(src.target) || 0, paid: 0, timing: src.timing || '', payfrom: src.payfrom || '' });
    }
  });
  return rows.length;
}

// ------------------------------------------------------------------ TL rate recommendation & TL plan
export function rateRecommendation(cycle) {
  let idrOut = 0, tlIn = 0;
  for (const t of txOfCycle(cycle)) {
    if (!/top ?up tl/i.test(t.desc) || /admin/i.test(t.desc)) continue;
    if (!isTRY(t.account) && Number(t.amount) < 0) idrOut += Math.abs(Number(t.amount));
    if (isTRY(t.account) && Number(t.amount) > 0) tlIn += Number(t.amount);
  }
  return { idrOut, tlIn, recommended: tlIn > 0 ? Math.round((idrOut / tlIn) * 100) / 100 : 0 };
}

// ------------------------------------------------------------------ savings, talangan, loans, core assets
export function talanganAll() { return memo('tal', talanganAll_); }
function talanganAll_() {
  const pays = groupBy(db.all('talangan_pay'), (p) => p.talangan);
  return db.all('talangan').sort((a, b) => (a.order || 0) - (b.order || 0)).map((t) => {
    const ps = pays[t.id] || [];
    const paid = sum(ps, (p) => p.amount);
    const harga = Number(t.harga) || 0, dur = Number(t.duration) || 0;
    const sisa = harga - paid;
    const left = Math.max(dur - ps.length, 0);
    const perMonth = left > 0 ? sisa / left : 0;
    const doneIn = t.start ? addMonths(String(t.start).slice(0, 7), Math.max(dur - 1, 0)) : '';
    return { ...t, done: !!Number(t.done), payments: ps, paidTotal: paid, sisa, perMonth, monthsLeft: left, doneIn, collected: paid };
  });
}
export const talanganOpen = () => talanganAll().filter((t) => !t.done);
// A talangan is only "due" (payable) from its start month onward — a future-dated one
// must not appear as payable in earlier cycles' Setoran bulanan / Budget.
export const talanganDue = (t, cycle) => !t.start || cycle >= String(t.start).slice(0, 7);
/** How much a talangan contributes in ONE specific cycle: the payment recorded that cycle if any,
 *  otherwise its planned instalment when that cycle is a scheduled (unpaid) billing month, else 0.
 *  Using this instead of the forward residual `perMonth` keeps a fully-paid instalment visible in the
 *  cycle it was paid (e.g. a 1-month talangan) instead of collapsing to 0 once monthsLeft hits 0. */
export function talanganInstalment(t, cycle) {
  const pay = t.payments.find((p) => p.cycle === cycle);
  // Show a recorded payment in its cycle — but a CLOSED (done) talangan must not bill a FUTURE cycle
  // (that'd be a stale/orphan pay entry left over from before it was closed/restructured).
  if (pay && !(t.done && cycle > currentCycle())) return Number(pay.amount) || 0;
  if (t.done || t.sisa <= 0.5 || t.monthsLeft <= 0 || !talanganDue(t, cycle)) return 0;
  const now = currentCycle();
  const paidCycles = new Set(t.payments.map((p) => p.cycle));
  let m = t.start ? String(t.start).slice(0, 7) : cycle, left = t.monthsLeft;
  for (let guard = 0; left > 0 && guard < 240; guard++, m = addMonths(m, 1)) {
    if (paidCycles.has(m)) continue;       // already paid → doesn't bill again
    if (m < now) continue;                 // unpaid months in the past don't move the plan
    if (m < cycle) { left--; continue; }   // earlier instalments are used up before this cycle
    if (m > cycle) break;                  // this cycle is not a billing month
    return t.perMonth;                      // m === cycle → scheduled instalment
  }
  return 0;
}
export function pockets() {
  const log = db.all('saving_log');
  const open = talanganOpen();
  const year = currentCycle().slice(0, 4);
  return pocketsList().map((p) => {
    let actual = 0;
    for (const l of log) {
      if (l.pocket === p.name) actual += Number(l.amount) || 0;
      if (l.talanganTo === p.name) actual -= Number(l.amount) || 0;
    }
    const tal = open.filter((t) => t.usage === p.name);
    const borrowed = sum(tal, (t) => t.collected);
    const targetYear = sum(db.where('pocket_targets', (x) => x.pocket === p.name && x.cycle.startsWith(year)), (x) => x.target);
    const monthlyTarget = pocketTarget(currentCycle(), p.name);
    const calOri = Number(p.calOri) || 0;
    const ori = calOri ? calOri - borrowed : actual - borrowed;
    return { ...p, actual, borrowed, ori, talangan: tal, targetYear, monthlyTarget };
  });
}
export function savingLogSorted() { return db.all('saving_log').sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)); }

export function loans() {
  const list = db.all('loans').sort((a, b) => (a.date < b.date ? 1 : -1));
  const outstanding = sum(list.filter((l) => !Number(l.paid)), (l) => l.amount);
  const diary = txSorted(db.where('transactions', (t) => t.category === 'Loan'));
  return { list, outstanding, diary, diaryNet: sum(diary, (t) => txIDR(t)) };
}
export function gold() {
  const rows = db.all('gold').sort((a, b) => (a.date < b.date ? -1 : 1)).map((g) => ({ ...g, total: (Number(g.antam) || 0) + (Number(g.ubs) || 0) + (Number(g.galeri) || 0) }));
  const base = rows[0] ? rows[0].total : 0;
  rows.forEach((g) => { g.untung = g.total - base; g.ret = base ? g.untung / base : 0; });
  const sdb = db.setting('sdb', { keyFee: 750000, annualFee: 200000, ppnPct: 11, years: 1 });
  const annualWithPpn = sdb.annualFee * (1 + sdb.ppnPct / 100);
  const sdbTotal = (sdb.keyFee || 0) + annualWithPpn * (sdb.years || 0);
  const latest = rows[rows.length - 1] || null;
  return { rows, latest, sdb: { ...sdb, annualWithPpn, total: sdbTotal }, gross: latest ? latest.total : 0, net: (latest ? latest.total : 0) - sdbTotal };
}
export function installments(asset) {
  const rows = db.where('installments', (i) => !asset || i.asset === asset).sort((a, b) => (a.date < b.date ? -1 : 1));
  return { rows, paid: sum(rows.filter((r) => Number(r.paid)), (r) => r.value), unpaid: sum(rows.filter((r) => !Number(r.paid)), (r) => r.value) };
}

// ------------------------------------------------------------------ payroll simulator (INCOME_SIMUL model)
export function terLookup(table, gross) {
  let rate = 0;
  for (const [lo, r] of table) { if (gross >= lo) rate = r; else break; }
  return rate;
}
export function simulatePayroll(P, ter, inp) {
  const div = P.unpaidDivisor || 21;
  const maAdj = P.ma * Math.max(30 - (inp.outDays || 0), 0) / 30;
  const la = P.usdPerDay * (inp.usdRate || P.usdRate) * Math.max((inp.workDays || 0) - (inp.absent || 0) - (inp.unpaid || 0), 0);
  const allowance = maAdj + la + P.pa;
  const basic = P.basicBase;
  const unpaidCut = basic / div * (inp.unpaid || 0);
  let taxAllow = 0, rate = 0, gross = 0;
  for (let i = 0; i < 25; i++) {
    gross = basic + allowance + taxAllow + (inp.overtime || 0) + P.jkk - unpaidCut;
    rate = terLookup(ter, gross);
    taxAllow = rate < 1 ? allowance * rate / (1 - rate) : 0;
  }
  const pph = rate * gross;
  const deductions = pph + P.jht * basic + P.jp + P.health + P.jkk;
  const takeHome = gross - deductions;
  return { ma: maAdj, la, pa: P.pa, mid: allowance, basic, ter: rate, gross, pph, deductions, takeHome, end: takeHome - allowance };
}

// ------------------------------------------------------------------ insight
export function insight() {
  const cur = currentCycle();
  const cycles = cyclesWithData();
  const months = cycles.map((c) => {
    const s = cycleSummary(c);
    const b = componentBudgets(c);
    const plan = incomeTotal(c);
    return { cycle: c, isFuture: c > cur, needsSpent: s.needs, needsBudget: b.needs, wantsSpent: s.wants, wantsBudget: b.wants,
      saving: s.saving, giving: s.giving, income: plan > 0 ? plan : s.income, incomeActual: s.income, incomePlan: plan,
      expenses: s.totalExpenses, surplus: (plan > 0 ? plan : s.income) - s.totalExpenses };
  });
  const pk = pockets();
  const ef = pk.find((p) => /emergency/i.test(p.name));
  const tal = talanganOpen();
  return { cur, months, pockets: pk, ef, efJmo: ef ? Number(ef.calJmo) || 0 : 0,
    talanganOutstanding: sum(tal, (t) => t.sisa), talanganCount: tal.length, loans: loans(), gold: gold(), tanah: installments('Tanah') };
}
export function investigate(cycle) {
  const s = cycleSummary(cycle);
  const cur = currentCycle();
  const others = cyclesWithData().filter((c) => c !== cycle && c <= cur && cycleSummary(c).totalExpenses > 0);
  const oSums = others.map(cycleSummary);
  const cats = categories().filter((c) => !['Income', 'Transfer'].includes(c.group)).map((c) => {
    const spent = -(s.byCat[c.name] || 0);
    const avg = oSums.length ? sum(oSums, (o) => -(o.byCat[c.name] || 0)) / oSums.length : 0;
    return { name: c.name, group: c.group, spent, avg, delta: spent - avg };
  }).filter((c) => c.spent !== 0 || c.avg !== 0).sort((a, b) => b.spent - a.spent);
  const driver = cats.reduce((d, c) => (!d || c.delta > d.delta ? c : d), null);
  const topTx = txOfCycle(cycle).map((t) => ({ ...t, idr: txIDR(t) })).filter((t) => t.idr < 0 && t.category && t.category !== 'Transfer')
    .sort((a, b) => a.idr - b.idr).slice(0, 10);
  const inc = incomeTotal(cycle) || s.income;
  return { cycle, income: inc, expenses: s.totalExpenses, gap: inc - s.totalExpenses, categories: cats, driver, topTx, compared: others.length };
}

// ------------------------------------------------------------------ events (trips, hampers, …)
export const events = () => db.all('events').sort((a, b) => (a.start < b.start ? 1 : -1));
export function eventData(id) {
  const ev = db.get('events', id);
  if (!ev) return null;
  const items = db.where('event_items', (x) => x.event === id).sort((a, b) => a.order - b.order);
  const agenda = db.where('event_agenda', (x) => x.event === id).sort((a, b) => a.order - b.order);
  const gear = db.where('event_gear', (x) => x.event === id).sort((a, b) => a.order - b.order);
  const spend = db.where('event_spend', (x) => x.event === id).sort((a, b) => (a.date < b.date ? 1 : -1));
  const planned = items.length ? sum(items, (x) => x.price) : Number(ev.budget) || 0;
  const available = (Number(ev.budget) || 0) - planned;
  // food/jajan budget = SUMIF(category = "FOOD"): only items whose category is exactly FOOD
  // (not "budget − other items", which also counted leftover room from unbooked non-food items)
  const foodBudget = sum(items.filter((x) => String(x.category || '').trim().toUpperCase() === 'FOOD'), (x) => Number(x.price) || 0);
  const spent = sum(spend, (x) => x.amount);
  const days = agenda.filter((a) => a.day);
  const daysLeft = days.filter((a) => !Number(a.checked)).length;
  return { ev, items, agenda, gear, spend, planned, available, foodBudget, spent, days, perDay: (foodBudget - spent) / Math.max(daysLeft, 1) };
}

// ------------------------------------------------------------------ long-range plan / forecast
// Lebaran (Idul Fitri) dates → the payroll cycle in which THR & Lebaran giving land.
const LEBARAN = { 2026: '2026-03-20', 2027: '2027-03-10', 2028: '2028-02-27', 2029: '2029-02-15', 2030: '2030-02-05', 2031: '2031-01-25' };
// ------------------------------------------------------------------ cuti ke Indonesia → potongan gaji
// The office follows the Turkish holiday calendar (May 2026 had 16 working days). While in Indonesia:
//  * meal allowance (MA) is prorated by the days outside Turkey (÷30),
//  * the USD lunch allowance isn't paid for absent working days.
// From the Jul–Aug 2026 mudik (28 Jul → 13 Aug: payroll shows 11 absent, 15 days out): the departure
// and return days don't count, and the cut lands in the NEXT payroll cycle (paid on the 15th).
const TR_FIXED = ['01-01', '04-23', '05-01', '05-19', '07-15', '08-30', '10-29'];
const KURBAN = { 2026: '2026-05-27', 2027: '2027-05-16', 2028: '2028-05-05', 2029: '2029-04-24', 2030: '2030-04-13', 2031: '2031-04-02' };
const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const plusDays = (s, n) => { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + n); return isoDay(d); };
const inRange = (s, from, days) => from && s >= from && s <= plusDays(from, days - 1);
/** Turkish public holiday (approx. ±1 day for the bayrams: Ramazan 3 days, Kurban 4 days). */
export function trHoliday(s) {
  const y = Number(s.slice(0, 4));
  return TR_FIXED.includes(s.slice(5)) || inRange(s, LEBARAN[y], 3) || inRange(s, KURBAN[y], 4);
}
export const isLeaveTrip = (ev) => ev && ev.kind === 'trip' && (Number(ev.leave) === 1 || ((ev.leave === '' || ev.leave == null) && /^ev-cuti-/.test(ev.id)));
/** Days that count for payroll, per payroll cycle that pays them: { cycle: { absent, outDays, trips } }. */
export function leaveDaysByCycle() {
  return memo('leaveDays', () => {
    const out = {};
    for (const ev of db.all('events').filter(isLeaveTrip)) {
      if (!ev.start || !ev.end || ev.end <= ev.start) continue;
      for (let d = plusDays(ev.start, 1); d < ev.end; d = plusDays(d, 1)) {
        const c = addMonths(cycleOf(d), 1);
        const o = (out[c] = out[c] || { absent: 0, outDays: 0, trips: [] });
        o.outDays++;
        const wd = new Date(d + 'T00:00:00').getDay();
        if (wd !== 0 && wd !== 6 && !trHoliday(d)) o.absent++;
        if (!o.trips.includes(ev.name)) o.trips.push(ev.name);
      }
    }
    return out;
  });
}
/** Take-home lost in a payroll cycle because of leave in Indonesia (MA prorata + lunch), incl. TER gross-up effect. */
export function leaveCut(cycle) {
  const L = leaveDaysByCycle()[cycle];
  if (!L) return null;
  const P = db.setting('incomeSim', {});
  if (!P.ma && !P.usdPerDay) return null;
  const ter = db.setting('terTable', []);
  const base = simulatePayroll(P, ter, { workDays: 21, absent: 0, outDays: 0, usdRate: P.usdRate });
  const less = simulatePayroll(P, ter, { workDays: 21, absent: Math.min(L.absent, 21), outDays: Math.min(L.outDays, 30), usdRate: P.usdRate });
  return { ...L, cut: Math.max(0, base.takeHome - less.takeHome), maCut: base.ma - less.ma, lunchCut: base.la - less.la };
}
export const lebaranCycle = (y) => (LEBARAN[y] ? cycleOf(LEBARAN[y]) : y + '-02');
export const lebaranDate = (y) => LEBARAN[y] || '';

export function ruleAmount(r, month) {
  if (Number(r.active) === 0) return 0;
  if (r.start && month < r.start) return 0;
  if (r.end && month > r.end) return 0;
  const years = Math.max(Number(month.slice(0, 4)) - Number((r.start || month).slice(0, 4)), 0);
  const growth = Math.pow(1 + (Number(r.growth) || 0) / 100 * (r.growthPart === '' || r.growthPart == null ? 1 : Number(r.growthPart)), years);
  const amt = (Number(r.amount) || 0) * growth;
  switch (r.freq) {
    case 'monthly': return amt;
    case 'spread': return amt / 12;
    case 'yearly': return month.slice(5) === (r.start || month).slice(5) ? amt : 0;
    case 'lebaran': return lebaranCycle(Number(month.slice(0, 4))) === month ? amt : 0;
    case 'once': return month === r.start ? amt : 0;
    default: return amt;
  }
}
/** Remaining talangan instalments per month from the talangan table (open items only). */
export function talanganSchedule(from, to) {
  const out = {};
  const now = currentCycle();
  for (const t of talanganOpen()) {
    if (t.sisa <= 0 || t.monthsLeft <= 0) continue;
    const paidCycles = new Set(t.payments.map((p) => p.cycle));
    let m = t.start ? String(t.start).slice(0, 7) : from;
    let left = t.monthsLeft;
    for (let guard = 0; left > 0 && guard < 240; guard++, m = addMonths(m, 1)) {
      if (paidCycles.has(m)) continue;
      if (m < now) continue; // unpaid months in the past don't move the plan
      if (m < from) { left--; continue; } // instalments due before the asked window are used up there
      if (m > to) break;
      out[m] = out[m] || [];
      out[m].push({ item: t.item, amount: t.perMonth });
      left--;
    }
  }
  return out;
}
/** Opsi 3 (added later): rows without their own opt3 value follow opt2. */
export const inOpt3 = (x) => (x.opt3 === '' || x.opt3 == null ? Number(x.opt2) : Number(x.opt3));
export function projectCost(it, contPct) { return (Number(it.qty) || 0) * (Number(it.price) || 0) * (1 + (Number(it.cont) ? (Number(contPct) || 0) / 100 : 0)); }
export function projectSummary(projectId, option) {
  const p = db.get('projects', projectId);
  if (!p) return null;
  const items = db.where('project_items', (x) => x.project === projectId && (option === 3 ? inOpt3(x) : option === 2 ? Number(x.opt2) : Number(x.opt1)));
  const c = (x) => projectCost(x, p.contPct);
  const s1 = items.filter((x) => String(x.stage) === '1'), s2 = items.filter((x) => String(x.stage) !== '1');
  const byMonth = {};
  s1.forEach((x) => { const m = x.month || p.stage1End; byMonth[m] = (byMonth[m] || 0) + c(x); });
  return { project: p, items, stage1: sum(s1, c), stage2: sum(s2, c), material1: sum(s1.filter((x) => x.kind === 'material'), c),
    upah1: sum(s1.filter((x) => x.kind === 'upah'), c), byMonth, realized: sum(items, (x) => x.realized) };
}
/**
 * Planning Kamar Tinggede — ONE source of truth with the Budget: each month's free cash is
 *   income (assumed salary, THR, minus leave cuts) − Needs/Wants/Giving − saving targets − talangan
 * (the month's own budget, else the typical budget). That cash pays stage 1 as the RAB schedules it;
 * when it runs short the family loan covers the gap up to `loanMax`; beyond that the work simply waits
 * (stage 1 stretches) — no gold is sold. The loan is repaid `repayAmount` per month (the number of months
 * follows from it), or else in `loanMonths` equal parts, starting the
 * month after stage 1 is fully paid (or `loanRepayStart` if later). Stage 2 only when `stage2On` = 1.
 */
export function forecast(scenarioId, { from = currentCycle(), to } = {}) {
  to = to || [db.setting('planHorizon', '2030-12'), '2030-12'].sort().pop();
  return memo('fc|' + scenarioId + '|' + from + '|' + to, () => {
    const sc = db.get('scenarios', scenarioId);
    const prj = db.all('projects')[0];
    const opt = Number(sc?.projectOption) || 1;
    const ps = prj ? projectSummary(prj.id, opt) : null;
    const base = baseCashflow(scenarioId, from, to);
    const cap = prj && Number(prj.loanMax) > 0 ? Number(prj.loanMax) : Infinity;
    // Budget-based: total uang yang masuk ke kamar (uang sendiri + pinjaman) dibatasi `budgetCap`.
    // Pekerjaan RAB di atas pagu tidak dibayar sekarang — jadi "cicil santai" (deferred), tanpa tenggat.
    const budgetCap = prj && Number(prj.budgetCap) > 0 ? Number(prj.budgetCap) : Infinity;
    // Cross-kantong: setelah uang sendiri & pinjaman keluarga, sisa ditutup dari saldo kantong lain
    // (mis. Wifey's Specialist) sampai `crossMax`, biar tahap 1 selesai tepat waktu. Kantong itu terisi
    // lagi dari setoran rutinnya — jadi tidak menambah beban arus kas bulanan.
    const crossMax = prj && Number(prj.crossMax) > 0 ? Number(prj.crossMax) : 0;
    const crossPocket = prj?.crossPocket || '';
    const crossRepayStart = prj?.crossRepayStart || '2027-03'; // cross-kantong dicicil balik mulai abis Lebaran
    const crossRepayMonths = Number(prj?.crossRepayMonths) || 12;
    const n = Number(prj?.loanMonths) || 24;
    const perMonth = Number(prj?.repayAmount) || 0; // fixed instalment, e.g. 4.166.667/bln
    const markup = 1 + (Number(prj?.loanMarkupPct) || 0) / 100;
    const stage2On = prj ? Number(prj.stage2On) === 1 : false;
    const lastCost = ps ? Object.keys(ps.byMonth).sort().pop() || from : from;
    // modal awal (mis. hasil jual emas lewat Tante Muli): masuk sekali, bukan pinjaman, tidak dicicil
    const seed = Number(prj?.seedAmount) || 0, seedMonth = seed ? [String(prj.seedMonth || from), from].sort().pop() : '';
    let due = ps ? -Math.min(Number(ps.realized) || 0, ps.stage1) : 0; // already paid items reduce what's left
    let bal = 0, loan = 0, loanLeft = 0, repayEach = 0, repayStart = '', repayEnd = '', done = '', rem2 = stage2On && ps ? ps.stage2 : 0, stage2Done = '', ownFunds = 0, cum = 0, deferred = 0, crossUsed = 0, crossLeft = 0, crossRepayEach = 0, crossRepayEnd = '';
    const fixedStart = prj?.loanRepayStart || '';
    const r0seed = (m) => (seed && m === seedMonth ? seed : 0);
    const rows = base.map((b) => {
      const r = { ...b, cost1: 0, draw: 0, repay: 0, pay2: 0, seed: r0seed(b.month) };
      if (ps) due += (ps.byMonth[r.month] || 0) + (r.month === from ? sum(Object.entries(ps.byMonth).filter(([m]) => m < from), ([, v]) => v) : 0);
      bal += r.net + r.seed;
      // a fixed start month (e.g. Apr 2027) begins repaying even while stage 1 is still being built
      if (fixedStart && !repayStart && r.month >= fixedStart && loanLeft > 0.5) { repayStart = r.month; repayEach = perMonth || loanLeft / n; }
      if (repayStart && r.month >= repayStart && loanLeft > 0.5) { r.repay = Math.min(repayEach, loanLeft); loanLeft -= r.repay; bal -= r.repay; repayEnd = r.month; }
      // cross-kantong dikembalikan ke kantong asal (mis. Spesialis), dicicil mulai abis Lebaran
      if (r.month >= crossRepayStart && crossLeft > 0.5) { r.crossRepay = Math.min(crossRepayEach, crossLeft); crossLeft -= r.crossRepay; bal -= r.crossRepay; crossRepayEnd = r.month; }
      if (due > 0.5) {
        const room = Math.max(0, budgetCap - ownFunds - loan - crossUsed); // sisa pagu total kamar
        const spendable = Math.min(due, room);
        // uang sendiri bulan ini = sisa budget, TAPI dibatasi target kantong "Kamar Tinggede" di Budget bila di-set (>0).
        // Jadi laju bangun bisa diatur dinamis dari Budget → Saving → Kamar Tinggede; sisanya ditutup pinjaman/cross.
        const kt = db.get('pocket_targets', r.month + '|' + KAMAR_POCKET);
        const ownCap = kt && Number(kt.target) > 0 ? Number(kt.target) : Infinity;
        const own = Math.max(0, Math.min(spendable, ownCap, bal));
        bal -= own; due -= own; ownFunds += own;
        let rest = spendable - own;
        const draw = rest > 0.5 ? Math.min(rest, Math.max(0, cap - loan)) : 0;
        loan += draw; due -= draw; loanLeft += draw * markup; rest -= draw;
        // sisa ditutup dari saldo kantong lain (cross-kantong), bukan dari arus kas bulanan
        const cross = rest > 0.5 ? Math.min(rest, Math.max(0, crossMax - crossUsed)) : 0;
        crossUsed += cross; due -= cross;
        r.cost1 = own + draw + cross; r.draw = draw; r.cross = cross;
      }
      const capReached = budgetCap < Infinity && ownFunds + loan >= budgetCap - 0.5;
      if (!done && r.month >= lastCost && (due <= 0.5 || capReached)) {
        done = r.month; deferred = Math.max(0, due); due = 0; // sisa RAB di atas pagu = cicil santai, tanpa tenggat
        if (!fixedStart) { repayStart = addMonths(done, 1); repayEach = perMonth || loanLeft / n; }
        if (crossUsed > 0.5) { crossLeft = crossUsed; crossRepayEach = crossUsed / crossRepayMonths; } // cross-kantong mulai dicicil balik
      }
      if (done && rem2 > 0.5 && r.month > done) { r.pay2 = Math.max(0, Math.min(bal, rem2)); rem2 -= r.pay2; bal -= r.pay2; if (rem2 <= 0.5) stage2Done = r.month; }
      r.balance = bal; r.loanLeft = Math.max(loanLeft, 0); r.rem1 = Math.max(due, 0); r.rem2 = done ? rem2 : r.rem1;
      cum += r.net; r.cumNet = cum;
      return r;
    });
    const firstOwn = rows.find((r) => r.cost1 - r.draw > 0.5);
    const repayMonths = repayEach ? Math.ceil(loan * markup / repayEach - 1e-9) : n;
    return { scenario: sc, project: ps, rows, option: opt, loanTotal: loan, loanCap: cap, budgetCap, deferred, crossUsed, crossPocket,
      crossRepayEach, crossRepayStart: crossUsed > 0.5 ? crossRepayStart : '', crossRepayEnd, crossRepayMonths,
      seed, seedMonth, seedNote: prj?.seedNote || '',
      familyLoan: loan, firstOwnMonth: firstOwn ? firstOwn.month : '', repayEach, repayStart: repayStart || prj?.loanRepayStart || '', repayEnd, loanMonths: repayMonths,
      stage1End: done || '', stage1Done: done, stage1Waiting: !done, stage2On, stage2Done, ownFunds, leaveCutTotal: sum(rows, (r) => r.leaveCut || 0),
      minBalance: Math.min(...rows.map((r) => r.balance)) };
  });
}

// ------------------------------------------------------------------ typical budget & cash-flow projection
// Future cycles that have no budget of their own are projected from the latest budget you set up
// (2026 pattern): recurring lines only (one-offs that appear in a single cycle are left out), the
// latest saving targets, income from the plan's salary assumptions (raise each January, THR in the
// Lebaran cycle) minus the leave-in-Indonesia cut, plus the Lebaran extras from the plan.
export const activeScenario = () => { const main = db.get('scenarios', db.setting('mainScenario', '')); return main && Number(main.active) !== 0 ? main : db.all('scenarios').find((s) => Number(s.active) !== 0) || null; };
const lineKey = (l) => l.panel + '|' + (l.grp || '') + '|' + l.label;
export function templateCycle(cycle) {
  return memo('tplc|' + cycle, () => [...new Set(db.all('budget').map((b) => b.cycle))].filter((c) => c <= cycle).sort().pop() || '');
}
export function typicalBudget(cycle) {
  return memo('typ|' + cycle, () => {
    const src = templateCycle(cycle);
    const recent = [...new Set(db.all('budget').map((b) => b.cycle))].filter((c) => c <= src).sort().slice(-12);
    const seen = {};
    db.all('budget').filter((b) => recent.includes(b.cycle)).forEach((b) => { (seen[lineKey(b)] = seen[lineKey(b)] || new Set()).add(b.cycle); });
    const lines = src ? budgetLines(src).filter((l) => (seen[lineKey(l)]?.size || 0) >= 2 || recent.length < 2)
      .map((l) => ({ panel: l.panel, grp: l.grp || '', label: l.label, idr: Number(l.idr) || 0, tl: Number(l.tl) || 0, timing: l.timing || '', payfrom: l.payfrom || '', order: l.order })) : [];
    const sc = activeScenario();
    if (sc) db.where('plan_rules', (r) => r.scenario === sc.id && r.freq === 'lebaran' && r.group !== 'income').forEach((r) => {
      const v = ruleAmount(r, cycle);
      if (v) lines.push({ panel: 'GIVING', grp: '', label: r.label, idr: Math.round(v), tl: 0, timing: '', payfrom: '', order: 999, extra: true });
    });
    const tsrc = [...new Set(db.all('pocket_targets').map((t) => t.cycle))].filter((c) => c <= cycle).sort().pop() || '';
    // per pocket: its own latest target up to this cycle (a one-off change for one pocket, e.g. a THR top-up,
    // must not reset the other pockets)
    const byPocket = {};
    db.all('pocket_targets').forEach((t) => { if (t.cycle <= cycle && (!byPocket[t.pocket] || t.cycle > byPocket[t.pocket].cycle)) byPocket[t.pocket] = t; });
    const targets = pocketsList().map((p) => { const t = byPocket[p.name] || {};
      return { pocket: p.name, target: Number(t.target) || 0, timing: t.timing || '', payfrom: t.payfrom || '' }; });
    const panel = (k) => sum(lines.filter((l) => l.panel === k), (l) => l.idr);
    return { src, tsrc, lines, targets, needs: panel('NEEDS'), wants: panel('WANTS'), giving: panel('GIVING'), saving: sum(targets, (t) => t.target) };
  });
}
export function projectedIncome(cycle) {
  return memo('pinc|' + cycle, () => {
    const P = db.setting('incomeSim', {});
    const sim = P.basicBase ? simulatePayroll(P, db.setting('terTable', []), { workDays: 21, usdRate: P.usdRate }) : null;
    const sc = activeScenario();
    const rules = sc ? db.where('plan_rules', (r) => r.scenario === sc.id && r.group === 'income') : [];
    let salary = sum(rules.filter((r) => r.freq !== 'lebaran'), (r) => ruleAmount(r, cycle));
    const thr = sum(rules.filter((r) => r.freq === 'lebaran'), (r) => ruleAmount(r, cycle));
    if (!salary && sim) salary = sim.takeHome;
    const lc = leaveCut(cycle);
    const cut = lc ? lc.cut : 0;
    const mid0 = sim ? Math.min(sim.mid, salary) : salary / 2;
    return { mid: Math.round(mid0 - cut), end: Math.round(salary - mid0), thr: Math.round(thr), leaveCut: Math.round(cut), leave: lc, total: Math.round(salary - cut + thr) };
  });
}
/** Write the typical budget (+ projected income lines & saving targets) into an empty cycle. */
export function applyTypical(cycle) {
  if (budgetLines(cycle).length) return 0;
  const T = typicalBudget(cycle);
  db.putMany('budget', T.lines.map((l, i) => ({ id: 'b-' + cycle + '-t' + i + '-' + Math.random().toString(36).slice(2, 6), cycle, panel: l.panel, grp: l.grp, label: l.label,
    idr: l.idr, tl: l.tl, paid: 0, timing: l.timing, payfrom: l.payfrom, order: l.order ?? i })));
  T.targets.forEach((t) => { if (!db.get('pocket_targets', cycle + '|' + t.pocket)) db.put('pocket_targets', { id: cycle + '|' + t.pocket, cycle, pocket: t.pocket, target: t.target, paid: 0, timing: t.timing, payfrom: t.payfrom }); });
  if (!incomeLines(cycle).length) {
    const I = projectedIncome(cycle);
    const inc = [['mid', 'MA + PA (gaji mid)' + (I.leaveCut ? ' − potongan cuti' : ''), I.mid], ['end', 'Payroll minus pajak (gaji end)', I.end], ['thr', 'THR', I.thr]].filter(([, , v]) => v);
    db.putMany('income', inc.map(([leg, label, amount]) => ({ id: 'inc-' + cycle + '-' + leg, cycle, leg, label, amount, source: 'sim' })));
  }
  return T.lines.length;
}
// ------------------------------------------------------------------ pockets: one goal = one pocket
export const KAMAR_POCKET = 'Kamar Tinggede';
export const POCKET_ROLE = {
  'Emergency Fund': ['Dana darurat', 'Sudah penuh — tidak disetor lagi. Hanya untuk darurat sungguhan. Talangan lama tetap dicicil kembali ke sini sampai lunas.'],
  Travelling: ['Liburan', 'Mudik Lebaran 50 jt + libur tengah tahun 30 jt = 80 jt/th → 7 jt/bln (6,67 + bantalan, karena Lebaran maju ±11 hari tiap tahun). Okt 2026–Jan 2027 tetap 4,57 jt selama talangan lama masih berat. Semua tiket & biaya trip dari sini, tidak perlu talangan.'],
  'Ikamet & Dokumen': ['Ikamet istri', '10 jt/th → 833 rb/bln. Ikamet, visa, apostille, denklik.'],
  PhD: ['Kuliah', 'Biaya PhD, tetap 1,33 jt/bln.'],
  "Wifey's Specialist": ['Spesialis istri', 'Tetap 2,5 jt/bln.'],
  House: ['Aset (emas & tanah)', 'Tidak disetor lagi (tanah lunas Des 2026). Emas tidak dijual.'],
  'Kamar Tinggede': ['Bangun kamar', 'Sisa budget tiap bulan masuk sini sampai tahap 1 lunas, lalu untuk cicilan ke Tante Muli.'],
  Wishlist: ['Keinginan', 'Diisi setelah kamar & pinjaman beres.'],
};
/** What the room plan takes from this cycle's budget: stage-1 money of our own + family-loan instalment. */
export function kamarPlanFor(cycle) {
  const sc = activeScenario();
  if (!sc || cycle < currentCycle()) return null;
  const F = forecast(sc.id);
  const r = F.rows.find((x) => x.month === cycle);
  if (!r) return null;
  const own = Math.max(0, (r.cost1 || 0) - (r.draw || 0) - (r.cross || 0));
  return { own, draw: r.draw || 0, cross: r.cross || 0, repay: r.repay || 0, total: own + (r.repay || 0), done: F.stage1Done, lender: F.project?.project.lender || 'keluarga' };
}
const kamarValue = (c) => (savingBudget(c).find((s) => s.name === KAMAR_POCKET)?.value || 0);

/** Free cash per month = income − budget (Needs/Wants/Giving/Saving) − talangan; own budget if set, else typical. */
export function baseCashflow(scenarioId, from, to) {
  return memo('base|' + scenarioId + '|' + from + '|' + to, () => {
    const tal = talanganSchedule(from, to);
    const rows = [];
    for (let c = from; c <= to; c = addMonths(c, 1)) {
      const own = budgetLines(c).length > 0;
      const T = typicalBudget(c);
      const hasInc = incomeLines(c).length > 0;
      const I = projectedIncome(c);
      const cb = own ? componentBudgets(c) : null;
      const hasTargets = pocketsList().some((p) => db.get('pocket_targets', c + '|' + p.name));
      const r = {
        month: c, projected: !own, incomeProjected: !hasInc,
        income: hasInc ? incomeTotal(c) : I.total, thr: hasInc ? incomeLeg(c, 'thr') : I.thr, leaveCut: hasInc ? 0 : I.leaveCut,
        needs: own ? cb.needs : T.needs, wants: own ? cb.wants : T.wants, giving: own ? cb.giving : T.giving,
        saving: own ? cb.saving - kamarValue(c) : hasTargets ? componentBudgets(c).saving - kamarValue(c) : T.saving - (T.targets.find((t) => t.pocket === KAMAR_POCKET)?.target || 0),
        talangan: sum(tal[c] || [], (x) => x.amount), talItems: tal[c] || [],
      };
      r.out = r.needs + r.wants + r.giving + r.saving;
      r.budget = r.out;
      r.net = r.income - r.out - r.talangan;
      r.lines = [
        { r: { label: 'Pemasukan' + (r.incomeProjected ? ' (perkiraan)' : ''), group: 'income' }, v: r.income },
        ...(r.leaveCut ? [{ r: { label: 'sudah dipotong cuti ke Indonesia', group: 'income' }, v: -r.leaveCut }] : []),
        { r: { label: 'Needs', group: 'needs' }, v: r.needs }, { r: { label: 'Wants', group: 'wants' }, v: r.wants },
        { r: { label: 'Giving', group: 'giving' }, v: r.giving }, { r: { label: 'Saving (kantong)', group: 'saving' }, v: r.saving },
      ];
      rows.push(r);
    }
    return rows;
  });
}
// ------------------------------------------------------------------ career roadmap "what-if" cases
// Fallback paths if the Turkey work/PhD stops (kimlik habis Jul 2027). From a transition month each case
// replaces the projected Turkey income with its own income + extra cost (e.g. UKT); the rest of the plan
// (budget, kamar, trips) stays, so the projection shows whether that path is still affordable.
// Numbers are editable assumptions, not fixed figures — edit per case in the Proyeksi cashflow view.
const CAREER_CASES = [
  { id: 'turki', title: 'Lanjut di Turki (sekarang)', trans: '', income: 0, thr: 0, cost: 0, growth: 0, note: 'Baseline: pemasukan proyeksi seperti sekarang (±40 jt/bln; gaji pokok + tunjangan MA/PA/lunch Turki, naik tiap Januari), tanpa perubahan. Pulang Des 2027.' },
  { id: '2a', title: 'TAID Bandung + transfer S3 ke ITB', trans: '2027-12', income: 15645600, thr: 15645600, cost: 3500000, growth: 6.5, note: 'Pindah ke TAID Bandung → terima gaji pokok ±15,6 jt/bln (tunjangan MA/PA/lunch Turki tidak berlaku lagi); THR 1× gaji pokok; naik ±6,5%/th. UKT ITB bayar sendiri ±Rp 21 jt/smt (±3,5 jt/bln). Sesuaikan bila beda.' },
  { id: '2b', title: 'TAID Bandung + drop S3', trans: '2027-12', income: 15645600, thr: 15645600, cost: 0, growth: 6.5, note: 'Gaji pokok TAID Bandung ±15,6 jt/bln + THR, naik ±6,5%/th, tanpa biaya kuliah (lepas S3). Sesuaikan bila beda.' },
  { id: '3a', title: 'Keluar TAID + S3 LPDP ITB (DN)', trans: '2027-12', income: 4500000, thr: 0, cost: 0, growth: 0, note: 'No-work; dana hidup LPDP dalam negeri ±Rp 4–4,5 jt/bln (termasuk tunjangan keluarga doktor), UKT ditanggung penuh; ikatan ~8 th. Nominal pemerintah (default tanpa kenaikan). Approx — sesuaikan.' },
  { id: '3c', title: 'Keluar TAID + S3 non-LPDP ITB', trans: '2027-12', income: 4000000, thr: 0, cost: 2000000, growth: 5, note: 'Parsial: RA/TA atau Beasiswa Unggulan ±Rp 4 jt/bln (naik ±5%/th), sebagian UKT sendiri (±2 jt/bln). Approx — sesuaikan.' },
  { id: '3d', title: 'Keluar TAID + S3 LPDP luar negeri', trans: '2027-12', income: 22000000, thr: 0, cost: 0, growth: 0, note: 'No-work; dana hidup LPDP LN ±$1.300–1.500/bln (±Rp 22 jt), UKT + tiket ditanggung; LDM. Nominal pemerintah (default tanpa kenaikan). Approx — sesuaikan per negara.' },
  { id: '3e', title: 'Pindah kerja', trans: '2027-12', income: 15645600, thr: 15645600, cost: 0, growth: 6.5, note: 'Default = setara gaji pokok ±15,6 jt/bln + THR, naik ±6,5%/th; S3 fleksibel. Ganti dengan tawaran gaji kantor baru.' },
];
export function careerCases() {
  const stored = db.setting('careerCases', null);
  return Array.isArray(stored) && stored.length ? stored : CAREER_CASES;
}
export const careerCase = (id) => careerCases().find((c) => c.id === id) || null;
export function saveCareerCase(id, patch) {
  db.setSetting('careerCases', careerCases().map((c) => (c.id === id ? { ...c, ...patch } : c)));
}
/** A career case's income for one specific cycle (yearly raise compounded from the transition year; THR only in the Lebaran cycle).
 *  Returns null when the case has no transition month or the cycle is before it (so it doesn't touch current real cycles). */
export function careerIncomeFor(id, cycle) {
  const c = careerCase(id);
  if (!c || !c.trans || cycle < c.trans) return null;
  const g = Math.pow(1 + (Number(c.growth) || 0) / 100, Math.max(0, Number(cycle.slice(0, 4)) - Number(c.trans.slice(0, 4))));
  const income = Math.round((Number(c.income) || 0) * g);
  const thr = lebaranCycle(Number(cycle.slice(0, 4))) === cycle ? Math.round((Number(c.thr) || 0) * g) : 0;
  return { id, title: c.title, trans: c.trans, income, thr, cost: Math.round(Number(c.cost) || 0), growth: Number(c.growth) || 0, total: income + thr };
}
/** Write a career case's income into a cycle's Pemasukan (replacing its income lines). Returns the applied figures, or null if the case doesn't apply to this cycle. */
export function applyCareerIncome(id, cycle) {
  const ci = careerIncomeFor(id, cycle);
  if (!ci) return null;
  incomeLines(cycle).forEach((i) => db.del('income', i.id));
  const lines = [{ leg: 'mid', label: 'Gaji — ' + ci.title, amount: ci.income }];
  if (ci.thr) lines.push({ leg: 'thr', label: 'THR — ' + ci.title, amount: ci.thr });
  db.putMany('income', lines.map((l, idx) => ({ id: 'inc-' + cycle + '-sc' + idx, cycle, leg: l.leg, label: l.label, amount: l.amount, source: 'scenario', career: id })));
  return ci;
}
/** True when this cycle's Pemasukan is currently a career-scenario override. */
export const incomeIsScenario = (cycle) => incomeLines(cycle).some((i) => i.source === 'scenario');

/** Budget → Proyeksi cashflow: the base cash flow plus what the room project takes (stage 1 own money, loan repayments). */
export function cashflowProjection(scenarioId, { from = currentCycle(), to = '2030-12', career = null } = {}) {
  return memo('cf|' + scenarioId + '|' + from + '|' + to + '|' + (career?.id || ''), () => {
    const F = scenarioId ? forecast(scenarioId, { from, to }) : null;
    const rows = (F ? F.rows : baseCashflow(scenarioId, from, to)).map((b) => {
      const r = { ...b, kamarOwn: Math.max(0, (b.cost1 || 0) - (b.draw || 0) - (b.cross || 0)), repay: b.repay || 0, crossRepay: b.crossRepay || 0 };
      // career what-if: from the transition month, swap Turkey income for the case's income (+ THR) and extra cost (UKT)
      if (career && career.trans && r.month >= career.trans) {
        // yearly raise, compounding each January from the transition year (like the base projection)
        const g = Math.pow(1 + (Number(career.growth) || 0) / 100, Math.max(0, Number(r.month.slice(0, 4)) - Number(career.trans.slice(0, 4))));
        const thr = lebaranCycle(Number(r.month.slice(0, 4))) === r.month ? Math.round((Number(career.thr) || 0) * g) : 0;
        r.careerCase = career.id; r.careerCost = Math.round(Number(career.cost) || 0);
        r.income = Math.round((Number(career.income) || 0) * g) + thr; r.thr = thr; r.leaveCut = 0;
        r.net = r.income - r.out - r.talangan - r.careerCost;
      }
      r.afterKamar = r.net + (b.seed || 0) - r.kamarOwn - r.repay - (b.pay2 || 0) - (b.crossRepay || 0);
      return r;
    });
    let cum = 0; rows.forEach((r) => { cum += r.afterKamar; r.cum = cum; });
    return { rows, scenario: F?.scenario || null, forecast: F, career };
  });
}
// Flights are booked 3–4 months ahead, so a trip doesn't take its money in the month it starts:
//  * plan items with an order date take their price in that month (ones ordered on/before today are
//    assumed paid and already out of the pocket balance);
//  * if a trip has no dated TIKET item yet, tickets are estimated at TICKET_SHARE of the budget,
//    bought TICKET_LEAD months before departure;
//  * the rest of the budget is spent in the month of departure.
export const TICKET_SHARE = 0.4, TICKET_LEAD = 4;
export function tripSpending(e, from = currentCycle()) {
  const budget = Number(e.budget) || 0;
  if (!budget || !e.start) return [];
  const items = db.where('event_items', (x) => x.event === e.id && x.orderDate && Number(x.price) > 0);
  const out = [];
  let dated = 0;
  const today = todayStr();
  // ordered on/before today = already paid (and already out of the pocket balance); later = paid that month
  items.forEach((x) => { dated += Number(x.price); if (x.orderDate > today) out.push({ month: [cycleOf(x.orderDate), from].sort().pop(), amount: Number(x.price), what: x.item, ev: e }); });
  const go = cycleOf(e.start);
  if (!items.some((x) => /^TIKET$/i.test(String(x.category).trim()))) {
    const tix = Math.max(0, Math.min(budget - dated, budget * TICKET_SHARE));
    const c = [addMonths(go, -TICKET_LEAD), from].sort().pop();
    if (tix > 0) { out.push({ month: c, amount: tix, what: 'Tiket (perkiraan, ' + TICKET_LEAD + ' bln sebelum)', ev: e, estimate: true }); dated += tix; }
  }
  const rest = Math.max(0, budget - dated);
  if (rest > 0 && go >= from) out.push({ month: go, amount: rest, what: 'Selama trip', ev: e });
  return out;
}
/** Feasibility of a wishlist/"potensial" trip vs free cash (afterKamar), measured once the room loan eases. */
export function tripFeasibility(ev) {
  return memo('feas|' + ev.id, () => {
    const budget = Number(ev.budget) || 0;
    const sc = activeScenario();
    const rows = sc ? cashflowProjection(sc.id).rows : [];
    const F = sc ? forecast(sc.id) : null;
    const loanFree = F ? ([...F.rows].reverse().find((r) => r.repay > 0.5)?.month || '') : '';
    const after = loanFree ? addMonths(loanFree, 1) : currentCycle();
    const win = rows.filter((r) => r.month >= after).slice(0, 12);
    const base = win.length ? win : rows.filter((r) => r.month >= currentCycle()).slice(0, 12);
    const pace = base.length ? sum(base, (r) => Math.max(0, r.afterKamar)) / base.length : 0;
    const months = budget > 0 ? (pace > 0 ? Math.ceil(budget / pace) : Infinity) : 0;
    const verdict = !budget ? 'budget?' : pace <= 0 ? 'berat' : months <= 8 ? 'ringan' : months <= 20 ? 'sedang' : 'berat';
    return { budget, pace, months, readyFrom: after, loanFreeMonth: loanFree, verdict };
  });
}
/** A pocket's projected balance: today's balance + monthly target − trip spending (tickets ahead, the rest at departure). */
export function pocketPlan(name, { from = currentCycle(), to = '2030-12', trips = true } = {}) {
  return memo('pp|' + name + '|' + from + '|' + to, () => {
    const p = pockets().find((x) => x.name === name);
    let bal = p ? Number(p.actual) || 0 : 0;
    const start = bal;
    const out = {};
    if (trips) db.all('events').filter((e) => e.kind === 'trip' && Number(e.budget) > 0 && e.start && cycleOf(e.start) >= from)
      .forEach((e) => tripSpending(e, from).forEach((s) => { (out[s.month] = out[s.month] || []).push(s); }));
    const rows = [];
    for (let c = from; c <= to; c = addMonths(c, 1)) {
      const t = db.get('pocket_targets', c + '|' + name);
      const T = typicalBudget(c).targets.find((x) => x.pocket === name);
      const dep = c === from ? 0 : t ? Number(t.target) || 0 : T ? T.target : 0;
      const spends = out[c] || [];
      const spend = sum(spends, (x) => x.amount);
      bal += dep - spend;
      rows.push({ month: c, dep, spend, spends, trips: [...new Set(spends.map((x) => x.ev))], balance: bal });
    }
    const low = rows.reduce((m, r) => (!m || r.balance < m.balance ? r : m), null);
    return { name, start, rows, low };
  });
}

// ------------------------------------------------------------------ kos / kontrakan (tanah 6×30 m, Vatu Gusu, Palu)
// Every number below is an editable ASSUMPTION (Rencana → Kos Palu → ✎), not a quote: check rents with local
// listings, building rules (KDB/GSB) with the PBG office and the hazard zone (ZRB) before committing.
export const KOS_DEFAULT = {
  lebar: 6, panjang: 30, kdb: 60, gsbDepan: 5, lantai: 2, koridor: 1.2, kamarLebar: 3, unitKontrakanM2: 34,
  biayaM2: 3500000, strukturPlus: 15, perabotKos: 3000000, utilitas: 25000000, perizinan: 15000000, kontinjensi: 10,
  sewaKos: 800000, sewaKontrakan: 1300000, okupansiKos: 85, okupansiKontrakan: 90, opexKos: 15, opexKontrakan: 8,
  tipe: 'kos', tabungMulai: '',
};
export const kosSettings = () => ({ ...KOS_DEFAULT, ...db.setting('kosPlan', {}) });
export function kosPlan(K = kosSettings()) {
  const luas = K.lebar * K.panjang;
  // footprint: limited by KDB and by front setback + 2 m open space at the back
  const panjangBangun = Math.max(0, Math.min(K.panjang - K.gsbDepan - 2, (luas * K.kdb / 100) / K.lebar));
  const tapak = panjangBangun * K.lebar;
  const perLantaiKos = Math.floor(panjangBangun / K.kamarLebar); // rooms along a side corridor
  const kosUnits = perLantaiKos * K.lantai - (K.lantai > 1 ? 1 : 0); // one room slot for the stairs
  const perLantaiKtr = Math.floor(tapak / K.unitKontrakanM2);
  const ktrUnits = Math.max(0, perLantaiKtr * K.lantai - (K.lantai > 1 ? 1 : 0));
  const gfa = tapak * K.lantai;
  const cap = (units, furnish) => (gfa * K.biayaM2 + units * furnish + K.utilitas + K.perizinan) * (1 + K.kontinjensi / 100);
  const fin = (units, rent, occ, opex, capex) => {
    const gross = units * rent * 12 * occ / 100, net = gross * (1 - opex / 100);
    return { units, rent, gross, net, perMonth: net / 12, yieldPct: capex ? net / capex * 100 : 0, payback: net ? capex / net : 0, capex };
  };
  const kos = fin(kosUnits, K.sewaKos, K.okupansiKos, K.opexKos, cap(kosUnits, K.perabotKos));
  const ktr = fin(ktrUnits, K.sewaKontrakan, K.okupansiKontrakan, K.opexKontrakan, cap(ktrUnits, 0));
  // phase 1: ground floor only, but structure (foundation/columns) already sized for the upper floor
  const u1 = K.tipe === 'kos' ? perLantaiKos - (K.lantai > 1 ? 1 : 0) : Math.max(0, perLantaiKtr - (K.lantai > 1 ? 1 : 0));
  const fase1Capex = (tapak * K.biayaM2 * (1 + K.strukturPlus / 100) + u1 * (K.tipe === 'kos' ? K.perabotKos : 0) + K.utilitas + K.perizinan) * (1 + K.kontinjensi / 100);
  const pick = K.tipe === 'kos' ? kos : ktr;
  const fase1 = fin(u1, pick.rent, K.tipe === 'kos' ? K.okupansiKos : K.okupansiKontrakan, K.tipe === 'kos' ? K.opexKos : K.opexKontrakan, fase1Capex);
  return { K, luas, panjangBangun, tapak, gfa, perLantaiKos, perLantaiKtr, kos, ktr, pick, fase1 };
}
/** When can the kos be funded? Saving everything left after the budget, kamar & Tante Muli (Budget → Proyeksi cashflow), extrapolated after 2030 at the 2030 pace. */
export function kosFunding(target, { start } = {}) {
  const sc = activeScenario();
  const rows = sc ? cashflowProjection(sc.id).rows : [];
  const F = sc ? forecast(sc.id) : null;
  const lastRepay = F ? [...F.rows].reverse().find((r) => r.repay > 0.5) : null;
  // the cash flow already pays Tante Muli's instalments, so saving for the kos can start right after stage 1
  const from = start || (F?.stage1Done ? addMonths(F.stage1Done, 1) : currentCycle());
  let cum = 0, hit = '';
  const path = [];
  rows.filter((r) => r.month >= from).forEach((r) => { cum += Math.max(0, r.afterKamar); path.push({ month: r.month, cum }); if (!hit && cum >= target) hit = r.month; });
  const tail = rows.slice(-12);
  const pace = tail.length ? sum(tail, (r) => Math.max(0, r.afterKamar)) / tail.length : 0;
  let m = rows.length ? rows[rows.length - 1].month : currentCycle();
  for (let i = 0; !hit && pace > 0 && i < 180; i++) { m = addMonths(m, 1); cum += pace; path.push({ month: m, cum, extrapolated: true }); if (cum >= target) hit = m; }
  return { from, hit, pace, path, loanFree: lastRepay ? addMonths(lastRepay.month, 1) : '' };
}

// RINGKASAN tab for the spreadsheet (plain values)
export function summaryTable() {
  const head = [['Siklus', 'Mulai', 'Pemasukan (budget)', 'Pemasukan (tercatat)', 'Needs', 'Wants', 'Giving', 'Saving', 'Loan', 'Total pengeluaran', 'Surplus', 'Budget Needs', 'Budget Wants', 'Kurs TL']];
  const rows = cyclesWithData().map((c) => {
    const s = cycleSummary(c); const b = componentBudgets(c);
    return [c, c + '-15', incomeTotal(c), Math.round(s.income), Math.round(s.needs), Math.round(s.wants), Math.round(s.giving), Math.round(s.saving),
      Math.round(s.loan), Math.round(s.totalExpenses), Math.round((incomeTotal(c) || s.income) - s.totalExpenses), b.needs, b.wants, rateFor(c)];
  });
  return head.concat(rows, [[''], ['Ditulis ulang otomatis oleh app pada ' + new Date().toLocaleString('id-ID')]]);
}
export { todayStr, parseDate };
