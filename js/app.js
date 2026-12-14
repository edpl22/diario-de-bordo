import { api, ApiError, qs, loadSettings, saveSettings, inClaude } from './api.js';
import { LocalServer } from './local.js';
import {
  $, $$, esc, hhmm, when, fullDate, dayLabel, longDay, toInput, toDateInput, fromInput,
  startOfDay, addMinutes, roundUp15, duration, km, FUEL, fuelLabel, fuelGauge, plate,
  phase, PHASE_LABEL, tripStart, tripEnd, debounce,
} from './util.js';

const state = {
  view: 'patio',
  vehicles: [],
  drivers: [],
  overview: [],
  day: startOfDay(),
  board: [],
  ledger: [],
  scrolledBoard: false,
};

const TAG_COLORS = ['yellow', 'red', 'blue', 'green', 'orange', 'gray'];
const firstName = (n) => String(n || '').split(/\s+/)[0];
const pad5 = (n) => String(n).padStart(5, '0');
const safeGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };

// ======================================================================
// Inicialização
// ======================================================================

async function boot() {
  tickClock();
  setInterval(tickClock, 1000);
  bindEvents();
  const v = location.hash.replace('#', '');
  if (['patio', 'reservas', 'quadro', 'livro', 'cadastros'].includes(v)) state.view = v;
  showView(state.view, false);
  // mudanças feitas por outras pessoas (modo compartilhado)
  let pending = false;
  const refreshSoon = debounce(() => {
    if ($('#sheet').open) { pending = true; return; }
    reload(true);
  }, 400);
  api.onChange = (err) => {
    if (err) { toast('A conexão com o banco compartilhado caiu. Recarregue a página.', 'err'); return; }
    refreshSoon();
  };
  $('#sheet').addEventListener('close', () => { if (pending) { pending = false; reload(true); } });
  await connect();
  setInterval(() => {
    if (!$('#sheet').open && document.visibilityState === 'visible' && api.mode !== 'offline') reload(true);
  }, 60000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !$('#sheet').open && api.mode !== 'offline') reload(true);
  });
}

async function connect() {
  setConn('conectando…', 'wait');
  const mode = await api.connect();
  const banner = $('#banner');
  banner.hidden = true;
  if (mode === 'remote') {
    setConn('servidor online', 'ok');
    $('#foot-mode').textContent = `servidor: ${api.base}`;
  } else if (mode === 'shared') {
    setConn('compartilhado', 'ok');
    $('#foot-mode').textContent = 'dados compartilhados com quem tem acesso a esta página';
  } else if (mode === 'local' && inClaude) {
    setConn('modo local', 'local');
    $('#foot-mode').textContent = 'dados salvos neste navegador';
    banner.innerHTML = `<p><b>Modo demonstração.</b> Entre no Claude com acesso a esta página para usar o diário
      compartilhado. Por enquanto, o que você registrar fica só neste navegador.</p>`;
    banner.hidden = false;
  } else if (mode === 'local') {
    setConn('modo local', 'local');
    $('#foot-mode').textContent = 'dados salvos neste navegador';
    if (!safeGet('diario.banner.local')) {
      banner.innerHTML = `<p><b>Modo local.</b> Sem servidor configurado, os registros ficam salvos só neste navegador
        (com dados de exemplo). Para a equipe toda usar o mesmo diário, ligue o servidor Rust.</p>
        <span><button class="btn btn-sm" data-act="settings">Configurar servidor</button>
        <button class="btn btn-sm btn-ghost" data-act="dismiss-banner">Entendi</button></span>`;
      banner.hidden = false;
    }
  } else {
    setConn('sem conexão', 'err');
    $('#foot-mode').textContent = `não foi possível acessar ${api.base}`;
    banner.innerHTML = inClaude
      ? `<p><b>Sem conexão com o banco compartilhado.</b> Verifique a internet e tente de novo.</p>
      <span><button class="btn btn-sm" data-act="reconnect">Tentar de novo</button></span>`
      : `<p><b>Servidor fora do ar.</b> Não foi possível acessar <code>${esc(api.base)}</code>.
      Servidores gratuitos podem levar até um minuto para "acordar".</p>
      <span><button class="btn btn-sm" data-act="reconnect">Tentar de novo</button>
      <button class="btn btn-sm btn-ghost" data-act="settings">Configurar</button></span>`;
    banner.hidden = false;
    return;
  }
  await reload();
}

function setConn(label, kind) {
  $('#conn-label').textContent = label;
  $('#conn').dataset.state = kind;
}

function tickClock() {
  const d = new Date();
  $('#clock-day').textContent = dayLabel(d);
  $('#clock-time').innerHTML = `${String(d.getHours()).padStart(2, '0')}<i class="${d.getSeconds() % 2 ? 'off' : ''}">:</i>${String(d.getMinutes()).padStart(2, '0')}`;
}

// ======================================================================
// Carregamento
// ======================================================================

async function loadBase() {
  const [vehicles, drivers] = await Promise.all([api.get('/vehicles?all=1'), api.get('/drivers?all=1')]);
  state.vehicles = vehicles;
  state.drivers = drivers;
  fillDatalists();
  fillFilterSelects();
}

async function reload(silent = false) {
  try {
    await loadBase();
    await renderView();
  } catch (e) {
    if (!silent) handleError(e);
  }
}

async function renderView() {
  switch (state.view) {
    case 'patio': state.overview = await api.get('/overview'); renderPatio(); break;
    case 'reservas': await loadReservations(); break;
    case 'quadro': await loadBoard(); break;
    case 'livro': await loadLedger(); break;
    case 'cadastros': renderCadastros(); break;
  }
}

function showView(view, render = true) {
  state.view = view;
  $$('.tabs [role=tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.view === view)));
  $$('main .view').forEach((s) => { s.hidden = s.dataset.view !== view; });
  history.replaceState(null, '', `#${view}`);
  $('.tabs [aria-selected=true]')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  if (view === 'quadro') state.scrolledBoard = false;
  if (render && api.mode !== 'offline') renderView().catch(handleError);
}

const activeVehicles = () => state.vehicles.filter((v) => v.active);
const activeDrivers = () => state.drivers.filter((d) => d.active);
const tagColor = (v) => TAG_COLORS[(state.vehicles.findIndex((x) => x.id === v.id) + TAG_COLORS.length) % TAG_COLORS.length];

function fillDatalists() {
  $('#dl-drivers').innerHTML = activeDrivers().map((d) => `<option value="${esc(d.name)}">${esc(d.department)}</option>`).join('');
}

async function fillPlaceLists() {
  // sugestões a partir do histórico recente
  try {
    const recent = await api.get('/trips?limit=300');
    const uniq = (arr) => [...new Set(arr.map((s) => s.trim()).filter(Boolean))].slice(0, 60);
    $('#dl-places').innerHTML = uniq(recent.map((t) => t.destination)).map((p) => `<option value="${esc(p)}">`).join('');
    $('#dl-purposes').innerHTML = uniq(recent.map((t) => t.purpose)).map((p) => `<option value="${esc(p)}">`).join('');
  } catch { /* sugestões são opcionais */ }
}

function fillFilterSelects() {
  const f = $('#filters');
  const keep = (sel, html) => { const v = sel.value; sel.innerHTML = html; sel.value = v; if (sel.value !== v) sel.value = ''; };
  keep(f.vehicle_id, `<option value="">todos</option>` + state.vehicles.map((v) =>
    `<option value="${v.id}">${esc(v.plate)} · ${esc(v.model)}${v.active ? '' : ' (inativo)'}</option>`).join(''));
  keep(f.driver_id, `<option value="">todos</option>` + state.drivers.map((d) =>
    `<option value="${d.id}">${esc(d.name)}${d.active ? '' : ' (inativo)'}</option>`).join(''));
}

// ======================================================================
// 01 — Pátio (quadro de chaves)
// ======================================================================

function renderPatio() {
  const now = new Date();
  const list = state.overview;
  const out = list.filter((o) => o.current);
  const late = out.filter((o) => phase(o.current, now) === 'overdue');
  const pending = list.filter((o) => !o.current && o.next && phase(o.next, now) === 'pending');

  $('#tally').innerHTML = `
    <div class="count"><strong>${list.length - out.length}</strong><span>no pátio</span></div>
    <div class="count"><strong>${out.length}</strong><span>em rota</span></div>
    <div class="count ${late.length ? 'alert' : ''}"><strong>${late.length}</strong><span>atrasado${late.length === 1 ? '' : 's'}</span></div>
    ${pending.length ? `<div class="count warn"><strong>${pending.length}</strong><span>saída pendente</span></div>` : ''}`;

  const board = $('#pegboard');
  if (!list.length) {
    board.innerHTML = `<div class="empty">
      <p>Nenhum veículo no quadro de chaves.</p>
      <button class="btn btn-go" data-act="new-vehicle">Cadastrar o primeiro veículo</button></div>`;
    return;
  }
  board.innerHTML = list.map((o) => slotHtml(o, now)).join('');
}

function nextLine(n, now) {
  if (!n) return '<p class="next none">sem reservas</p>';
  const pend = phase(n, now) === 'pending';
  return `<button class="next ${pend ? 'pend' : ''}" data-act="detail" data-trip="${n.id}">
    <b>${pend ? 'Reserva aguardando retirada' : 'Próxima reserva'}</b>
    <span>${when(n.planned_departure)} · ${esc(firstName(n.driver_name))} → ${esc(n.destination)}</span>
  </button>`;
}

function slotHtml({ vehicle: v, current: c, next: n }, now) {
  if (c) {
    const ph = phase(c, now);
    const start = new Date(c.actual_departure), end = new Date(c.planned_return);
    const pct = Math.min(100, Math.max(0, ((now - start) / (end - start)) * 100));
    const lateMin = ph === 'overdue' ? (now - end) / 60000 : 0;
    return `<article class="slot out ${ph}">
      <div class="hook" aria-hidden="true"></div>
      <div class="slip" data-act="detail" data-trip="${c.id}" tabindex="0" role="button" aria-label="Ver registro ${c.id}">
        <div class="slip-top">${plate(v.plate, 'sm')}<span>${esc(v.model)}</span></div>
        <p class="who"><small>está com</small>${esc(c.driver_name)}</p>
        <p class="where"><small>foi para</small>${esc(c.destination)}</p>
        <div class="trip-bar">
          <span>${hhmm(start)}</span>
          <div class="road-mini"><i style="left:${pct}%"></i></div>
          <span>${when(end)}</span>
        </div>
        ${ph === 'overdue'
          ? `<div class="stamp">atrasado<small>${duration(lateMin)}</small></div>`
          : `<p class="eta">volta em ${duration((end - now) / 60000)}</p>`}
      </div>
      <div class="slot-actions">
        <button class="btn btn-go" data-act="return" data-trip="${c.id}">Registrar retorno</button>
      </div>
      ${nextLine(n, now)}
    </article>`;
  }
  return `<article class="slot in">
    <div class="hook" aria-hidden="true"></div>
    <div class="keytag tag-${tagColor(v)}">
      <span class="ring" aria-hidden="true"></span>
      ${plate(v.plate)}
      <h3>${esc(v.model)}</h3>
      <p>${v.color ? `${esc(v.color)} · ` : ''}${km(v.odometer)}</p>
    </div>
    <div class="slot-actions">
      ${n && new Date(n.planned_departure) - now < 30 * 60000
        ? `<button class="btn btn-go" data-act="start" data-trip="${n.id}">Retirar reserva</button>
           <button class="btn" data-act="checkout" data-vehicle="${v.id}">Outra saída</button>`
        : `<button class="btn btn-go" data-act="checkout" data-vehicle="${v.id}">Registrar saída</button>
           <button class="btn" data-act="schedule" data-vehicle="${v.id}">Reservar</button>`}
    </div>
    ${nextLine(n, now)}
  </article>`;
}

// ======================================================================
// Reservas
// ======================================================================

async function loadReservations() {
  const sel = $('#res-vehicle');
  const keep = sel.value;
  sel.innerHTML = `<option value="">todos</option>` + activeVehicles().map((v) =>
    `<option value="${v.id}">${esc(v.plate)} · ${esc(v.model)}</option>`).join('');
  sel.value = keep;
  const list = await api.get(`/trips${qs({ status: 'scheduled', vehicle_id: sel.value, limit: 1000 })}`);
  list.sort((a, b) => new Date(a.planned_departure) - new Date(b.planned_departure));
  renderReservations(list);
}

function renderReservations(list) {
  const now = new Date();
  const box = $('#reservations');
  if (!list.length) {
    box.innerHTML = `<div class="empty"><p>Nenhuma reserva pela frente.</p>
      <button class="btn btn-go" data-act="schedule">Reservar um carro</button></div>`;
    return;
  }
  const groups = new Map();
  for (const t of list) {
    const d = startOfDay(new Date(t.planned_departure));
    const key = d < startOfDay(now) ? 'atrasadas' : d.getTime();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(t);
  }
  box.innerHTML = [...groups].map(([key, items]) => {
    const title = key === 'atrasadas' ? 'Não retiradas (dias anteriores)'
      : sameDayLabel(new Date(key), now);
    return `<section class="res-day">
      <h3>${title}<small>${items.length} reserva${items.length === 1 ? '' : 's'}</small></h3>
      <div class="tickets">${items.map((t) => ticketHtml(t, now)).join('')}</div>
    </section>`;
  }).join('');
}

function sameDayLabel(d, now) {
  const diff = Math.round((d - startOfDay(now)) / 86400000);
  const base = longDay(d);
  return diff === 0 ? `Hoje · ${base}` : diff === 1 ? `Amanhã · ${base}` : base;
}

function ticketHtml(t, now) {
  const ph = phase(t, now);
  const dep = new Date(t.planned_departure);
  const soon = dep - now < 30 * 60000;
  const mins = (new Date(t.planned_return) - dep) / 60000;
  return `<article class="ticket ${ph}">
    <div class="ticket-stub">
      <small>retirada</small>
      <strong class="mono">${hhmm(dep)}</strong>
      <small>devolução</small>
      <span class="mono">${when(t.planned_return)}</span>
      <em>${duration(mins)}</em>
    </div>
    <div class="ticket-body" data-act="detail" data-trip="${t.id}" tabindex="0" role="button">
      <div class="ticket-top">${plate(t.vehicle_plate, 'sm')}<span>${esc(t.vehicle_model)}</span><span class="ticket-no mono">Nº ${pad5(t.id)}</span></div>
      <p class="who"><small>reservado para</small>${esc(t.driver_name)}${t.driver_department ? ` <i>· ${esc(t.driver_department)}</i>` : ''}</p>
      <p class="where"><small>destino</small>${esc(t.destination)}${t.purpose ? ` <i>· ${esc(t.purpose)}</i>` : ''}</p>
      ${ph === 'pending' ? `<p class="warnline">Aguardando retirada há ${duration(t.late_minutes || (now - dep) / 60000)}</p>` : ''}
    </div>
    <div class="ticket-actions">
      <button class="btn ${soon ? 'btn-go' : ''} btn-sm" data-act="start" data-trip="${t.id}">Retirar</button>
      <button class="btn btn-sm" data-act="edit-trip" data-trip="${t.id}">Editar</button>
      <button class="btn btn-sm btn-ghost" data-act="cancel-trip" data-trip="${t.id}">Cancelar</button>
    </div>
  </article>`;
}

// ======================================================================
// 02 — Quadro do dia (faixas de rodovia)
// ======================================================================

const HOUR_W = 64;

async function loadBoard() {
  const from = state.day, to = addMinutes(state.day, 24 * 60);
  state.board = await api.get(`/trips${qs({ from: from.toISOString(), to: to.toISOString(), limit: 2000 })}`);
  renderBoard();
}

function renderBoard() {
  const day = state.day, dayEnd = addMinutes(day, 24 * 60), now = new Date();
  const isToday = startOfDay(now).getTime() === day.getTime();
  $('#day-title').textContent = longDay(day);
  $('#day-pick').value = toDateInput(day);

  const trips = state.board.filter((t) => t.status !== 'cancelled');
  const ids = new Set(trips.map((t) => t.vehicle_id));
  const vehicles = state.vehicles.filter((v) => v.active || ids.has(v.id));
  const x = (d) => ((new Date(d) - day) / 3600000) * HOUR_W;

  const hours = Array.from({ length: 24 }, (_, h) => `<span style="left:${h * HOUR_W}px">${String(h).padStart(2, '0')}</span>`).join('');
  const nowLine = (tag) => (isToday ? `<i class="now-line" style="left:${x(now)}px">${tag ? `<span>${hhmm(now)}</span>` : ''}</i>` : '');

  const block = (t, s, e, cls, label = true) => {
    s = new Date(Math.max(new Date(s), day)); e = new Date(Math.min(new Date(e), dayEnd));
    if (e <= s) return '';
    const w = Math.max(x(e) - x(s), 6);
    const tip = `${t.driver_name} → ${t.destination} (${hhmm(tripStart(t))}–${hhmm(t.actual_return || t.planned_return)})`;
    return `<button class="blk ${cls}" style="left:${x(s)}px;width:${w}px" data-act="detail" data-trip="${t.id}" title="${esc(tip)}">
      ${label && w > 40 ? `<b>${esc(firstName(t.driver_name))}</b><span>${esc(t.destination)}</span>` : ''}</button>`;
  };

  const rows = vehicles.map((v) => {
    const blocks = trips.filter((t) => t.vehicle_id === v.id).map((t) => {
      const ph = phase(t, now);
      if (ph === 'overdue') {
        return block(t, t.actual_departure, t.planned_return, 'out') + block(t, t.planned_return, now, 'overdue', false);
      }
      const cls = { scheduled: 'scheduled', pending: 'scheduled pending', out: 'out', done: 'done', late: 'done late' }[ph];
      return block(t, tripStart(t), tripEnd(t, now), cls);
    }).join('');
    return `<div class="b-label">${plate(v.plate, 'sm')}<small>${esc(v.model)}</small></div>
      <div class="b-lane" data-vehicle="${v.id}" style="width:${24 * HOUR_W}px">${blocks}${nowLine(false)}</div>`;
  }).join('');

  $('#board').innerHTML = vehicles.length ? `
    <div class="b-grid" style="--hw:${HOUR_W}px">
      <div class="b-corner">veículo</div>
      <div class="b-hours" style="width:${24 * HOUR_W}px">${hours}${nowLine(true)}</div>
      ${rows}
    </div>` : '<div class="empty"><p>Cadastre veículos para ver o quadro.</p></div>';

  if (!state.scrolledBoard) {
    const wrap = $('#board-wrap');
    const target = isToday ? x(now) - 3 * HOUR_W : 6 * HOUR_W;
    wrap.scrollLeft = Math.max(0, target);
    state.scrolledBoard = true;
  }
}

// ======================================================================
// 03 — Livro de registros
// ======================================================================

function ledgerQuery() {
  const f = $('#filters');
  const from = f.from.value ? startOfDay(new Date(f.from.value + 'T00:00')).toISOString() : '';
  const to = f.to.value ? addMinutes(startOfDay(new Date(f.to.value + 'T00:00')), 24 * 60).toISOString() : '';
  return {
    q: f.q.value.trim(), vehicle_id: f.vehicle_id.value, driver_id: f.driver_id.value,
    status: f.status.value, from, to, limit: 1000,
  };
}

async function loadLedger() {
  state.ledger = await api.get(`/trips${qs(ledgerQuery())}`);
  renderLedger();
}

function renderLedger() {
  const now = new Date();
  const rows = state.ledger;
  $('#ledger tbody').innerHTML = rows.length ? rows.map((t) => {
    const ph = phase(t, now);
    const dep = t.actual_departure;
    return `<tr data-act="detail" data-trip="${t.id}" class="ph-${ph}" tabindex="0">
      <td class="mono no" data-label="Nº">${pad5(t.id)}</td>
      <td data-label="Veículo">${plate(t.vehicle_plate, 'xs')}<small>${esc(t.vehicle_model)}</small></td>
      <td data-label="Quem levou"><span class="hand">${esc(t.driver_name)}</span><small>${esc(t.driver_department)}</small></td>
      <td data-label="Destino"><span class="hand">${esc(t.destination)}</span><small>${esc(t.purpose)}</small></td>
      <td class="mono" data-label="Saída">${dep ? when(dep) : '<span class="muted">—</span>'}<small>prev. ${when(t.planned_departure)}</small></td>
      <td class="mono" data-label="Retorno">${t.actual_return ? when(t.actual_return) : '<span class="muted">—</span>'}<small>prev. ${when(t.planned_return)}</small></td>
      <td class="mono num" data-label="Km">${t.distance != null ? t.distance.toLocaleString('pt-BR') : '<span class="muted">—</span>'}</td>
      <td data-label="Combustível">${t.fuel_start != null || t.fuel_end != null ? `${fuelGauge(t.fuel_start)}<span class="arrow">→</span>${fuelGauge(t.fuel_end)}` : '<span class="muted">—</span>'}</td>
      <td data-label="Situação"><span class="st st-${ph}">${PHASE_LABEL[ph]}</span></td>
    </tr>`;
  }).join('') : `<tr class="empty-row"><td colspan="9">Nenhum registro encontrado com esses filtros.</td></tr>`;

  const kmTotal = rows.reduce((s, t) => s + (t.distance || 0), 0);
  const done = rows.filter((t) => t.status === 'completed');
  const late = done.filter((t) => phase(t, now) === 'late').length;
  $('#ledger-foot').innerHTML = `<span>${rows.length} registro${rows.length === 1 ? '' : 's'}</span>
    <span>${kmTotal.toLocaleString('pt-BR')} km rodados</span>
    <span>${done.length ? Math.round(((done.length - late) / done.length) * 100) : 100}% devolvidos no horário</span>`;
}

async function exportCsv() {
  const head = ['Nº', 'Placa', 'Modelo', 'Motorista', 'Setor', 'Destino', 'Finalidade', 'Passageiros',
    'Saída prevista', 'Saída real', 'Retorno previsto', 'Retorno real', 'Km saída', 'Km chegada', 'Km rodados',
    'Combustível saída', 'Combustível chegada', 'Situação', 'Observações', 'Ocorrências no retorno'];
  const f = (v) => (v ? fullDate(v) : '');
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = state.ledger.map((t) => [
    t.id, t.vehicle_plate, t.vehicle_model, t.driver_name, t.driver_department, t.destination, t.purpose, t.passengers,
    f(t.planned_departure), f(t.actual_departure), f(t.planned_return), f(t.actual_return),
    t.odometer_start, t.odometer_end, t.distance,
    t.fuel_start != null ? FUEL[t.fuel_start] : '', t.fuel_end != null ? FUEL[t.fuel_end] : '',
    PHASE_LABEL[phase(t)], t.notes, t.return_notes,
  ].map(cell).join(';'));
  const text = '﻿' + [head.map(cell).join(';'), ...lines].join('\r\n');
  const filename = `diario-de-bordo-${toDateInput(new Date())}.csv`;
  if (inClaude) {
    const downloads = await window.claude.use('downloads');
    if (!downloads) { toast('Download indisponível nesta visualização.', 'warn'); return; }
    try { await downloads.save({ filename, data: text }); } catch (e) {
      if (e?.code !== 'declined') toast('Não foi possível baixar o arquivo.', 'err');
    }
    return;
  }
  const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ======================================================================
// 04 — Cadastros
// ======================================================================

function renderCadastros() {
  $('#list-vehicles').innerHTML = state.vehicles.length ? state.vehicles.map((v) => `
    <li class="card ${v.active ? '' : 'inactive'}">
      ${plate(v.plate, 'sm')}
      <div class="card-body">
        <strong>${esc(v.model)}</strong>
        <small>${esc(v.color || 'cor não informada')} · ${km(v.odometer)}${v.active ? '' : ' · desativado'}</small>
        ${v.notes ? `<small class="note">${esc(v.notes)}</small>` : ''}
      </div>
      <div class="card-actions">
        <button class="btn btn-sm" data-act="edit-vehicle" data-id="${v.id}">Editar</button>
        ${v.active ? `<button class="btn btn-sm btn-ghost" data-act="del-vehicle" data-id="${v.id}">Remover</button>` : ''}
      </div>
    </li>`).join('') : '<li class="empty">Nenhum veículo cadastrado.</li>';

  $('#list-drivers').innerHTML = state.drivers.length ? state.drivers.map((d) => `
    <li class="card ${d.active ? '' : 'inactive'}">
      <span class="badge-clip" aria-hidden="true">${esc(d.name.split(/\s+/).slice(0, 2).map((s) => s[0]).join('').toUpperCase())}</span>
      <div class="card-body">
        <strong>${esc(d.name)}</strong>
        <small>${[d.department, d.phone, d.license && `CNH ${d.license}`].filter(Boolean).map(esc).join(' · ') || '—'}${d.active ? '' : ' · desativado'}</small>
      </div>
      <div class="card-actions">
        <button class="btn btn-sm" data-act="edit-driver" data-id="${d.id}">Editar</button>
        ${d.active ? `<button class="btn btn-sm btn-ghost" data-act="del-driver" data-id="${d.id}">Remover</button>` : ''}
      </div>
    </li>`).join('') : '<li class="empty">Ninguém cadastrado. Pessoas também são cadastradas automaticamente na primeira saída.</li>';
}

// ======================================================================
// Fichas (diálogos)
// ======================================================================

const sheet = () => $('#sheet');

function openSheet(html, { wide = false } = {}) {
  const dlg = sheet();
  $('#sheet-body').innerHTML = html;
  dlg.classList.toggle('wide', wide);
  if (!dlg.open) dlg.showModal();
  const first = $('#sheet-body').querySelector('[autofocus], input:not([type=hidden]):not([disabled]), select, textarea');
  if (first && window.matchMedia('(pointer: fine)').matches) first.focus();
  return $('#sheet-body');
}

function closeSheet() { if (sheet().open) sheet().close(); }

function fichaHead(kicker, title, no) {
  return `<header class="ficha-head">
    <div><small>${kicker}</small><h2>${title}</h2></div>
    <div class="ficha-no">Nº <span>${no ? pad5(no) : '—'}</span></div>
    <button type="button" class="x" data-close aria-label="Fechar">×</button>
  </header>`;
}

function fuelPicker(name, value) {
  return `<div class="gauge" role="radiogroup" aria-label="Combustível">
    ${FUEL.map((label, i) => `<label title="${label}"><input type="radio" name="${name}" value="${i}" ${value === i ? 'checked' : ''}><span>${i === 0 ? 'R' : i === 4 ? 'C' : label}</span></label>`).join('')}
  </div>`;
}

function formError(form, e) {
  const p = form.querySelector('.form-error');
  let msg = e?.message || String(e);
  if (e?.conflict) {
    const c = e.conflict;
    msg = `${msg} Ocupado de ${when(c.from)} até ${when(c.to)}.`;
  }
  p.textContent = msg;
  p.hidden = false;
  p.scrollIntoView({ block: 'nearest' });
}

async function submitting(form, fn) {
  const btn = form.querySelector('[type=submit]');
  btn.disabled = true;
  form.querySelector('.form-error').hidden = true;
  try { await fn(); } catch (e) {
    if (e instanceof ApiError && e.status === 401) { closeSheet(); openSettings('A chave de acesso é necessária.'); return; }
    formError(form, e);
  } finally { btn.disabled = false; }
}

// ---------- Saída / reserva ----------

function openTripForm({ mode = 'now', vehicleId, trip, start } = {}) {
  const editing = !!trip;
  const isOut = trip?.status === 'in_progress';
  const vehicles = activeVehicles();
  if (!vehicles.length) { toast('Cadastre um veículo primeiro.', 'warn'); showView('cadastros'); return; }
  const busy = new Map(state.overview.filter((o) => o.current).map((o) => [o.vehicle.id, o.current]));
  if (!editing && mode === 'now' && !vehicleId) vehicleId = vehicles.find((v) => !busy.has(v.id))?.id;
  const vid = trip?.vehicle_id ?? vehicleId ?? vehicles[0].id;

  const dep = trip ? new Date(trip.planned_departure) : start || roundUp15(addMinutes(new Date(), 10));
  const ret = trip ? new Date(trip.planned_return) : addMinutes(mode === 'now' ? roundUp15(new Date()) : dep, 120);

  const body = openSheet(`
    <form class="ficha" id="f-trip" novalidate>
      ${fichaHead(editing ? 'Correção de ficha' : 'Ficha de controle', editing ? 'Editar registro' : 'Saída / reserva de veículo', trip?.id)}
      ${editing ? '' : `<div class="seg" role="radiogroup" aria-label="Tipo">
        <label><input type="radio" name="mode" value="now" ${mode === 'now' ? 'checked' : ''}><span>Saindo agora</span></label>
        <label><input type="radio" name="mode" value="schedule" ${mode === 'schedule' ? 'checked' : ''}><span>Reservar</span></label>
      </div>`}
      <div class="grid">
        <label class="f c2"><span>1 · Veículo</span>
          <select name="vehicle_id" ${isOut ? 'disabled' : ''}>
            ${vehicles.map((v) => {
              const b = busy.get(v.id);
              return `<option value="${v.id}" ${v.id === vid ? 'selected' : ''}>${esc(v.plate)} — ${esc(v.model)}${b && b.id !== trip?.id ? ` (com ${esc(firstName(b.driver_name))})` : ''}</option>`;
            }).join('')}
          </select></label>
        <label class="f c2"><span>2 · Quem vai levar</span>
          <input name="driver" list="dl-drivers" autocomplete="off" placeholder="nome de quem dirige" value="${esc(trip?.driver_name || '')}"></label>
        <label class="f c4"><span>3 · Destino / local</span>
          <input name="destination" list="dl-places" autocomplete="off" placeholder="para onde vai" value="${esc(trip?.destination || '')}"></label>
        <label class="f c3"><span>4 · Finalidade</span>
          <input name="purpose" list="dl-purposes" autocomplete="off" placeholder="motivo da saída" value="${esc(trip?.purpose || '')}"></label>
        <label class="f c1"><span>5 · Passageiros</span>
          <input type="number" name="passengers" min="0" max="60" inputmode="numeric" value="${trip?.passengers ?? 0}"></label>
        <label class="f c2 when-schedule"><span>6 · Saída prevista</span>
          <input type="datetime-local" name="planned_departure" value="${toInput(dep)}" ${isOut ? 'disabled' : ''}></label>
        <div class="f c2"><label><span>7 · Retorno previsto</span>
          <input type="datetime-local" name="planned_return" value="${toInput(ret)}"></label>
          <div class="quick" aria-label="Atalhos">
            <button type="button" data-plus="60">+1h</button><button type="button" data-plus="120">+2h</button>
            <button type="button" data-plus="240">+4h</button><button type="button" data-eod="18">até 18h</button>
          </div>
        </div>
        <label class="f c2 when-now"><span>8 · Km na saída</span>
          <input type="number" name="odometer_start" min="0" inputmode="numeric"></label>
        <div class="f c2 when-now"><span class="lbl">9 · Combustível na saída</span>${fuelPicker('fuel_start', null)}</div>
        <label class="f c4"><span>10 · Observações</span>
          <textarea name="notes" rows="2" placeholder="opcional">${esc(trip?.notes || '')}</textarea></label>
      </div>
      <p class="form-error" role="alert" hidden></p>
      <footer class="ficha-foot">
        <button type="button" class="btn btn-ghost" data-close>Cancelar</button>
        <button type="submit" class="btn btn-go" id="trip-submit"></button>
      </footer>
    </form>`, { wide: true });

  const form = $('#f-trip', body);
  const currentMode = () => (editing ? (isOut ? 'edit-out' : 'schedule') : form.mode.value);
  const syncOdo = () => {
    const v = state.vehicles.find((x) => x.id === Number(form.vehicle_id.value));
    if (v) form.odometer_start.placeholder = String(v.odometer);
    if (v && !form.odometer_start.dataset.touched) form.odometer_start.value = v.odometer;
  };
  const syncMode = () => {
    const m = currentMode();
    form.classList.toggle('mode-now', m === 'now');
    form.classList.toggle('mode-schedule', m === 'schedule');
    form.classList.toggle('mode-edit-out', m === 'edit-out');
    $('#trip-submit').textContent = editing ? 'Salvar alterações' : m === 'now' ? 'Registrar saída' : 'Confirmar reserva';
  };
  form.odometer_start.addEventListener('input', () => { form.odometer_start.dataset.touched = '1'; });
  form.vehicle_id.addEventListener('change', syncOdo);
  form.addEventListener('change', (e) => { if (e.target.name === 'mode') syncMode(); });
  form.addEventListener('click', (e) => {
    const b = e.target.closest('[data-plus],[data-eod]');
    if (!b) return;
    const base = currentMode() === 'now' ? new Date()
      : currentMode() === 'edit-out' ? new Date(trip.planned_return)
      : new Date(form.planned_departure.value || Date.now());
    let r;
    if (b.dataset.plus) r = roundUp15(addMinutes(base, Number(b.dataset.plus)));
    else { r = new Date(base); r.setHours(Number(b.dataset.eod), 0, 0, 0); if (r <= base) r.setDate(r.getDate() + 1); }
    form.planned_return.value = toInput(r);
  });
  syncOdo();
  syncMode();
  fillPlaceLists();

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    submitting(form, async () => {
      const m = currentMode();
      const driver = await resolveDriver(form.driver.value);
      const fuel = form.querySelector('[name=fuel_start]:checked');
      const payload = {
        vehicle_id: Number(isOut ? trip.vehicle_id : form.vehicle_id.value),
        driver_id: driver.id,
        destination: form.destination.value.trim(),
        purpose: form.purpose.value.trim(),
        passengers: Number(form.passengers.value || 0),
        planned_departure: m === 'now' ? new Date().toISOString() : (fromInput(form.planned_departure.value) || trip?.planned_departure),
        planned_return: fromInput(form.planned_return.value),
        notes: form.notes.value.trim(),
      };
      if (!payload.destination) throw new Error('Informe o destino.');
      if (!payload.planned_return) throw new Error('Informe o horário de retorno previsto.');
      if (m === 'now') {
        payload.start_now = true;
        payload.odometer_start = form.odometer_start.value === '' ? null : Number(form.odometer_start.value);
        payload.fuel_start = fuel ? Number(fuel.value) : null;
      }
      const saved = editing ? await api.put(`/trips/${trip.id}`, payload) : await api.post('/trips', payload);
      closeSheet();
      toast(editing ? `Registro nº ${pad5(saved.id)} atualizado.`
        : m === 'now' ? `Saída registrada: ${saved.vehicle_plate} com ${firstName(saved.driver_name)}.`
        : `Reservado: ${saved.vehicle_plate} para ${firstName(saved.driver_name)}, ${when(saved.planned_departure)}–${hhmm(saved.planned_return)}.`, 'ok');
      await reload();
    });
  });
}

async function resolveDriver(raw) {
  const name = raw.trim().replace(/\s+/g, ' ');
  if (name.length < 2) throw new Error('Informe quem vai levar o veículo.');
  const norm = (s) => s.toLocaleLowerCase('pt-BR').normalize('NFD').replace(/[̀-ͯ]/g, '');
  const match = state.drivers.find((d) => norm(d.name) === norm(name));
  if (match && match.active) return match;
  if (match && !match.active) throw new Error(`${match.name} está com o cadastro desativado. Reative em Cadastros.`);
  const created = await api.post('/drivers', { name });
  state.drivers.push(created);
  fillDatalists();
  toast(`${created.name} foi adicionado(a) aos cadastros.`);
  return created;
}

// ---------- Retirar uma reserva ----------

function openStartForm(t) {
  const v = state.vehicles.find((x) => x.id === t.vehicle_id);
  const body = openSheet(`
    <form class="ficha" id="f-start" novalidate>
      ${fichaHead('Ficha de controle', 'Retirada da reserva', t.id)}
      ${tripSummary(t)}
      <div class="grid">
        <label class="f c2"><span>Horário de saída</span><input type="datetime-local" name="at" value="${toInput(new Date())}"></label>
        <label class="f c2"><span>Km na saída</span><input type="number" name="odometer_start" min="0" inputmode="numeric" value="${v?.odometer ?? ''}"></label>
        <div class="f c4"><span class="lbl">Combustível na saída</span>${fuelPicker('fuel_start', null)}</div>
      </div>
      <p class="form-error" role="alert" hidden></p>
      <footer class="ficha-foot">
        <button type="button" class="btn btn-ghost" data-close>Cancelar</button>
        <button type="submit" class="btn btn-go">Confirmar saída</button>
      </footer>
    </form>`);
  const form = $('#f-start', body);
  form.at.addEventListener('input', () => { form.at.dataset.touched = '1'; });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    submitting(form, async () => {
      const fuel = form.querySelector('[name=fuel_start]:checked');
      const saved = await api.post(`/trips/${t.id}/start`, {
        at: form.at.dataset.touched ? fromInput(form.at.value) : null,
        odometer_start: form.odometer_start.value === '' ? null : Number(form.odometer_start.value),
        fuel_start: fuel ? Number(fuel.value) : null,
      });
      closeSheet();
      toast(`Saída registrada: ${saved.vehicle_plate} com ${firstName(saved.driver_name)}.`, 'ok');
      await reload();
    });
  });
}

// ---------- Retorno ----------

function openReturnForm(t) {
  const body = openSheet(`
    <form class="ficha" id="f-return" novalidate>
      ${fichaHead('Ficha de controle', 'Retorno de veículo', t.id)}
      ${tripSummary(t)}
      <div class="grid">
        <label class="f c2"><span>1 · Horário de chegada</span><input type="datetime-local" name="at" value="${toInput(new Date())}"></label>
        <div class="f c2"><label><span>2 · Km na chegada</span>
          <input type="number" name="odometer_end" min="${t.odometer_start ?? 0}" inputmode="numeric" placeholder="${t.odometer_start ?? ''}"></label>
          <output class="km-out" name="km_out"></output></div>
        <div class="f c4"><span class="lbl">3 · Combustível na chegada</span>${fuelPicker('fuel_end', null)}</div>
        <label class="f c4"><span>4 · Ocorrências</span>
          <textarea name="return_notes" rows="3" placeholder="avarias, multas, abastecimento, objetos esquecidos… (opcional)"></textarea></label>
      </div>
      <p class="form-error" role="alert" hidden></p>
      <footer class="ficha-foot">
        <button type="button" class="btn btn-ghost" data-close>Cancelar</button>
        <button type="submit" class="btn btn-go">Registrar retorno</button>
      </footer>
    </form>`);
  const form = $('#f-return', body);
  form.at.addEventListener('input', () => { form.at.dataset.touched = '1'; });
  form.odometer_end.addEventListener('input', () => {
    const d = Number(form.odometer_end.value) - (t.odometer_start ?? 0);
    form.km_out.textContent = form.odometer_end.value && t.odometer_start != null
      ? (d >= 0 ? `rodou ${d.toLocaleString('pt-BR')} km` : 'menor que o km de saída') : '';
    form.km_out.classList.toggle('bad', d < 0);
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    submitting(form, async () => {
      if (form.odometer_end.value === '') throw new Error('Informe o km na chegada (painel do veículo).');
      const fuel = form.querySelector('[name=fuel_end]:checked');
      const saved = await api.post(`/trips/${t.id}/finish`, {
        at: form.at.dataset.touched ? fromInput(form.at.value) : null,
        odometer_end: Number(form.odometer_end.value),
        fuel_end: fuel ? Number(fuel.value) : null,
        return_notes: form.return_notes.value.trim(),
      });
      closeSheet();
      toast(`${saved.vehicle_plate} de volta ao pátio · ${saved.distance ?? 0} km rodados.`, 'ok');
      await reload();
    });
  });
}

const fuelCell = (f) => (f == null ? '—' : `${fuelGauge(f)} <small>${fuelLabel(f)}</small>`);

function tripSummary(t) {
  return `<div class="summary">
    ${plate(t.vehicle_plate, 'sm')}
    <dl>
      <div><dt>Quem</dt><dd>${esc(t.driver_name)}</dd></div>
      <div><dt>Destino</dt><dd>${esc(t.destination)}</dd></div>
      <div><dt>${t.actual_departure ? 'Saiu' : 'Saída prevista'}</dt><dd class="mono">${when(t.actual_departure || t.planned_departure)}${t.odometer_start != null ? ` · ${km(t.odometer_start)}` : ''}</dd></div>
      <div><dt>Retorno previsto</dt><dd class="mono">${when(t.planned_return)}</dd></div>
    </dl>
  </div>`;
}

// ---------- Detalhe ----------

async function openDetail(id) {
  let t;
  try { t = await api.get(`/trips/${id}`); } catch (e) { handleError(e); return; }
  const now = new Date();
  const ph = phase(t, now);
  const row = (k, v, cls = '') => `<div class="${cls}"><dt>${k}</dt><dd>${v}</dd></div>`;
  const late = t.late_minutes > 0 && ['overdue', 'late', 'pending'].includes(ph)
    ? ` <em class="late">${ph === 'pending' ? 'retirada atrasada' : 'atraso'} ${duration(t.late_minutes)}</em>` : '';
  const actions = {
    scheduled: `<button class="btn btn-ghost" data-act="cancel-trip" data-trip="${t.id}">Cancelar reserva</button>
                <button class="btn" data-act="edit-trip" data-trip="${t.id}">Editar</button>
                <button class="btn btn-go" data-act="start" data-trip="${t.id}">Retirar o carro</button>`,
    in_progress: `<button class="btn" data-act="edit-trip" data-trip="${t.id}">Editar / estender</button>
                  <button class="btn btn-go" data-act="return" data-trip="${t.id}">Registrar retorno</button>`,
    completed: `<button class="btn btn-ghost" data-act="del-trip" data-trip="${t.id}">Excluir registro</button>`,
    cancelled: `<button class="btn btn-ghost" data-act="del-trip" data-trip="${t.id}">Excluir registro</button>`,
  }[t.status];

  openSheet(`
    <article class="ficha detail">
      ${fichaHead(`${esc(t.vehicle_model)}`, `${PHASE_LABEL[ph]}`, t.id)}
      <div class="detail-top">
        ${plate(t.vehicle_plate)}
        <span class="st st-${ph} big">${PHASE_LABEL[ph]}</span>${late}
      </div>
      <dl class="carbon">
        ${row('Quem levou', `${esc(t.driver_name)}${t.driver_department ? ` <small>· ${esc(t.driver_department)}</small>` : ''}`, 'c2')}
        ${row('Passageiros', t.passengers || 'nenhum')}
        ${row('Registrado em', `<span class="mono">${fullDate(t.created_at)}</span>`)}
        ${row('Destino', esc(t.destination), 'c2')}
        ${row('Finalidade', esc(t.purpose) || '—', 'c2')}
        ${row('Saída prevista', `<span class="mono">${fullDate(t.planned_departure)}</span>`)}
        ${row('Saída real', t.actual_departure ? `<span class="mono">${fullDate(t.actual_departure)}</span>` : '—')}
        ${row('Retorno previsto', `<span class="mono">${fullDate(t.planned_return)}</span>`)}
        ${row('Retorno real', t.actual_return ? `<span class="mono">${fullDate(t.actual_return)}</span>` : '—')}
        ${row('Km saída', `<span class="mono">${km(t.odometer_start)}</span>`)}
        ${row('Km chegada', `<span class="mono">${km(t.odometer_end)}</span>`)}
        ${row('Rodados', `<span class="mono">${km(t.distance)}</span>`)}
        ${row('Combustível', `${fuelCell(t.fuel_start)} <span class="arrow">→</span> ${fuelCell(t.fuel_end)}`)}
        ${row('Observações', esc(t.notes) || '—', 'c4')}
        ${t.status === 'completed' ? row('Ocorrências no retorno', esc(t.return_notes) || 'nenhuma', 'c4') : ''}
      </dl>
      <footer class="ficha-foot">${actions}</footer>
    </article>`, { wide: true });
}

// ---------- Veículo ----------

function openVehicleForm(v) {
  const body = openSheet(`
    <form class="ficha" id="f-vehicle" novalidate>
      ${fichaHead('Cadastro', v ? 'Editar veículo' : 'Novo veículo')}
      <div class="grid">
        <label class="f c2"><span>Placa</span><input name="plate" required maxlength="8" autocapitalize="characters" placeholder="ABC1D23" value="${esc(v?.plate || '')}"></label>
        <label class="f c2"><span>Modelo</span><input name="model" required placeholder="ex.: Fiat Strada" value="${esc(v?.model || '')}"></label>
        <label class="f c2"><span>Cor</span><input name="color" placeholder="ex.: Branco" value="${esc(v?.color || '')}"></label>
        <label class="f c2"><span>Km atual (hodômetro)</span><input type="number" name="odometer" min="0" inputmode="numeric" value="${v?.odometer ?? 0}"></label>
        <label class="f c4"><span>Observações</span><textarea name="notes" rows="2" placeholder="revisão, seguro, restrições…">${esc(v?.notes || '')}</textarea></label>
        ${v ? `<label class="f c4 check"><input type="checkbox" name="active" ${v.active ? 'checked' : ''}> Disponível para uso (ativo)</label>` : ''}
      </div>
      <p class="form-error" role="alert" hidden></p>
      <footer class="ficha-foot">
        <button type="button" class="btn btn-ghost" data-close>Cancelar</button>
        <button type="submit" class="btn btn-go">Salvar</button>
      </footer>
    </form>`);
  const form = $('#f-vehicle', body);
  form.plate.addEventListener('input', () => { form.plate.value = form.plate.value.toUpperCase(); });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    submitting(form, async () => {
      const payload = {
        plate: form.plate.value, model: form.model.value, color: form.color.value,
        odometer: Number(form.odometer.value || 0), notes: form.notes.value,
        active: v ? form.active.checked : true,
      };
      const saved = v ? await api.put(`/vehicles/${v.id}`, payload) : await api.post('/vehicles', payload);
      closeSheet();
      toast(`Veículo ${saved.plate} salvo.`, 'ok');
      await reload();
    });
  });
}

// ---------- Motorista ----------

function openDriverForm(d) {
  const body = openSheet(`
    <form class="ficha" id="f-driver" novalidate>
      ${fichaHead('Cadastro', d ? 'Editar pessoa' : 'Nova pessoa')}
      <div class="grid">
        <label class="f c4"><span>Nome</span><input name="name" required value="${esc(d?.name || '')}"></label>
        <label class="f c2"><span>Setor</span><input name="department" value="${esc(d?.department || '')}"></label>
        <label class="f c2"><span>Telefone</span><input name="phone" type="tel" value="${esc(d?.phone || '')}"></label>
        <label class="f c2"><span>CNH (nº ou categoria)</span><input name="license" value="${esc(d?.license || '')}"></label>
        ${d ? `<label class="f c2 check"><input type="checkbox" name="active" ${d.active ? 'checked' : ''}> Pode retirar veículos (ativo)</label>` : ''}
      </div>
      <p class="form-error" role="alert" hidden></p>
      <footer class="ficha-foot">
        <button type="button" class="btn btn-ghost" data-close>Cancelar</button>
        <button type="submit" class="btn btn-go">Salvar</button>
      </footer>
    </form>`);
  const form = $('#f-driver', body);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    submitting(form, async () => {
      const payload = {
        name: form.name.value, department: form.department.value, phone: form.phone.value,
        license: form.license.value, active: d ? form.active.checked : true,
      };
      const saved = d ? await api.put(`/drivers/${d.id}`, payload) : await api.post('/drivers', payload);
      closeSheet();
      toast(`${saved.name} salvo(a).`, 'ok');
      await reload();
    });
  });
}

// ---------- Confirmação ----------

function confirmSheet(title, text, okLabel = 'Confirmar') {
  return new Promise((resolve) => {
    const body = openSheet(`
      <form class="ficha confirm" method="dialog">
        ${fichaHead('Confirmação', title)}
        <p>${text}</p>
        <footer class="ficha-foot">
          <button type="button" class="btn btn-ghost" data-answer="0">Voltar</button>
          <button type="button" class="btn btn-stop" data-answer="1">${okLabel}</button>
        </footer>
      </form>`);
    const done = (v) => { sheet().removeEventListener('close', onClose); resolve(v); };
    const onClose = () => done(false);
    sheet().addEventListener('close', onClose);
    body.addEventListener('click', (e) => {
      const b = e.target.closest('[data-answer]');
      if (!b) return;
      done(b.dataset.answer === '1');
      closeSheet();
    });
  });
}

// ---------- Configurações ----------

function openSettings(message = '') {
  if (inClaude && api.mode !== 'remote') {
    const text = {
      shared: '<b>Diário compartilhado.</b> Veículos, pessoas e registros ficam no banco desta página e aparecem na hora para todos que têm acesso. Para outras pessoas registrarem, compartilhe a página com acesso de Colaborador. Quem tem só leitura consulta, mas não registra.',
      local: '<b>Modo demonstração.</b> Sem acesso ao banco compartilhado, os registros ficam só neste navegador.',
      offline: '<b>Sem conexão</b> com o banco compartilhado.',
    }[api.mode];
    openSheet(`
      <div class="ficha">
        ${fichaHead('Configuração', 'Onde ficam os dados')}
        ${message ? `<p class="form-error">${esc(message)}</p>` : ''}
        <p class="help">${text}</p>
        <p class="help">Para hospedar por conta própria (GitHub Pages + servidor Rust), use o código-fonte do projeto.</p>
        ${api.mode === 'local' ? `<div class="local-tools">
          <span>Dados locais:</span>
          <button type="button" class="btn btn-sm" data-local="reset">Restaurar exemplo</button>
          <button type="button" class="btn btn-sm btn-ghost" data-local="wipe">Apagar tudo</button>
        </div>` : ''}
        <footer class="ficha-foot"><button type="button" class="btn btn-go" data-close>Fechar</button></footer>
      </div>`).firstElementChild.addEventListener('click', localToolsHandler);
    return;
  }
  const s = loadSettings();
  const url = s.apiUrl ?? window.DIARIO_CONFIG?.apiUrl ?? '';
  const body = openSheet(`
    <form class="ficha" id="f-settings" novalidate>
      ${fichaHead('Configuração', 'Servidor')}
      ${message ? `<p class="form-error">${esc(message)}</p>` : ''}
      <p class="help">Situação atual: <b>${{ remote: `conectado a ${esc(api.base)}`, local: 'modo local (só este navegador)', offline: `sem acesso a ${esc(api.base)}` }[api.mode]}</b></p>
      <div class="grid">
        <label class="f c4"><span>Endereço do servidor</span>
          <input name="apiUrl" type="url" placeholder="https://seu-servidor.onrender.com" value="${esc(url)}">
          <small>Deixe vazio para usar o modo local.</small></label>
        <label class="f c4"><span>Chave de acesso</span>
          <input name="accessKey" type="password" autocomplete="off" value="${esc(s.accessKey || '')}">
          <small>A mesma definida em <code>ACCESS_KEY</code> no servidor. Fica salva só neste navegador.</small></label>
      </div>
      ${api.mode === 'local' ? `<div class="local-tools">
        <span>Dados locais:</span>
        <button type="button" class="btn btn-sm" data-local="reset">Restaurar exemplo</button>
        <button type="button" class="btn btn-sm btn-ghost" data-local="wipe">Apagar tudo</button>
      </div>` : ''}
      <p class="form-error" role="alert" hidden></p>
      <footer class="ficha-foot">
        <button type="button" class="btn btn-ghost" data-close>Fechar</button>
        <button type="submit" class="btn btn-go">Salvar e conectar</button>
      </footer>
    </form>`);
  const form = $('#f-settings', body);
  form.addEventListener('click', localToolsHandler);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    submitting(form, async () => {
      saveSettings({ apiUrl: form.apiUrl.value.trim().replace(/\/+$/, ''), accessKey: form.accessKey.value.trim() });
      closeSheet();
      await connect();
    });
  });
}

async function localToolsHandler(e) {
  const b = e.target.closest('[data-local]');
  if (!b) return;
  const wipe = b.dataset.local === 'wipe';
  const ok = await confirmSheet(wipe ? 'Apagar dados locais' : 'Restaurar exemplo',
    wipe ? 'Todos os veículos, pessoas e registros salvos neste navegador serão apagados.'
      : 'Os dados deste navegador serão substituídos pelos dados de exemplo.', wipe ? 'Apagar' : 'Restaurar');
  if (!ok) return;
  if (wipe) LocalServer.wipe(); else LocalServer.reset();
  await connect();
}

// ======================================================================
// Eventos
// ======================================================================

function bindEvents() {
  $('.tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-view]');
    if (b) showView(b.dataset.view);
  });
  $('#conn').addEventListener('click', () => openSettings());
  window.addEventListener('hashchange', () => {
    const v = location.hash.replace('#', '');
    if (v !== state.view && $(`main .view[data-view="${v}"]`)) showView(v);
  });

  document.addEventListener('click', onAction);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('[data-act][tabindex]')) onAction(e);
  });

  sheet().addEventListener('click', (e) => {
    if (e.target === sheet() || e.target.closest('[data-close]')) closeSheet();
  });

  // quadro do dia
  $('#view-quadro').addEventListener('click', (e) => {
    const nav = e.target.closest('[data-day]');
    if (nav) {
      const n = Number(nav.dataset.day);
      state.day = n === 0 ? startOfDay() : startOfDay(addMinutes(state.day, n * 24 * 60 + 60));
      state.scrolledBoard = false;
      loadBoard().catch(handleError);
      return;
    }
    const lane = e.target.closest('.b-lane');
    if (lane && !e.target.closest('.blk')) {
      const rect = lane.getBoundingClientRect();
      const minutes = Math.floor(((e.clientX - rect.left) / HOUR_W) * 4) * 15;
      let start = addMinutes(state.day, minutes);
      if (start < new Date()) start = roundUp15(new Date());
      openTripForm({ mode: 'schedule', vehicleId: Number(lane.dataset.vehicle), start });
    }
  });
  $('#day-pick').addEventListener('change', (e) => {
    if (!e.target.value) return;
    state.day = startOfDay(new Date(e.target.value + 'T00:00'));
    state.scrolledBoard = false;
    loadBoard().catch(handleError);
  });

  // livro
  const refilter = debounce(() => loadLedger().catch(handleError), 300);
  $('#filters').addEventListener('input', refilter);
  $('#filters').addEventListener('submit', (e) => e.preventDefault());
  $('#export-csv').addEventListener('click', () => exportCsv().catch(handleError));
  $('#res-vehicle').addEventListener('change', () => loadReservations().catch(handleError));
}

async function onAction(e) {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act;
  const tripId = Number(el.dataset.trip);
  const id = Number(el.dataset.id);
  const vehicleId = el.dataset.vehicle ? Number(el.dataset.vehicle) : undefined;
  try {
    switch (act) {
      case 'checkout': openTripForm({ mode: 'now', vehicleId }); break;
      case 'schedule': openTripForm({ mode: 'schedule', vehicleId }); break;
      case 'detail': await openDetail(tripId); break;
      case 'return': openReturnForm(await api.get(`/trips/${tripId}`)); break;
      case 'start': openStartForm(await api.get(`/trips/${tripId}`)); break;
      case 'edit-trip': openTripForm({ trip: await api.get(`/trips/${tripId}`) }); break;
      case 'cancel-trip':
        if (await confirmSheet('Cancelar reserva', `A reserva nº ${pad5(tripId)} será cancelada e o veículo fica livre nesse horário.`, 'Cancelar reserva')) {
          await api.post(`/trips/${tripId}/cancel`);
          toast('Reserva cancelada.');
          await reload();
        }
        break;
      case 'del-trip':
        if (await confirmSheet('Excluir registro', `O registro nº ${pad5(tripId)} será apagado do livro. Isso não pode ser desfeito.`, 'Excluir')) {
          await api.del(`/trips/${tripId}`);
          toast('Registro excluído.');
          await reload();
        }
        break;
      case 'new-vehicle': openVehicleForm(); break;
      case 'edit-vehicle': openVehicleForm(state.vehicles.find((v) => v.id === id)); break;
      case 'del-vehicle': {
        const v = state.vehicles.find((x) => x.id === id);
        if (await confirmSheet('Remover veículo', `Remover <b>${esc(v.plate)} — ${esc(v.model)}</b>? Se ele tiver histórico, será apenas desativado e as reservas futuras serão canceladas.`, 'Remover')) {
          const r = await api.del(`/vehicles/${id}`);
          toast(r.archived ? `${v.plate} desativado (histórico mantido).` : `${v.plate} removido.`);
          await reload();
        }
        break;
      }
      case 'new-driver': openDriverForm(); break;
      case 'edit-driver': openDriverForm(state.drivers.find((d) => d.id === id)); break;
      case 'del-driver': {
        const d = state.drivers.find((x) => x.id === id);
        if (await confirmSheet('Remover pessoa', `Remover <b>${esc(d.name)}</b>? Se houver histórico, o cadastro será apenas desativado.`, 'Remover')) {
          const r = await api.del(`/drivers/${id}`);
          toast(r.archived ? `${d.name} desativado(a) (histórico mantido).` : `${d.name} removido(a).`);
          await reload();
        }
        break;
      }
      case 'settings': openSettings(); break;
      case 'reconnect': await connect(); break;
      case 'dismiss-banner':
        try { localStorage.setItem('diario.banner.local', '1'); } catch { /* ok */ }
        $('#banner').hidden = true;
        break;
    }
  } catch (err) { handleError(err); }
}

// ======================================================================
// Avisos
// ======================================================================

function handleError(e) {
  console.error(e);
  if (e instanceof ApiError && e.status === 401) { openSettings('A chave de acesso é necessária ou está incorreta.'); return; }
  toast(e?.message || 'Algo deu errado.', 'err');
}

function toast(msg, kind = '') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.innerHTML = `<span>${esc(msg)}</span>`;
  $('#toasts').append(el);
  setTimeout(() => el.classList.add('bye'), 4200);
  setTimeout(() => el.remove(), 4700);
}

boot();
