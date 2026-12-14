// Modo compartilhado: quando o site roda como página do Claude, os dados ficam
// no banco da própria página (capability "db") e todos que abrem o link veem
// e registram os mesmos veículos, pessoas e saídas. As regras são as mesmas do
// modo local (LocalServer), que espelham o backend Rust.
import { LocalServer } from './local.js';

const COLS = ['vehicles', 'drivers', 'trips'];
const STATUSES = new Set(['scheduled', 'in_progress', 'completed', 'cancelled']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const int = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));
const str = (v) => (v == null ? '' : String(v));
const isoOrNull = (v) => (v && !isNaN(new Date(v)) ? String(v) : null);

// Dados do banco são de outras pessoas: normaliza tipos antes de usar.
function clean(col, d) {
  if (col === 'vehicles') {
    return {
      id: int(d.id), plate: str(d.plate), model: str(d.model), color: str(d.color),
      odometer: int(d.odometer) ?? 0, active: d.active !== false, notes: str(d.notes), created_at: str(d.created_at),
    };
  }
  if (col === 'drivers') {
    return {
      id: int(d.id), name: str(d.name), department: str(d.department), phone: str(d.phone),
      license: str(d.license), active: d.active !== false, created_at: str(d.created_at),
    };
  }
  const fuel = (f) => { const n = int(f); return n != null && n >= 0 && n <= 4 ? n : null; };
  return {
    id: int(d.id), vehicle_id: int(d.vehicle_id), driver_id: int(d.driver_id),
    destination: str(d.destination), purpose: str(d.purpose), passengers: int(d.passengers) ?? 0,
    planned_departure: isoOrNull(d.planned_departure), planned_return: isoOrNull(d.planned_return),
    actual_departure: isoOrNull(d.actual_departure), actual_return: isoOrNull(d.actual_return),
    odometer_start: int(d.odometer_start), odometer_end: int(d.odometer_end),
    fuel_start: fuel(d.fuel_start), fuel_end: fuel(d.fuel_end),
    notes: str(d.notes), return_notes: str(d.return_notes),
    status: STATUSES.has(d.status) ? d.status : 'cancelled',
    created_at: str(d.created_at), updated_at: str(d.updated_at),
  };
}

function rows(col, snap) {
  const list = snap.docs.map((doc) => clean(col, doc.data() || {})).filter((x) => x.id != null);
  if (col !== 'trips') return list;
  // descarta saídas que apontam para cadastros inexistentes ou sem datas
  return list.filter((t) => t.vehicle_id != null && t.driver_id != null && t.planned_departure && t.planned_return);
}

function writeError(e) {
  const code = e?.code;
  if (code === 'invalid_argument') {
    return Object.assign(new Error('Seu acesso a este diário é só de leitura. Peça ao dono acesso de Colaborador para registrar.'), { status: 403 });
  }
  if (code === 'quota_exceeded') {
    return Object.assign(new Error('O banco de dados do diário está cheio. Exclua registros antigos para continuar.'), { status: 507 });
  }
  return Object.assign(new Error('Não foi possível salvar agora. Verifique a conexão e tente de novo.'), { status: 503 });
}

export class SharedServer extends LocalServer {
  load() { return { seq: 1, vehicles: [], drivers: [], trips: [] }; }
  save() { /* gravação acontece em persist() */ }

  static async open(store, onChange) {
    const s = new SharedServer();
    s.store = store;
    s.onChange = onChange;
    s.holder = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    s.ready = false;
    await s.subscribe();
    return s;
  }

  // Uma assinatura por coleção, aberta uma única vez.
  subscribe() {
    return new Promise((resolve, reject) => {
      const confirmed = new Set();
      const timer = setTimeout(() => reject(new Error('timeout')), 10000);
      for (const col of COLS) {
        this.store.collection(col).onSnapshot((snap) => {
          this.db[col] = rows(col, snap);
          if (!snap.metadata.fromCache) confirmed.add(col);
          if (!this.ready && confirmed.size === COLS.length) {
            this.ready = true;
            clearTimeout(timer);
            resolve();
          } else if (this.ready && !this.busy) {
            this.onChange?.();
          }
        }, (e) => {
          clearTimeout(timer);
          if (!this.ready) reject(e);
          else this.onChange?.(e);
        });
      }
    });
  }

  nextId() {
    let max = 0;
    for (const col of COLS) for (const x of this.db[col]) if (x.id > max) max = x.id;
    return max + 1;
  }

  // Trava cooperativa curta: evita que duas pessoas gravem ao mesmo tempo
  // (mesmo número de registro ou duas reservas no mesmo horário).
  async lock() {
    const ref = this.store.doc('meta/lock');
    for (let i = 0; i < 25; i++) {
      let r;
      try { r = await ref.acquire({ holder: this.holder, ttlMs: 1500 }); } catch (e) { throw writeError(e); }
      if (r.acquired) return;
      await sleep(250 + Math.random() * 250);
    }
    throw Object.assign(new Error('Outra pessoa está registrando agora. Tente de novo em instantes.'), { status: 409 });
  }

  // Leitura confirmada pelo banco, logo antes de aplicar as regras.
  async refresh() {
    const snaps = await Promise.all(COLS.map((c) => this.store.collection(c).get()));
    COLS.forEach((c, i) => { this.db[c] = rows(c, snaps[i]); });
  }

  keyed() {
    const m = new Map();
    for (const col of COLS) for (const x of this.db[col]) m.set(`${col}/${x.id}`, JSON.stringify(x));
    return m;
  }

  async persist(before) {
    const after = this.keyed();
    for (const [path, json] of after) {
      if (before.get(path) !== json) await this.store.doc(path).set(JSON.parse(json));
    }
    for (const path of before.keys()) {
      if (!after.has(path)) await this.store.doc(path).delete();
    }
  }

  async handle(method, fullPath, body) {
    if (method === 'GET') return super.handle(method, fullPath, body);
    this.busy = true;
    try {
      await this.lock();
      try { await this.refresh(); } catch (e) { throw writeError(e); }
      const before = this.keyed();
      const backup = structuredClone(this.db);
      let res;
      try {
        res = await super.handle(method, fullPath, body);
      } catch (e) {
        this.db = backup;
        throw e;
      }
      try {
        await this.persist(before);
      } catch (e) {
        this.db = backup;
        throw writeError(e);
      }
      return res;
    } finally {
      this.busy = false;
      this.onChange?.();
    }
  }
}
