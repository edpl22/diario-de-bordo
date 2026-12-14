// Modo local: mesma API do servidor Rust, gravando no localStorage.
// Serve para usar o site direto do GitHub Pages sem servidor (um único navegador)
// e como demonstração. As regras espelham backend/src/trips.rs.

const STORE_KEY = 'diario.local.v1';

const err = (status, error, conflict) => Object.assign(new Error(error), { status, conflict, error });
const bad = (m) => err(400, m);
const iso = (d) => new Date(d).toISOString().replace(/\.\d{3}Z$/, 'Z');
const now = () => new Date();

export function normalizePlate(raw) {
  const p = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!/^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/.test(p)) {
    throw bad(`Placa "${String(raw).trim()}" inválida. Use o formato ABC1234 ou ABC1D23.`);
  }
  return p;
}

export class LocalServer {
  constructor() {
    this.db = this.load();
  }

  load() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) return JSON.parse(raw);
    } catch { /* recria */ }
    const db = seed();
    try { localStorage.setItem(STORE_KEY, JSON.stringify(db)); } catch { /* sem armazenamento */ }
    return db;
  }

  save() { try { localStorage.setItem(STORE_KEY, JSON.stringify(this.db)); } catch { /* sem armazenamento */ } }

  static reset() { localStorage.removeItem(STORE_KEY); }
  static wipe() {
    localStorage.setItem(STORE_KEY, JSON.stringify({ seq: 1, vehicles: [], drivers: [], trips: [] }));
  }

  nextId() { return this.db.seq++; }

  async handle(method, fullPath, body) {
    // pequena latência para o comportamento ficar parecido com o remoto
    await new Promise((r) => setTimeout(r, 30));
    const [path, query = ''] = fullPath.split('?');
    const q = Object.fromEntries(new URLSearchParams(query));
    const parts = path.split('/').filter(Boolean);
    const id = parts[1] ? Number(parts[1]) : null;
    const res = this.route(method, parts, id, q, body);
    this.save();
    return structuredClone(res);
  }

  route(method, [res, , action], id, q, body) {
    const all = ['1', 'true', 'sim'].includes(q.all);
    switch (`${method} ${res}${id ? '/:id' : ''}${action ? '/' + action : ''}`) {
      case 'GET health': return { ok: true, service: 'local', auth_required: false };
      case 'GET overview': return this.overview();
      case 'GET vehicles': return this.listVehicles(all);
      case 'POST vehicles': return this.saveVehicle(null, body);
      case 'PUT vehicles/:id': return this.saveVehicle(id, body);
      case 'DELETE vehicles/:id': return this.deleteVehicle(id);
      case 'GET drivers': return this.listDrivers(all);
      case 'POST drivers': return this.saveDriver(null, body);
      case 'PUT drivers/:id': return this.saveDriver(id, body);
      case 'DELETE drivers/:id': return this.deleteDriver(id);
      case 'GET trips': return this.listTrips(q);
      case 'GET trips/:id': return this.view(this.trip(id));
      case 'POST trips': return this.createTrip(body);
      case 'PUT trips/:id': return this.updateTrip(id, body);
      case 'DELETE trips/:id': this.trip(id); this.db.trips = this.db.trips.filter((t) => t.id !== id); return { ok: true };
      case 'POST trips/:id/start': return this.startTrip(id, body || {});
      case 'POST trips/:id/finish': return this.finishTrip(id, body || {});
      case 'POST trips/:id/cancel': return this.cancelTrip(id);
      default: throw err(404, 'Rota não encontrada.');
    }
  }

  // ---------- veículos ----------
  vehicle(id) {
    const v = this.db.vehicles.find((x) => x.id === Number(id));
    if (!v) throw err(404, `Veículo #${id} não encontrado.`);
    return v;
  }
  listVehicles(all) {
    return this.db.vehicles
      .filter((v) => all || v.active)
      .sort((a, b) => (b.active - a.active) || a.model.localeCompare(b.model) || a.plate.localeCompare(b.plate));
  }
  saveVehicle(id, b = {}) {
    if (!String(b.model || '').trim()) throw bad('Informe o modelo do veículo.');
    const odometer = Number(b.odometer || 0);
    if (odometer < 0 || !Number.isFinite(odometer)) throw bad('A quilometragem não pode ser negativa.');
    const plate = normalizePlate(b.plate);
    if (this.db.vehicles.some((v) => v.plate === plate && v.id !== id)) throw err(409, `A placa ${plate} já está cadastrada.`);
    const data = {
      plate, model: b.model.trim(), color: (b.color || '').trim(), odometer: Math.round(odometer),
      active: b.active !== false, notes: (b.notes || '').trim(),
    };
    if (id) return Object.assign(this.vehicle(id), data);
    const v = { id: this.nextId(), ...data, created_at: iso(now()) };
    this.db.vehicles.push(v);
    return v;
  }
  deleteVehicle(id) {
    this.vehicle(id);
    const trips = this.db.trips.filter((t) => t.vehicle_id === id);
    if (trips.some((t) => t.status === 'in_progress')) throw err(409, 'O veículo está em rota. Registre o retorno antes de removê-lo.');
    if (trips.length) {
      trips.filter((t) => t.status === 'scheduled').forEach((t) => { t.status = 'cancelled'; t.updated_at = iso(now()); });
      this.vehicle(id).active = false;
      return { ok: true, archived: true };
    }
    this.db.vehicles = this.db.vehicles.filter((v) => v.id !== id);
    return { ok: true, archived: false };
  }

  // ---------- motoristas ----------
  driver(id) {
    const d = this.db.drivers.find((x) => x.id === Number(id));
    if (!d) throw err(404, `Motorista #${id} não encontrado.`);
    return d;
  }
  listDrivers(all) {
    return this.db.drivers.filter((d) => all || d.active)
      .sort((a, b) => (b.active - a.active) || a.name.localeCompare(b.name, 'pt-BR'));
  }
  saveDriver(id, b = {}) {
    const name = String(b.name || '').trim();
    if (name.length < 2) throw bad('Informe o nome de quem vai dirigir.');
    const data = {
      name, department: (b.department || '').trim(), phone: (b.phone || '').trim(),
      license: (b.license || '').trim(), active: b.active !== false,
    };
    if (id) return Object.assign(this.driver(id), data);
    const d = { id: this.nextId(), ...data, created_at: iso(now()) };
    this.db.drivers.push(d);
    return d;
  }
  deleteDriver(id) {
    this.driver(id);
    const trips = this.db.trips.filter((t) => t.driver_id === id);
    if (trips.some((t) => t.status === 'in_progress')) throw err(409, 'Essa pessoa está com um veículo agora. Registre o retorno antes de removê-la.');
    if (trips.length) { this.driver(id).active = false; return { ok: true, archived: true }; }
    this.db.drivers = this.db.drivers.filter((d) => d.id !== id);
    return { ok: true, archived: false };
  }

  // ---------- saídas ----------
  trip(id) {
    const t = this.db.trips.find((x) => x.id === Number(id));
    if (!t) throw err(404, `Registro #${id} não encontrado.`);
    return t;
  }

  view(t, at = now()) {
    const v = this.vehicle(t.vehicle_id), d = this.driver(t.driver_id);
    const mins = (a, b) => (a && b && new Date(b) > new Date(a) ? Math.floor((new Date(b) - new Date(a)) / 60000) : 0);
    let late = 0, overdue = false;
    if (t.status === 'scheduled') late = mins(t.planned_departure, at);
    if (t.status === 'in_progress') { late = mins(t.planned_return, at); overdue = at > new Date(t.planned_return); }
    if (t.status === 'completed') late = mins(t.planned_return, t.actual_return);
    return {
      ...t,
      vehicle_plate: v.plate, vehicle_model: v.model,
      driver_name: d.name, driver_department: d.department,
      distance: t.odometer_start != null && t.odometer_end != null ? t.odometer_end - t.odometer_start : null,
      overdue, late_minutes: late,
    };
  }

  listTrips(q) {
    const at = now();
    let list = this.db.trips.slice();
    if (q.vehicle_id) list = list.filter((t) => t.vehicle_id === Number(q.vehicle_id));
    if (q.driver_id) list = list.filter((t) => t.driver_id === Number(q.driver_id));
    if (q.status) {
      const set = new Set(q.status.split(','));
      list = list.filter((t) => set.has(t.status));
    }
    if (q.to) list = list.filter((t) => new Date(t.actual_departure || t.planned_departure) < new Date(q.to));
    if (q.from) list = list.filter((t) => t.status === 'in_progress' || new Date(t.actual_return || t.planned_return) >= new Date(q.from));
    let out = list.map((t) => this.view(t, at));
    if (q.q && q.q.trim()) {
      const s = q.q.trim().toLowerCase();
      out = out.filter((t) => [t.destination, t.purpose, t.driver_name, t.vehicle_plate, t.vehicle_model].some((f) => String(f).toLowerCase().includes(s)));
    }
    const key = (t) => new Date(t.actual_departure || t.planned_departure).getTime();
    out.sort((a, b) => key(b) - key(a) || b.id - a.id);
    return out.slice(0, Math.min(Math.max(Number(q.limit) || 500, 1), 5000));
  }

  validate(b) {
    const v = this.vehicle(b.vehicle_id);
    if (!v.active) throw bad(`O veículo ${v.plate} está desativado.`);
    const d = this.driver(b.driver_id);
    if (!d.active) throw bad(`${d.name} está com o cadastro desativado.`);
    if (!String(b.destination || '').trim()) throw bad('Informe o destino (local para onde o veículo vai).');
    const p = Number(b.passengers || 0);
    if (!(p >= 0 && p <= 60)) throw bad('Número de passageiros inválido.');
    if (b.fuel_start != null && !(b.fuel_start >= 0 && b.fuel_start <= 4)) throw bad('Nível de combustível inválido.');
    if (!b.planned_return || isNaN(new Date(b.planned_return))) throw bad('Informe o retorno previsto.');
  }

  conflictErr(t, verb) {
    const x = this.view(t);
    return err(409, `O veículo ${x.vehicle_plate} ${verb} ${x.driver_name} (registro nº ${x.id}).`, {
      trip_id: x.id, driver_name: x.driver_name, status: x.status,
      from: x.actual_departure || x.planned_departure, to: x.planned_return,
    });
  }

  checkConflict(vehicleId, start, end, except, at) {
    start = new Date(start); end = new Date(end);
    const busy = this.db.trips.find((t) => t.vehicle_id === vehicleId && t.status === 'in_progress' && t.id !== except);
    if (busy) {
      const until = new Date(Math.max(new Date(busy.planned_return), at));
      if (start < until) throw this.conflictErr(busy, 'está em rota com');
    }
    const other = this.db.trips
      .filter((t) => t.vehicle_id === vehicleId && t.status === 'scheduled' && t.id !== except
        && new Date(t.planned_departure) < end && new Date(t.planned_return) > start)
      .sort((a, b) => new Date(a.planned_departure) - new Date(b.planned_departure))[0];
    if (other) throw this.conflictErr(other, 'já está reservado para');
  }

  createTrip(b = {}) {
    const at = now();
    this.validate(b);
    const vehicleId = Number(b.vehicle_id);
    const dep = b.start_now ? at : (b.planned_departure ? new Date(b.planned_departure) : null);
    if (!dep) throw bad('Informe o horário de saída previsto.');
    if (new Date(b.planned_return) <= dep) throw bad('O retorno previsto precisa ser depois da saída.');
    this.checkConflict(vehicleId, dep, b.planned_return, 0, at);
    const t = {
      id: this.nextId(), vehicle_id: vehicleId, driver_id: Number(b.driver_id),
      destination: b.destination.trim(), purpose: (b.purpose || '').trim(), passengers: Number(b.passengers || 0),
      planned_departure: iso(dep), planned_return: iso(b.planned_return),
      actual_departure: b.start_now ? iso(at) : null, actual_return: null,
      odometer_start: b.start_now ? (b.odometer_start ?? this.vehicle(vehicleId).odometer) : null,
      odometer_end: null, fuel_start: b.start_now ? (b.fuel_start ?? null) : null, fuel_end: null,
      notes: (b.notes || '').trim(), return_notes: '',
      status: b.start_now ? 'in_progress' : 'scheduled',
      created_at: iso(at), updated_at: iso(at),
    };
    this.db.trips.push(t);
    return this.view(t);
  }

  updateTrip(id, b = {}) {
    const at = now();
    const t = this.trip(id);
    this.validate(b);
    let dep;
    if (t.status === 'scheduled') {
      if (!b.planned_departure) throw bad('Informe o horário de saída previsto.');
      dep = new Date(b.planned_departure);
    } else if (t.status === 'in_progress') {
      if (Number(b.vehicle_id) !== t.vehicle_id) throw bad('Não é possível trocar o veículo de uma saída em andamento.');
      dep = new Date(t.actual_departure);
    } else throw bad('Registros encerrados ou cancelados não podem ser alterados.');
    if (new Date(b.planned_return) <= dep) throw bad('O retorno previsto precisa ser depois da saída.');
    this.checkConflict(Number(b.vehicle_id), dep, b.planned_return, id, at);
    Object.assign(t, {
      vehicle_id: Number(b.vehicle_id), driver_id: Number(b.driver_id),
      destination: b.destination.trim(), purpose: (b.purpose || '').trim(), passengers: Number(b.passengers || 0),
      planned_departure: t.status === 'scheduled' ? iso(dep) : t.planned_departure,
      planned_return: iso(b.planned_return), notes: (b.notes || '').trim(), updated_at: iso(at),
    });
    return this.view(t);
  }

  startTrip(id, b) {
    const at0 = now();
    const t = this.trip(id);
    if (t.status !== 'scheduled') throw bad('Só é possível retirar o carro de uma reserva.');
    const at = b.at ? new Date(b.at) : at0;
    if (at - at0 > 5 * 60000) throw bad('O horário de saída não pode estar no futuro.');
    if (new Date(t.planned_return) <= at) throw bad('O retorno previsto já passou. Ajuste o horário de retorno antes de registrar a saída.');
    this.checkConflict(t.vehicle_id, at, t.planned_return, id, at0);
    if (b.odometer_start != null && b.odometer_start < 0) throw bad('Quilometragem inválida.');
    Object.assign(t, {
      status: 'in_progress', actual_departure: iso(at),
      odometer_start: b.odometer_start ?? this.vehicle(t.vehicle_id).odometer,
      fuel_start: b.fuel_start ?? null, updated_at: iso(at0),
    });
    return this.view(t);
  }

  finishTrip(id, b) {
    const at0 = now();
    const t = this.trip(id);
    if (t.status !== 'in_progress') throw bad('Este registro não está em rota.');
    if (b.odometer_end == null || !Number.isFinite(Number(b.odometer_end))) throw bad('Informe o km de chegada.');
    let at = b.at ? new Date(b.at) : at0;
    if (at - at0 > 5 * 60000) throw bad('O horário de retorno não pode estar no futuro.');
    const dep = new Date(t.actual_departure);
    if (at < dep && dep - at < 60000) at = dep; // formulário tem precisão de minutos
    if (at < dep) throw bad('O retorno não pode ser antes da saída.');
    if (t.odometer_start != null && b.odometer_end < t.odometer_start) {
      throw bad(`Km de chegada (${b.odometer_end}) menor que o km de saída (${t.odometer_start}).`);
    }
    Object.assign(t, {
      status: 'completed', actual_return: iso(at), odometer_end: Number(b.odometer_end),
      fuel_end: b.fuel_end ?? null, return_notes: (b.return_notes || '').trim(), updated_at: iso(at0),
    });
    const v = this.vehicle(t.vehicle_id);
    v.odometer = Math.max(v.odometer, t.odometer_end);
    return this.view(t);
  }

  cancelTrip(id) {
    const t = this.trip(id);
    if (t.status !== 'scheduled') throw bad('Só reservas podem ser canceladas.');
    t.status = 'cancelled'; t.updated_at = iso(now());
    return this.view(t);
  }

  overview() {
    return this.listVehicles(false).map((vehicle) => {
      const cur = this.db.trips.find((t) => t.vehicle_id === vehicle.id && t.status === 'in_progress');
      const next = this.db.trips
        .filter((t) => t.vehicle_id === vehicle.id && t.status === 'scheduled')
        .sort((a, b) => new Date(a.planned_departure) - new Date(b.planned_departure))[0];
      return { vehicle, current: cur ? this.view(cur) : null, next: next ? this.view(next) : null };
    });
  }
}

// ---------- dados de exemplo ----------
function seed() {
  const t0 = now();
  const at = (h, m = 0) => { const d = new Date(t0); d.setHours(h, m, 0, 0); return iso(d); };
  const rel = (min) => iso(new Date(t0.getTime() + min * 60000));
  const created = iso(t0);
  const vehicles = [
    { id: 1, plate: 'RTA4E21', model: 'Fiat Strada', color: 'Branco', odometer: 48210 },
    { id: 2, plate: 'QOP7B03', model: 'VW Saveiro', color: 'Prata', odometer: 91544 },
    { id: 3, plate: 'SBX2J88', model: 'Renault Kwid', color: 'Vermelho', odometer: 22870 },
    { id: 4, plate: 'PXL3190', model: 'Toyota Hilux', color: 'Preto', odometer: 130402 },
    { id: 5, plate: 'TCM5H14', model: 'Fiat Fiorino', color: 'Branco', odometer: 15333 },
  ].map((v) => ({ ...v, active: true, notes: '', created_at: created }));
  const drivers = [
    { id: 6, name: 'Marta Albuquerque', department: 'Comercial', phone: '(11) 98812-4410' },
    { id: 7, name: 'Diego Sampaio', department: 'Manutenção', phone: '(11) 97701-2290' },
    { id: 8, name: 'Rosana Teixeira', department: 'Compras', phone: '' },
    { id: 9, name: 'Paulo Henrique Lima', department: 'Obras', phone: '(11) 96655-0021' },
    { id: 10, name: 'Aline Furtado', department: 'Entregas', phone: '' },
  ].map((d) => ({ ...d, license: '', active: true, created_at: created }));
  const base = { notes: '', return_notes: '', created_at: created, updated_at: created, actual_return: null, odometer_end: null, fuel_end: null };
  const trips = [
    { id: 11, vehicle_id: 2, driver_id: 7, destination: 'Galpão Vila Leopoldina', purpose: 'Buscar peças de reposição', passengers: 1,
      planned_departure: rel(-95), planned_return: rel(40), actual_departure: rel(-90), odometer_start: 91544, fuel_start: 3, status: 'in_progress' },
    { id: 12, vehicle_id: 4, driver_id: 9, destination: 'Obra Rod. Anhanguera km 31', purpose: 'Vistoria de obra', passengers: 2,
      planned_departure: rel(-240), planned_return: rel(-25), actual_departure: rel(-235), odometer_start: 130402, fuel_start: 4, status: 'in_progress' },
    { id: 13, vehicle_id: 1, driver_id: 6, destination: 'Cliente Metalúrgica Souza — Guarulhos', purpose: 'Reunião comercial', passengers: 0,
      planned_departure: rel(70), planned_return: rel(250), actual_departure: null, odometer_start: null, fuel_start: null, status: 'scheduled' },
    { id: 14, vehicle_id: 5, driver_id: 10, destination: 'Centro de distribuição Barueri', purpose: 'Entrega de material', passengers: 0,
      planned_departure: rel(150), planned_return: rel(330), actual_departure: null, odometer_start: null, fuel_start: null, status: 'scheduled' },
    { id: 15, vehicle_id: 3, driver_id: 8, destination: 'Papelaria Central', purpose: 'Compras de escritório', passengers: 0,
      planned_departure: at(8, 0), planned_return: at(9, 30), actual_departure: at(8, 5), actual_return: at(9, 20),
      odometer_start: 22841, odometer_end: 22870, fuel_start: 2, fuel_end: 2, status: 'completed' },
    { id: 16, vehicle_id: 1, driver_id: 9, destination: 'Cartório 2º Ofício', purpose: 'Reconhecer firma', passengers: 0,
      planned_departure: rel(-60 * 26), planned_return: rel(-60 * 24), actual_departure: rel(-60 * 26 + 10), actual_return: rel(-60 * 23 - 20),
      odometer_start: 48188, odometer_end: 48210, fuel_start: 2, fuel_end: 1, status: 'completed', return_notes: 'Pneu traseiro com pressão baixa.' },
  ].map((t) => ({ ...base, ...t }));
  return { seq: 17, vehicles, drivers, trips };
}
