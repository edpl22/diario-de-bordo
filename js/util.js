// Utilitários de formatação e datas (pt-BR, horário local do navegador)

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

const pad = (n) => String(n).padStart(2, '0');
const DIAS = ['DOM', 'SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SÁB'];
const MESES = ['JAN', 'FEV', 'MAR', 'ABR', 'MAI', 'JUN', 'JUL', 'AGO', 'SET', 'OUT', 'NOV', 'DEZ'];

export const toDate = (v) => (v instanceof Date ? v : new Date(v));

export function hhmm(v) {
  if (!v) return '--:--';
  const d = toDate(v);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function ddmm(v) {
  const d = toDate(v);
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;
}

export function sameDay(a, b) {
  a = toDate(a); b = toDate(b);
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** "14:30" se for hoje, "ontem 14:30", "amanhã 09:00" ou "16/12 14:30" */
export function when(v) {
  if (!v) return '—';
  const d = toDate(v);
  const today = new Date();
  if (sameDay(d, today)) return hhmm(d);
  const y = new Date(today); y.setDate(y.getDate() - 1);
  if (sameDay(d, y)) return `ontem ${hhmm(d)}`;
  const t = new Date(today); t.setDate(t.getDate() + 1);
  if (sameDay(d, t)) return `amanhã ${hhmm(d)}`;
  return `${ddmm(d)} ${hhmm(d)}`;
}

export function fullDate(v) {
  const d = toDate(v);
  return `${ddmm(d)}/${d.getFullYear()} ${hhmm(d)}`;
}

export function dayLabel(d) {
  return `${DIAS[d.getDay()]} ${pad(d.getDate())} ${MESES[d.getMonth()]}`;
}

export function longDay(d) {
  return d.toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' });
}

/** valor para <input type="datetime-local"> */
export function toInput(v) {
  const d = toDate(v);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function toDateInput(v) {
  const d = toDate(v);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function fromInput(v) {
  if (!v) return null;
  const d = new Date(v);
  return isNaN(d) ? null : d.toISOString();
}

export function startOfDay(d = new Date()) {
  const x = new Date(d); x.setHours(0, 0, 0, 0); return x;
}

export function addMinutes(d, m) {
  return new Date(toDate(d).getTime() + m * 60000);
}

/** arredonda para os próximos 15 min */
export function roundUp15(d = new Date()) {
  const x = new Date(d); x.setSeconds(0, 0);
  const m = x.getMinutes();
  x.setMinutes(m + ((15 - (m % 15)) % 15));
  return x;
}

export function duration(min) {
  min = Math.max(0, Math.round(min));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60), m = min % 60;
  if (h >= 48) return `${Math.floor(h / 24)} dias`;
  return m ? `${h}h${pad(m)}` : `${h}h`;
}

export const km = (n) => (n == null ? '—' : `${Number(n).toLocaleString('pt-BR')} km`);

export const FUEL = ['Vazio', '¼', '½', '¾', 'Cheio'];
export const fuelLabel = (f) => (f == null ? '—' : FUEL[f]);

export function fuelGauge(f) {
  if (f == null) return '<span class="muted">—</span>';
  let bars = '';
  for (let i = 1; i <= 4; i++) bars += `<i class="${i <= f ? 'on' : ''}"></i>`;
  return `<span class="fuel-mini" title="Combustível: ${FUEL[f]}">${bars}</span>`;
}

// ---------- Placa Mercosul ----------
export function plate(p, size = '') {
  return `<span class="plate ${size}" aria-label="Placa ${esc(p)}">
    <span class="plate-band"><span class="plate-mc"></span><span>BRASIL</span><span class="plate-flag"></span></span>
    <span class="plate-num">${esc(p)}</span>
  </span>`;
}

// ---------- Situação da saída (derivada no navegador para ficar sempre atual) ----------
export function phase(t, now = new Date()) {
  const pr = new Date(t.planned_return);
  switch (t.status) {
    case 'scheduled': return now > new Date(t.planned_departure) ? 'pending' : 'scheduled';
    case 'in_progress': return now > pr ? 'overdue' : 'out';
    case 'completed': return t.actual_return && new Date(t.actual_return) - pr > 5 * 60000 ? 'late' : 'done';
    default: return 'cancelled';
  }
}

export const PHASE_LABEL = {
  scheduled: 'Reservado',
  pending: 'Saída pendente',
  out: 'Em rota',
  overdue: 'Atrasado',
  done: 'Devolvido',
  late: 'Devolvido c/ atraso',
  cancelled: 'Cancelada',
};

export const tripStart = (t) => t.actual_departure || t.planned_departure;
export function tripEnd(t, now = new Date()) {
  if (t.actual_return) return t.actual_return;
  if (t.status === 'in_progress') return new Date(Math.max(new Date(t.planned_return), now)).toISOString();
  return t.planned_return;
}

export function initials(name) {
  return String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((s) => s[0]).join('').toUpperCase();
}

export function debounce(fn, ms = 250) {
  let h;
  return (...a) => { clearTimeout(h); h = setTimeout(() => fn(...a), ms); };
}
