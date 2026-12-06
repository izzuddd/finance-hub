// Trips & events (mudik, liburan, hampers Lebaran…): plan items, agenda, gear, daily spending.
import * as db from '../db.js';
import * as M from '../model.js';
import { esc, fmtIDR, fmtTL, todayStr, uid, parseAmount, weekday, fmtShort, sum, cycleLabel, currentCycle } from '../util.js';
import { $, toast, openModal, tile, tiles, card, row, seg, bindSeg, moneyCls, empty, collapsible } from '../ui.js';

const st = { ev: null, sub: 'plan', pick: false, open: { tCal: true }, calMode: 'month', calMonth: '', calYear: 0, calDay: '', calAll: true,
  tl: (() => { try { return localStorage.getItem('tripTL') === '1'; } catch { return false; } })() }; // TL conversion toggle, per device
// one colour per item category, used by the category totals and the calendar marks
export const CAT_COLOR = { TIKET: '#2f6fed', HOTEL: '#7c5cff', TRANSPORT: '#e8873b', FOOD: '#189a5c', OLEH2: '#e0699b', GIFT: '#d64545', OTHER: '#8a94a6' };
const SPEND_CATS = ['FOOD', 'TRANSPORT', 'TIKET', 'HOTEL', 'OLEH2', 'GIFT', 'OTHER'];
const catColor = (c) => CAT_COLOR[String(c || 'OTHER').toUpperCase()] || CAT_COLOR.OTHER;
// trip items are paid from the Travelling pocket (saving domain), never from the daily budget
const CATS = [['TIKET', 'TIKET — pesawat/kereta pulang-pergi'], ['TRANSPORT', 'TRANSPORT — lokal selama trip'], ['HOTEL', 'HOTEL'], ['FOOD', 'FOOD'], ['OLEH2', 'OLEH2'], ['GIFT', 'GIFT'], ['OTHER', 'OTHER']];

export function render(el, S) {
  const evs = M.events();
  st.ev = st.ev && db.get('events', st.ev) ? st.ev : defaultEvent(evs)?.id;
  // left column: new-trip button + trip picker (dropdown) + potential trips
  const leftH = `<button class="btn small newev" id="newEv">+ Trip / acara baru</button>` + picker(evs) + potentialView(evs);
  if (!st.ev) { el.innerHTML = leftH + empty('Belum ada trip / acara'); bindTrip(el, S, null); return; }
  const D = M.eventData(st.ev);
  const isTrip = D.ev.kind === 'trip';
  // right column: the selected trip's tabs + their content
  let rightH = seg('tSeg', isTrip ? [['plan', 'Rencana'], ['agenda', 'Timeline'], ['gear', 'Perlengkapan Trip'], ['jajan', 'Log Jajan']] : [['plan', 'Daftar']], isTrip ? st.sub : 'plan');
  const sub = isTrip ? st.sub : 'plan';
  if (sub === 'plan') rightH += planView(D);
  if (sub === 'agenda') rightH += calendarView(D) + agendaView(D);
  if (sub === 'gear') rightH += gearView(D);
  if (sub === 'jajan') rightH += jajanView(D);
  el.innerHTML = `<div class="wide-cols trip-split"><div class="pane pane-left">${leftH}</div><div class="pane pane-right">${rightH}</div></div>`;
  bindTrip(el, S, D);
}
function bindTrip(el, S, D) {
  const nv = $('newEv'); if (nv) nv.onclick = () => editEvent(null);
  const tt = $('tTL'); if (tt) tt.onchange = () => { st.tl = tt.checked; try { localStorage.setItem('tripTL', st.tl ? '1' : '0'); } catch { /* storage off */ } render(el, S); };
  el.querySelectorAll('[data-ev]').forEach((b) => b.addEventListener('click', () => { st.ev = b.dataset.ev; st.pick = false; render(el, S); }));
  const et = $('evToggle'); if (et) et.onclick = () => { st.pick = !st.pick; render(el, S); };
  el.querySelectorAll('[data-evdel]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); if (deleteEvent(b.dataset.evdel)) { st.pick = true; render(el, S); } }));
  bindSeg(el, 'tSeg', (k) => { st.sub = k; render(el, S); });
  el.querySelectorAll('[data-toggle]').forEach((n) => n.addEventListener('click', () => { const id = n.dataset.toggle; st.open[id] = !st.open[id]; n.parentElement.classList.toggle('open', st.open[id]); }));
  el.querySelectorAll('[data-calmode]').forEach((b) => b.addEventListener('click', () => { st.calMode = b.dataset.calmode; render(el, S); }));
  el.querySelectorAll('[data-calnav]').forEach((b) => b.addEventListener('click', () => { calNav(Number(b.dataset.calnav)); render(el, S); }));
  el.querySelectorAll('[data-calmonth]').forEach((b) => b.addEventListener('click', () => { st.calMonth = b.dataset.calmonth; st.calMode = 'month'; render(el, S); }));
  el.querySelectorAll('[data-calday]').forEach((b) => b.addEventListener('click', () => { st.calDay = b.dataset.calday; st.calMonth = st.calDay.slice(0, 7); st.calMode = 'day'; render(el, S); }));
  const on = (sel, fn) => el.querySelectorAll(sel).forEach((n) => n.addEventListener('click', (e) => { e.stopPropagation(); fn(n.dataset); }));
  on('[data-evedit]', (d) => editEvent(d.evedit));
  on('[data-item]', (d) => editItem(d.item, D));
  on('[data-mv]', (d) => move('event_items', d.mv, Number(d.dir), D.items));
  on('[data-ag]', (d) => editAgenda(d.ag, D));
  on('[data-gr]', (d) => editGear(d.gr, D));
  on('[data-sp]', (d) => editSpend(d.sp));
  on('#addItem', () => editItem(null, D));
  on('#addAg', () => editAgenda(null, D));
  on('#addGr', () => editGear(null, D));
  el.querySelectorAll('[data-agchk]').forEach((n) => n.addEventListener('change', () => { const r = db.get('event_agenda', n.dataset.agchk); db.put('event_agenda', { ...r, checked: n.checked ? 1 : 0 }); }));
  el.querySelectorAll('[data-grchk]').forEach((n) => n.addEventListener('change', () => { const r = db.get('event_gear', n.dataset.grchk); db.put('event_gear', { ...r, checked: n.checked ? 1 : 0 }); }));
  const add = $('jAdd');
  if (add && D) {
    const info = () => { $('jInfo').innerHTML = dayInfo(D, $('jDay').value); };
    $('jDay').addEventListener('change', info); info();
    add.onclick = () => {
      const item = $('jItem').value.trim(), amt = parseAmount($('jAmt').value);
      if (!item || !amt) return toast('Isi apa & jumlah');
      db.put('event_spend', { id: uid('es-'), event: st.ev, date: $('jDay').value || todayStr(), item, amount: amt, note: $('jNote').value.trim(), category: $('jCat').value });
      toast('Ditambahkan ✓');
    };
  }
}

// Vertical, grouped list of every trip / event: the current one on top, tap to open the full list.
const fmtD = (s) => (s ? new Date(s + 'T00:00:00').toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const nDays = (a, b) => Math.round((new Date(b + 'T00:00:00') - new Date(a + 'T00:00:00')) / 864e5);
function evMeta(e) {
  const t = todayStr();
  const range = e.start ? fmtD(e.start) + (e.end && e.end !== e.start ? ' – ' + fmtD(e.end) : '') : 'tanpa tanggal';
  const len = e.start && e.end ? ` · ${nDays(e.start, e.end) + 1} hari` : '';
  let when = '';
  if (e.start && e.start > t) when = `dalam ${nDays(t, e.start)} hari`;
  else if (e.start && (!e.end || e.end >= t)) when = 'sedang berjalan';
  const badges = (M.isLeaveTrip(e) ? '<span class="badge">cuti</span>' : '') + (e.kind === 'gift' ? '<span class="badge">hadiah</span>' : '') + (Number(e.potential) ? '<span class="badge">potensial</span>' : '');
  return { range: range + len, when, badges };
}
// open on what matters now: the trip in progress, else the next one, else the latest past one (never a wishlist item)
function defaultEvent(evs) {
  const t = todayStr();
  const real = evs.filter((e) => !Number(e.potential));
  return real.find((e) => e.start && e.start <= t && (!e.end || e.end >= t)) ||
    real.filter((e) => e.start && e.start > t).sort((a, b) => (a.start < b.start ? -1 : 1))[0] || real[0] || evs[0];
}
function picker(evs) {
  const t = todayStr();
  const cur = evs.find((e) => e.id === st.ev);
  const real = evs.filter((e) => !Number(e.potential));
  const groups = [
    ['Sedang berjalan', real.filter((e) => e.start && e.start <= t && (!e.end || e.end >= t))],
    ['Akan datang', real.filter((e) => e.start && e.start > t).sort((a, b) => (a.start < b.start ? -1 : 1))],
    ['Selesai', real.filter((e) => e.end && e.end < t)],
    ['Tanpa tanggal', real.filter((e) => !e.start)],
    ['💡 Potensial / wishlist', evs.filter((e) => Number(e.potential) === 1).sort((a, b) => (a.start < b.start ? -1 : 1))],
  ].filter(([, list]) => list.length);
  const item = (e) => { const m = evMeta(e);
    return `<div class="evrow ${e.id === st.ev ? 'active' : ''}"><button class="evsel" data-ev="${e.id}"><span class="t">${esc(e.name)} ${m.badges}</span><span class="m">${esc(m.range)}${m.when ? ' · <b>' + m.when + '</b>' : ''}${Number(e.budget) ? ' · ' + fmtIDR(e.budget) : ''}</span></button>
      <button class="evdel evedit" data-evedit="${e.id}" aria-label="Edit ${esc(e.name)}" title="Edit judul & detail">✎</button>
      <button class="evdel" data-evdel="${e.id}" aria-label="Hapus ${esc(e.name)}" title="Hapus">🗑</button></div>`; };
  const m = cur ? evMeta(cur) : null;
  return `<div class="evpick ${st.pick || !cur ? 'open' : ''}">
    <button class="evcur" id="evToggle" aria-expanded="${st.pick || !cur}"><span><span class="t">${cur ? esc(cur.name) + ' ' + m.badges : 'Pilih trip / acara'}</span>${cur ? `<span class="m">${esc(m.range)}${m.when ? ' · ' + m.when : ''}</span>` : ''}</span><span class="cnt">${evs.length} ▾</span></button>
    <div class="evlist">${groups.map(([g, list]) => `<div class="grp">${g} · ${list.length}</div>` + list.map(item).join('')).join('')}</div></div>`;
}
// Potensial / wishlist trips: shown in their own section with a feasibility read against current free cash.
function potentialView(evs) {
  const pot = evs.filter((e) => Number(e.potential) === 1).sort((a, b) => (String(a.start) < String(b.start) ? -1 : 1));
  if (!pot.length) return '';
  const LBL = { ringan: '🟢 ringan', sedang: '🟡 sedang', berat: '🔴 berat', 'budget?': 'isi budget' };
  const body = pot.map((e) => {
    const f = M.tripFeasibility(e);
    const months = Number.isFinite(f.months) ? f.months : null;
    const plan = f.budget ? `<div class="m">Nabung ${fmtShort(f.budget / 12)}/bln (12 bln) atau ${fmtShort(f.budget / 24)}/bln (24 bln)</div>
      <div class="m">Sisa gaji bebas ±${fmtShort(f.pace)}/bln${f.loanFreeMonth ? ' (setelah pinjaman kamar lunas, ' + cycleLabel(f.readyFrom, true) + ')' : ''}${months ? ' → cukup fokus ~' + months + ' bln' : f.pace <= 0 ? ' → belum ada sisa' : ''}</div>` : '';
    return `<div class="evrow pot ${e.id === st.ev ? 'active' : ''}"><button class="evsel" data-ev="${e.id}">
      <span class="t">${esc(e.name)} <span class="badge">${LBL[f.verdict] || f.verdict}</span></span>
      <span class="m">Budget ${fmtIDR(f.budget)}${e.start ? ' · incar ' + fmtD(e.start) : ''}</span>${plan}${e.note ? `<span class="m">💡 ${esc(e.note)}</span>` : ''}</button></div>`;
  }).join('');
  return collapsible('tPot', `<div class="nm">💡 Potensial trip<span class="amt">${pot.length} · sesuai kondisimu</span></div>`,
    body + `<div class="note">Feasibilitas pakai sisa gaji bebas (setelah budget, kamar & cicilan) — lihat Budget → Proyeksi cashflow. Dana ini juga dipakai Kos Palu, jadi ini panduan, bukan komitmen. Ketuk satu trip untuk isi/lihat rincian itemnya.</div>`,
    !!st.open.tPot); // collapsed by default — ketuk untuk buka
}
function planView(D) {
  const e = D.ev;
  // real-time expense = everything already paid: the Log Jajan + plan items (hotel, transport, tiket, …) that were ordered
  const paidItems = sum(D.items.filter((x) => x.orderDate && String(x.category || '').toUpperCase() !== 'FOOD'), (x) => Number(x.price) || 0);
  const realtime = D.spent + paidItems, sisa = D.planned - realtime;
  // optional TL view: header (current-cycle) rate, shown right under the IDR amount
  const rate = M.rateFor(currentCycle()), tlOn = st.tl && rate > 0;
  const tl = (v) => (tlOn ? `<div class="m">≈ ${fmtTL(Math.round(v / rate))}</div>` : '');
  let h = tiles([
    tile('Real time expense', fmtIDR(realtime), tl(realtime) + `<div class="m">log jajan ${fmtShort(D.spent)} + sudah dipesan ${fmtShort(paidItems)}</div>`),
    tile('Sisa budget', `<span class="${moneyCls(sisa)}">${fmtIDR(sisa)}</span>`, tl(sisa) + '<div class="m">planned − real time</div>'),
  ], 'two') + `<label class="inl m" style="margin:6px 2px 10px"><input type="checkbox" id="tTL"${st.tl ? ' checked' : ''}${rate ? '' : ' disabled'}><span>Konversi ke TL${rate ? ` (₺1 = Rp ${rate.toLocaleString('id-ID')})` : ' — kurs belum diisi'}</span></label>` + tiles([tile('Planned budget', fmtIDR(D.planned), `<div class="m">${D.items.length} item${Number(e.budget) ? ' · pagu kantong ' + fmtShort(e.budget) : ''}</div><button class="edit-ico corner" data-evedit="${e.id}">✎</button>`)], 'one');
  h += categoryTotals(D);
  const itemRow = (it) => row(esc(it.item) + ` <span class="badge">${esc(it.category)}</span>`, [it.orderDate && 'dipesan ' + it.orderDate, it.note].filter(Boolean).map(esc).join(' · '),
    fmtIDR(it.price) + `<div class="mvs"><button class="mv" data-mv="${it.id}" data-dir="-1" aria-label="naik">↑</button><button class="mv" data-mv="${it.id}" data-dir="1" aria-label="turun">↓</button><button class="edit-ico" data-item="${it.id}">✎</button></div>`);
  // contiguous groups by "Judul grup" (agenda): a non-empty title starts a group, blank items continue it
  const groups = [];
  D.items.forEach((it) => {
    const last = groups[groups.length - 1];
    if (it.agenda && (!last || last.key !== it.agenda)) groups.push({ key: it.agenda, items: [it] });
    else if (!last) groups.push({ key: '', items: [it] });
    else last.items.push(it);
  });
  const body = groups.map((g) => {
    const rows = g.items.map(itemRow).join('');
    if (!g.key) return rows; // ungrouped leading items — no collapsible header
    const gid = 'tItG-' + g.key.replace(/\W+/g, '').toLowerCase();
    if (st.open[gid] === undefined) st.open[gid] = true; // default expanded; each Judul grup can collapse/expand
    return collapsible(gid, `<div class="nm">${esc(g.key)}</div><div class="amt">${fmtIDR(sum(g.items, (x) => Number(x.price) || 0))}</div>`, rows, st.open[gid]);
  }).join('');
  h += card('Item', body + '<button class="btn ghost fab-add" id="addItem">+ Item</button>');
  return h;
}
// Spend per category (FOOD, TIKET, TRANSPORT, HOTEL, OLEH2, GIFT, OTHER): planned total, how much is already booked
function categoryTotals(D) {
  if (!D.items.length && !D.spend.length) return '';
  const by = {};
  const get = (c) => (by[c] = by[c] || { n: 0, total: 0, booked: 0, spent: 0, logs: 0 });
  D.items.forEach((x) => { const o = get(String(x.category || 'OTHER').toUpperCase()); o.n++; o.total += Number(x.price) || 0; if (x.orderDate) o.booked += Number(x.price) || 0; });
  D.spend.forEach((x) => { const o = get(String(x.category || 'FOOD').toUpperCase()); o.logs++; o.spent += Number(x.amount) || 0; });
  // what really went out per category: log entries + plan items already ordered (food comes from the log)
  Object.entries(by).forEach(([c, o]) => { o.actual = o.spent + (c === 'FOOD' ? 0 : o.booked); });
  const list = Object.entries(by).sort((a, b) => Math.max(b[1].total, b[1].actual) - Math.max(a[1].total, a[1].actual));
  const base = Math.max(D.planned, sum(list, ([, o]) => o.actual), 1);
  const body = list.map(([c, o]) => `<div class="tx"><div class="l"><div class="d"><span class="cdot" style="background:${catColor(c)}"></span>${esc(c)}</div>
      <div class="m">${[o.n ? `rencana ${fmtIDR(o.total)} (${o.n} item)` : '', o.actual ? `terpakai ${fmtIDR(o.actual)}${o.logs ? ` · ${o.logs} catatan` : ''}` : ''].filter(Boolean).join(' · ')}</div>
      <div class="bar"><i style="width:${Math.min(100, Math.round(Math.max(o.total, o.actual) / base * 100))}%;background:${catColor(c)}"></i></div></div>
      <div class="r"><b>${fmtIDR(o.actual || o.total)}</b><div class="m">${Math.round(Math.max(o.total, o.actual) / base * 100)}%</div></div></div>`).join('');
  return collapsible('tCats', `<div class="nm">Total per kategori<span class="amt">${list.length} kategori</span></div>`, body, st.open.tCats);
}
function agendaView(D) {
  let day = '', h = '';
  D.agenda.forEach((a) => {
    if (a.day && a.day !== day) { day = a.day; h += `<div class="grp">${esc(a.day)}${a.date ? ' · ' + esc(a.date) + ' ' + weekday(a.date) : ''}${a.city ? ' · ' + esc(a.city) : ''}</div>`; }
    h += `<div class="chk${Number(a.checked) ? ' done' : ''}">${a.day ? `<input type="checkbox" data-agchk="${a.id}"${Number(a.checked) ? ' checked' : ''} aria-label="hari selesai">` : '<span class="sp"></span>'}
      <div class="t">${esc(a.what)}${a.where || a.note ? `<div class="m">${[a.where, a.note].filter(Boolean).map(esc).join(' · ')}</div>` : ''}</div><button class="edit-ico" data-ag="${a.id}">✎</button></div>`;
  });
  return collapsible('tItin', `<div class="nm">🧭 Itinerary<span class="amt">${D.days.length} hari</span></div><div class="pct">centang hari yang sudah lewat</div>`,
    (h || empty('Kosong')) + '<button class="btn ghost fab-add" id="addAg">+ Agenda</button>', st.open.tItin ?? true);
}
function gearView(D) {
  let place = '', h = '';
  D.gear.forEach((g) => {
    if (g.place && g.place !== place) { place = g.place; h += `<div class="grp">${esc(place)}</div>`; }
    const meta = [g.amount && '×' + g.amount, g.what, g.where && g.where !== '-' && 'beli: ' + g.where, g.note].filter(Boolean).map(esc).join(' · ');
    h += `<div class="chk${Number(g.checked) ? ' done' : ''}"><input type="checkbox" data-grchk="${g.id}"${Number(g.checked) ? ' checked' : ''}><div class="t">${esc(g.item)}${meta ? `<div class="m">${meta}</div>` : ''}</div><button class="edit-ico" data-gr="${g.id}">✎</button></div>`;
  });
  return card('Packing list', (h || empty('Kosong')) + '<button class="btn ghost fab-add" id="addGr">+ Barang</button>');
}
// ------------------------------------------------------------------ calendar (yearly / monthly / daily)
// Month & year views stay simple: trip days are shaded (this trip strong, other trips light) and a small
// dot marks days that have an itinerary entry or a booking. Tapping a day opens the daily view with that
// day's itinerary and bookings (coloured by category).
const BLN = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const HARI = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const iso = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const fd = (s) => Number(s.slice(8)) + ' ' + BLN[Number(s.slice(5, 7)) - 1];
function calData(D) {
  const evs = M.events().filter((e) => e.start); // the calendar always shows every trip
  const trips = evs.filter((e) => e.kind === 'trip' && e.start).map((e) => ({ e, start: e.start, end: e.end || e.start, cur: e.id === D.ev.id }));
  const orders = {}, agenda = {};
  evs.forEach((e) => {
    db.where('event_items', (x) => x.event === e.id && x.orderDate).forEach((x) => {
      (orders[x.orderDate] = orders[x.orderDate] || []).push({ x, e, cat: String(x.category || 'OTHER').toUpperCase() });
    });
    // itinerary rows only carry a date on the first row of each day; the rows below belong to that day
    let curDate = '', curDay = null;
    db.where('event_agenda', (a) => a.event === e.id).sort((a, b) => a.order - b.order).forEach((a) => {
      if (a.date) { curDate = a.date.slice(0, 10); curDay = a; }
      if (curDate) (agenda[curDate] = agenda[curDate] || []).push({ a, e, head: curDay });
    });
  });
  return { trips, orders, agenda, curId: D.ev.id };
}
function calNav(dir) {
  if (st.calMode === 'year') { st.calYear += dir; return; }
  if (st.calMode === 'day') { const d = new Date(st.calDay + 'T00:00:00'); d.setDate(d.getDate() + dir); st.calDay = iso(d.getFullYear(), d.getMonth() + 1, d.getDate()); st.calMonth = st.calDay.slice(0, 7); return; }
  const [y, m] = st.calMonth.split('-').map(Number);
  const d = new Date(y, m - 1 + dir, 1);
  st.calMonth = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
function monthGrid(y, m, C, mini) {
  const first = new Date(y, m - 1, 1), days = new Date(y, m, 0).getDate();
  const lead = (first.getDay() + 6) % 7; // Monday first
  const today = todayStr();
  let cells = mini ? '' : ['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Min'].map((d) => `<div class="cal-h">${d}</div>`).join('');
  for (let i = 0; i < lead; i++) cells += '<div class="cal-d empty"></div>';
  for (let d = 1; d <= days; d++) {
    const ds = iso(y, m, d);
    const tr = C.trips.filter((t) => ds >= t.start && ds <= t.end);
    const od = C.orders[ds] || [];
    const mine = [...new Set(od.filter((o) => o.e.id === C.curId).map((o) => o.cat))];
    const others = od.some((o) => o.e.id !== C.curId);
    const dots = mine.slice(0, 3).map((c) => `<b style="background:${catColor(c)}"></b>`).join('') + (others ? '<b class="other"></b>' : '');
    const cls = ['cal-d', tr.some((t) => t.cur) ? 'trip cur' : tr.length ? 'trip' : '', ds === today ? 'today' : '', ds === st.calDay ? 'sel' : ''].join(' ');
    const marks = dots ? `<i class="cal-dots">${dots}</i>` : '';
    cells += mini ? `<div class="${cls}"><span>${d}</span>${marks}</div>`
      : `<button class="${cls}" data-calday="${ds}" aria-label="${fd(ds)}"><span>${d}</span>${marks}</button>`;
  }
  return `<div class="cal-grid${mini ? ' mini' : ''}">${cells}</div>`;
}
function dayView(C) {
  const ds = st.calDay;
  const tr = C.trips.filter((t) => ds >= t.start && ds <= t.end);
  const ag = C.agenda[ds] || [], od = C.orders[ds] || [];
  let h = tr.map((t) => row(`<span class="cdot trip${t.cur ? ' cur' : ''}"></span>${esc(t.e.name)}`, `hari ke-${Math.round((new Date(ds) - new Date(t.start)) / 864e5) + 1} · ${fd(t.start)} – ${fd(t.end)}`, '')).join('');
  if (ag.length) {
    const head = ag[0].head;
    h += `<h4 class="subh">Itinerary${head && head.day ? ' · ' + esc(head.day) : ''}${head && head.city ? ' · ' + esc(head.city) : ''}</h4>` +
      ag.filter((x) => x.a.what).map((x) => `<div class="chk${Number(x.a.checked) ? ' done' : ''}"><span class="sp"></span><div class="t">${esc(x.a.what)}${x.a.where || x.a.note ? `<div class="m">${[x.a.where, x.a.note].filter(Boolean).map(esc).join(' · ')}</div>` : ''}${st.calAll && tr.length > 1 ? `<div class="m">${esc(x.e.name)}</div>` : ''}</div></div>`).join('');
  }
  if (od.length) h += '<h4 class="subh">Pemesanan hari ini</h4>' + od.map((o) => row(`<span class="cdot${o.e.id === C.curId ? '' : ' other'}"${o.e.id === C.curId ? ` style="background:${catColor(o.cat)}"` : ''}></span>${esc(o.x.item)}`, `pesan ${esc(o.cat)}${st.calAll ? ' · ' + esc(o.e.name) : ''}`, fmtIDR(o.x.price))).join('');
  if (!tr.length && !ag.length && !od.length) h += '<div class="note">Tidak ada trip, itinerary, atau pemesanan di hari ini.</div>';
  const cats = [...new Set(od.filter((o) => o.e.id === C.curId).map((o) => o.cat))];
  if (cats.length) h += `<div class="cal-legend">${cats.map((c) => `<span><i class="cdot" style="background:${catColor(c)}"></i>pesan ${esc(c)}</span>`).join('')}</div>`;
  return h;
}
function calendarView(D) {
  const C = calData(D);
  if (!st.calMonth) { const s0 = D.ev.start && D.ev.start >= todayStr() ? D.ev.start : todayStr(); st.calMonth = s0.slice(0, 7); }
  if (!st.calYear) st.calYear = Number(st.calMonth.slice(0, 4));
  if (st.calMode === 'day' && !st.calDay) st.calDay = st.calMonth + '-01';
  const [y, m] = st.calMonth.split('-').map(Number);
  const title = st.calMode === 'year' ? String(st.calYear) : st.calMode === 'day'
    ? `${HARI[new Date(st.calDay + 'T00:00:00').getDay()]}, ${fd(st.calDay)} ${st.calDay.slice(0, 4)}` : `${BLN[m - 1]} ${y}`;
  let body = `<div class="cal-bar"><div class="chips">${[['year', 'Tahunan'], ['month', 'Bulanan'], ['day', 'Harian']].map(([k, l]) => `<button data-calmode="${k}" class="${st.calMode === k ? 'active' : ''}">${l}</button>`).join('')}</div>
    <div class="cal-nav"><button class="btn small ghost" data-calnav="-1" aria-label="sebelumnya">‹</button><b>${title}</b><button class="btn small ghost" data-calnav="1" aria-label="berikutnya">›</button></div></div>`;
  if (st.calMode === 'year') {
    body += `<div class="cal-year">${BLN.map((b, i) => `<div class="cal-mon"><button class="cal-mt" data-calmonth="${st.calYear}-${String(i + 1).padStart(2, '0')}">${b}</button>${monthGrid(st.calYear, i + 1, C, true)}</div>`).join('')}</div>`;
  } else if (st.calMode === 'day') {
    body += dayView(C) + `<button class="btn small ghost" data-calmode="month">‹ kembali ke ${BLN[Number(st.calDay.slice(5, 7)) - 1]} ${st.calDay.slice(0, 4)}</button>`;
  } else {
    body += monthGrid(y, m, C, false);
    const pre = `${y}-${String(m).padStart(2, '0')}`;
    body += C.trips.filter((t) => t.start.slice(0, 7) <= pre && t.end.slice(0, 7) >= pre)
      .map((t) => row(`<span class="cdot trip${t.cur ? ' cur' : ''}"></span>${esc(t.e.name)}`, `${fd(t.start)} – ${fd(t.end)}`, '')).join('');
    body += '<div class="note">Ketuk tanggal untuk melihat itinerary & pemesanan hari itu.</div>';
  }
  const myCats = [...new Set(Object.values(C.orders).flat().filter((o) => o.e.id === C.curId).map((o) => o.cat))];
  const otherOrders = Object.values(C.orders).flat().some((o) => o.e.id !== C.curId);
  body += `<div class="cal-legend small"><span><i class="cdot trip cur"></i>trip ini</span><span><i class="cdot trip"></i>trip lain</span>
    ${myCats.map((c) => `<span><i class="cdot" style="background:${catColor(c)}"></i>pesan ${esc(c)}</span>`).join('')}${otherOrders ? '<span><i class="cdot other"></i>ada pesanan trip lain</span>' : ''}</div>`;
  return collapsible('tCal', `<div class="nm">📅 Kalender<span class="amt">${title}</span></div>`, body, st.open.tCal);
}
function dayInfo(D, v) {
  const days = D.days;
  if (!v || !days.length) return '';
  let idx = -1; days.forEach((d, i) => { if (d.date && d.date <= v) idx = i; });
  if (idx < 0) return 'Sebelum trip mulai (' + esc(days[0].date) + ')';
  const last = days[days.length - 1].date;
  if (last && v > last) return 'Setelah trip selesai (' + esc(last) + ')';
  const left = days.length - idx;
  return `<b>${esc(days[idx].day)}</b> · ${left} hari lagi termasuk hari ini → <b>${fmtIDR((D.foodBudget - D.spent) / left)}</b>/hari`;
}
function jajanView(D) {
  let h = tiles([tile('Terpakai', fmtIDR(D.spent)), tile('Budget makan/jajan', fmtIDR(D.foodBudget)), tile('Sisa', `<span class="${moneyCls(D.foodBudget - D.spent)}">${fmtIDR(D.foodBudget - D.spent)}</span>`), tile('Per hari (sisa hari)', fmtIDR(D.perDay))], 'two');
  h += card('Catat cepat', `<div class="flex2"><div><label>Apa</label><input id="jItem" placeholder="mis. Sate Rembiga"></div><div><label>Jumlah (Rp)</label><input id="jAmt" inputmode="decimal"></div></div>
    <div class="flex2"><div><label>Tanggal</label><input id="jDay" type="date" value="${todayStr()}"></div><div><label>Kategori</label><select id="jCat">${SPEND_CATS.map((c) => `<option${c === 'FOOD' ? ' selected' : ''}>${c}</option>`).join('')}</select></div></div>
    <label>Catatan</label><input id="jNote"><div class="note" id="jInfo"></div><button class="btn" id="jAdd">Tambah</button>`);
  h += card('Log — ketuk untuk ubah', D.spend.map((x) => row(esc(x.item) + (x.category && x.category !== 'FOOD' ? ` <span class="badge">${esc(x.category)}</span>` : ''), esc(x.date) + (x.date ? ' ' + weekday(x.date) : '') + (x.note ? ' · ' + esc(x.note) : ''), fmtIDR(x.amount), '', ` data-sp="${x.id}" role="button"`)).join('') || empty('Belum ada'));
  return h;
}
function move(t, id, dir, list) {
  const i = list.findIndex((x) => x.id === id), j = i + dir;
  if (j < 0 || j >= list.length) return toast('Sudah paling ' + (dir < 0 ? 'atas' : 'bawah'));
  const a = list[i], b = list[j];
  db.put(t, { ...a, order: b.order }); db.put(t, { ...b, order: a.order });
}
const nextOrder = (list, afterId) => {
  if (!afterId) return (list.length ? Math.max(...list.map((x) => Number(x.order) || 0)) : 0) + 1;
  const a = list.find((x) => x.id === afterId), i = list.indexOf(a), n = list[i + 1];
  return n ? (Number(a.order) + Number(n.order)) / 2 : Number(a.order) + 1;
};
/** Delete a trip/event with everything planned under it (items, agenda, gear, spending). */
function deleteEvent(id) {
  const e = db.get('events', id);
  if (!e) return false;
  const kids = ['event_items', 'event_agenda', 'event_gear', 'event_spend'].map((t) => [t, db.where(t, (x) => x.event === id)]);
  const n = kids.reduce((a, [, rows]) => a + rows.length, 0);
  if (!confirm(`Hapus "${e.name}"${n ? ` beserta ${n} isi (item, agenda, barang, jajan)` : ''}?` + (M.isLeaveTrip(e) ? '\nPotongan gaji cutinya ikut hilang dari proyeksi.' : ''))) return false;
  kids.forEach(([t, rows]) => rows.forEach((x) => db.del(t, x.id)));
  db.del('events', id);
  if (st.ev === id) st.ev = null;
  toast('Dihapus ✓');
  return true;
}
function editEvent(id) {
  const e = id ? db.get('events', id) : { id: uid('ev-'), name: '', kind: 'trip', budget: 0, start: todayStr(), end: '', active: 1, note: '', potential: 0 };
  openModal({ title: id ? e.name : 'Trip / acara baru', fields: [{ k: 'name', label: 'Nama', type: 'text', value: e.name },
    { k: 'kind', label: 'Jenis', type: 'select', options: [['trip', 'Trip / mudik (agenda, barang, jajan)'], ['gift', 'Hampers / hadiah'], ['other', 'Acara lain']], value: e.kind },
    { k: 'budget', label: 'Budget (IDR)', type: 'money', value: e.budget || '' }, { k: 'start', label: 'Mulai', type: 'date', value: e.start }, { k: 'end', label: 'Selesai', type: 'date', value: e.end },
    { k: 'active', label: 'Tampilkan sebagai trip aktif', type: 'check', value: !!Number(e.active) },
    { k: 'leave', label: 'Cuti ke Indonesia (gaji: MA prorata & lunch dipotong — masuk proyeksi)', type: 'check', value: M.isLeaveTrip(e) },
    { k: 'potential', label: 'Potensial / wishlist (belum pasti — tampil di bagian Potensial trip dgn feasibilitas)', type: 'check', value: !!Number(e.potential) }],
    onSave: (v) => { if (!v.name) throw new Error('Isi nama'); db.put('events', { ...e, ...v, budget: Number(v.budget) || 0, active: v.active ? 1 : 0, leave: v.leave && v.kind === 'trip' ? 1 : 0, potential: v.potential ? 1 : 0 }); st.ev = e.id; },
    onDelete: id ? () => db.del('events', id) : null });
}
function editItem(id, D) {
  const it = id ? db.get('event_items', id) : { id: uid('ei-'), event: st.ev, agenda: '', item: '', category: 'TRANSPORT', orderDate: '', price: 0, note: '' };
  openModal({ title: id ? it.item : 'Item baru', fields: [
    { k: 'item', label: 'Item', type: 'text', value: it.item },
    { k: 'agenda', label: 'Judul grup (mis. Trip Bandung) — cukup di item pertama grup', type: 'combo', value: it.agenda, options: [...new Set(D.items.map((x) => x.agenda).filter(Boolean))], placeholder: 'pilih grup atau ketik baru' },
    { k: 'category', label: 'Kategori', type: 'select', options: CATS, value: it.category },
    { k: 'price', label: 'Harga (IDR)', type: 'money', value: it.price || '' },
    { k: 'orderDate', label: 'Tanggal pesan (opsional)', type: 'date', value: it.orderDate },
    { k: 'note', label: 'Catatan', type: 'text', value: it.note },
    ...(id ? [] : [{ k: 'after', label: 'Posisi', type: 'select', options: [['', 'paling bawah']].concat(D.items.map((x) => [x.id, 'setelah: ' + x.item])), value: '' }])],
    onSave: (v) => { if (!v.item) throw new Error('Isi item'); db.put('event_items', { ...it, ...v, price: Number(v.price) || 0, order: id ? it.order : nextOrder(D.items, v.after) }); },
    onDelete: id ? () => db.del('event_items', id) : null });
}
function editAgenda(id, D) {
  const a = id ? db.get('event_agenda', id) : { id: uid('ea-'), event: st.ev, day: '', date: '', city: '', what: '', where: '', note: '', checked: 0 };
  openModal({ title: id ? 'Ubah agenda' : 'Agenda baru', fields: [
    { k: 'what', label: 'Agenda', type: 'text', value: a.what }, { k: 'where', label: 'Lokasi', type: 'text', value: a.where },
    { k: 'day', label: 'Label hari (mis. DAY-3) — kosong = sub-agenda hari yang sama', type: 'text', value: a.day },
    { k: 'date', label: 'Tanggal (untuk hari baru)', type: 'date', value: a.date }, { k: 'city', label: 'Kota', type: 'text', value: a.city }, { k: 'note', label: 'Catatan', type: 'text', value: a.note },
    ...(id ? [] : [{ k: 'after', label: 'Posisi', type: 'select', options: [['', 'paling bawah']].concat(D.agenda.map((x) => [x.id, 'setelah: ' + (x.day ? x.day + ' — ' : '') + x.what])), value: '' }])],
    onSave: (v) => { db.put('event_agenda', { ...a, ...v, order: id ? a.order : nextOrder(D.agenda, v.after) }); },
    onDelete: id ? () => db.del('event_agenda', id) : null });
}
function editGear(id, D) {
  const g = id ? db.get('event_gear', id) : { id: uid('eg-'), event: st.ev, place: '', item: '', amount: '1', checked: 0, what: '', where: '', note: '' };
  openModal({ title: id ? 'Ubah barang' : 'Barang baru', fields: [
    { k: 'item', label: 'Barang', type: 'text', value: g.item }, { k: 'amount', label: 'Jumlah', type: 'text', value: g.amount },
    { k: 'place', label: 'Grup tempat (cukup di barang pertama)', type: 'text', value: g.place }, { k: 'what', label: 'Untuk apa', type: 'text', value: g.what },
    { k: 'where', label: 'Beli di mana', type: 'text', value: g.where }, { k: 'note', label: 'Catatan', type: 'text', value: g.note },
    ...(id ? [] : [{ k: 'after', label: 'Posisi', type: 'select', options: [['', 'paling bawah']].concat(D.gear.map((x) => [x.id, 'setelah: ' + x.item])), value: '' }])],
    onSave: (v) => { if (!v.item) throw new Error('Isi barang'); db.put('event_gear', { ...g, ...v, order: id ? g.order : nextOrder(D.gear, v.after) }); },
    onDelete: id ? () => db.del('event_gear', id) : null });
}
function editSpend(id) {
  const x = db.get('event_spend', id);
  openModal({ title: 'Ubah: ' + x.item, fields: [{ k: 'item', label: 'Apa', type: 'text', value: x.item }, { k: 'amount', label: 'Jumlah', type: 'money', value: x.amount },
    { k: 'date', label: 'Tanggal', type: 'date', value: x.date }, { k: 'category', label: 'Kategori', type: 'select', options: [...new Set([...SPEND_CATS, x.category || 'FOOD'])], value: x.category || 'FOOD' },
    { k: 'note', label: 'Catatan', type: 'text', value: x.note }],
    onSave: (v) => { db.put('event_spend', { ...x, ...v, amount: Number(v.amount) || 0 }); }, onDelete: () => db.del('event_spend', id) });
}
