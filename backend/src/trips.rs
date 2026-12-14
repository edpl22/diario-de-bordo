//! Saídas, agendamentos e retornos.

use chrono::{DateTime, Utc};
use rusqlite::{params, params_from_iter, types::Value, Connection, Row};
use serde_json::json;

use crate::error::{AppError, AppResult};
use crate::fleet::{get_driver, get_vehicle, list_vehicles};
use crate::models::{
    parse_ts, ts, FinishInput, StartInput, Trip, TripFilter, TripInput, TripStatus,
    VehicleOverview,
};

const TRIP_SELECT: &str = r#"
    SELECT t.id, t.vehicle_id, v.plate, v.model, t.driver_id, d.name, d.department,
           t.destination, t.purpose, t.passengers,
           t.planned_departure, t.planned_return, t.actual_departure, t.actual_return,
           t.odometer_start, t.odometer_end, t.fuel_start, t.fuel_end,
           t.notes, t.return_notes, t.status, t.created_at, t.updated_at
      FROM trips t
      JOIN vehicles v ON v.id = t.vehicle_id
      JOIN drivers  d ON d.id = t.driver_id
"#;

fn trip_from_row(r: &Row) -> rusqlite::Result<Trip> {
    let status: String = r.get(20)?;
    Ok(Trip {
        id: r.get(0)?,
        vehicle_id: r.get(1)?,
        vehicle_plate: r.get(2)?,
        vehicle_model: r.get(3)?,
        driver_id: r.get(4)?,
        driver_name: r.get(5)?,
        driver_department: r.get(6)?,
        destination: r.get(7)?,
        purpose: r.get(8)?,
        passengers: r.get(9)?,
        planned_departure: r.get(10)?,
        planned_return: r.get(11)?,
        actual_departure: r.get(12)?,
        actual_return: r.get(13)?,
        odometer_start: r.get(14)?,
        odometer_end: r.get(15)?,
        fuel_start: r.get(16)?,
        fuel_end: r.get(17)?,
        distance: None,
        notes: r.get(18)?,
        return_notes: r.get(19)?,
        status: TripStatus::parse(&status).unwrap_or(TripStatus::Scheduled),
        overdue: false,
        late_minutes: 0,
        created_at: r.get(21)?,
        updated_at: r.get(22)?,
    })
}

fn query_trips(conn: &Connection, where_sql: &str, args: Vec<Value>) -> AppResult<Vec<Trip>> {
    let now = Utc::now();
    let mut stmt = conn.prepare(&format!("{TRIP_SELECT} {where_sql}"))?;
    let rows = stmt.query_map(params_from_iter(args), trip_from_row)?;
    let mut out = Vec::new();
    for row in rows {
        let mut t = row?;
        t.compute(&now);
        out.push(t);
    }
    Ok(out)
}

pub fn get_trip(conn: &Connection, id: i64) -> AppResult<Trip> {
    query_trips(conn, "WHERE t.id = ?1", vec![Value::Integer(id)])?
        .pop()
        .ok_or_else(|| AppError::not_found(format!("Registro #{id} não encontrado.")))
}

pub fn list_trips(conn: &Connection, f: &TripFilter) -> AppResult<Vec<Trip>> {
    let mut clauses: Vec<String> = Vec::new();
    let mut args: Vec<Value> = Vec::new();
    // adiciona um parâmetro e devolve seu marcador (?N)
    fn bind(args: &mut Vec<Value>, v: Value) -> String {
        args.push(v);
        format!("?{}", args.len())
    }

    if let Some(id) = f.vehicle_id {
        clauses.push(format!("t.vehicle_id = {}", bind(&mut args, Value::Integer(id))));
    }
    if let Some(id) = f.driver_id {
        clauses.push(format!("t.driver_id = {}", bind(&mut args, Value::Integer(id))));
    }
    if let Some(to) = &f.to {
        let p = bind(&mut args, Value::Text(ts(to)));
        clauses.push(format!("COALESCE(t.actual_departure, t.planned_departure) < {p}"));
    }
    if let Some(from) = &f.from {
        // viagens em rota continuam "ocupando" o período até voltarem
        let p = bind(&mut args, Value::Text(ts(from)));
        clauses.push(format!(
            "(COALESCE(t.actual_return, t.planned_return) >= {p} OR t.status = 'in_progress')"
        ));
    }
    if let Some(q) = f.q.as_deref().map(str::trim).filter(|q| !q.is_empty()) {
        let p = bind(&mut args, Value::Text(format!("%{}%", q.replace(['%', '_'], ""))));
        clauses.push(format!(
            "(t.destination LIKE {p} OR t.purpose LIKE {p} OR d.name LIKE {p} \
              OR v.plate LIKE {p} OR v.model LIKE {p})"
        ));
    }
    if let Some(list) = f.status.as_deref().filter(|s| !s.is_empty()) {
        let wanted: Vec<&str> = list
            .split(',')
            .filter_map(|s| TripStatus::parse(s.trim()))
            .map(|s| s.as_str())
            .collect();
        if wanted.is_empty() {
            return Err(AppError::bad("Filtro de situação inválido."));
        }
        // valores vêm de uma lista fechada; seguro interpolar
        clauses.push(format!("t.status IN ('{}')", wanted.join("','")));
    }

    let mut where_sql = if clauses.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", clauses.join(" AND "))
    };
    let limit = f.limit.unwrap_or(500).clamp(1, 5000);
    where_sql.push_str(&format!(
        " ORDER BY COALESCE(t.actual_departure, t.planned_departure) DESC, t.id DESC LIMIT {limit}"
    ));
    query_trips(conn, &where_sql, args)
}

// ---------- Regras ----------

fn validate_fuel(v: Option<i64>) -> AppResult<()> {
    match v {
        Some(f) if !(0..=4).contains(&f) => Err(AppError::bad(
            "Nível de combustível inválido (0 = vazio … 4 = cheio).",
        )),
        _ => Ok(()),
    }
}

fn in_progress_for_vehicle(conn: &Connection, vehicle_id: i64, except: i64) -> AppResult<Option<Trip>> {
    Ok(query_trips(
        conn,
        "WHERE t.vehicle_id = ?1 AND t.status = 'in_progress' AND t.id <> ?2 LIMIT 1",
        vec![Value::Integer(vehicle_id), Value::Integer(except)],
    )?
    .pop())
}

/// Garante que o veículo não está reservado nem em rota no intervalo pedido.
fn check_conflict(
    conn: &Connection,
    vehicle_id: i64,
    start: &DateTime<Utc>,
    end: &DateTime<Utc>,
    except: i64,
    now: &DateTime<Utc>,
) -> AppResult<()> {
    if let Some(busy) = in_progress_for_vehicle(conn, vehicle_id, except)? {
        // ocupado até max(retorno previsto, agora) — atrasos bloqueiam o carro
        let busy_until = parse_ts(&busy.planned_return).map(|r| r.max(*now)).unwrap_or(*now);
        if *start < busy_until {
            return Err(conflict_err(&busy, "está em rota com"));
        }
    }
    let other = query_trips(
        conn,
        "WHERE t.vehicle_id = ?1 AND t.status = 'scheduled' AND t.id <> ?2
           AND t.planned_departure < ?3 AND t.planned_return > ?4
         ORDER BY t.planned_departure LIMIT 1",
        vec![
            Value::Integer(vehicle_id),
            Value::Integer(except),
            Value::Text(ts(end)),
            Value::Text(ts(start)),
        ],
    )?
    .pop();
    match other {
        Some(t) => Err(conflict_err(&t, "já está reservado para")),
        None => Ok(()),
    }
}

fn conflict_err(t: &Trip, verb: &str) -> AppError {
    AppError::Conflict(
        format!(
            "O veículo {} {verb} {} (registro nº {}).",
            t.vehicle_plate, t.driver_name, t.id
        ),
        Some(json!({
            "trip_id": t.id,
            "driver_name": t.driver_name,
            "status": t.status,
            "from": t.actual_departure.clone().unwrap_or_else(|| t.planned_departure.clone()),
            "to": t.planned_return,
        })),
    )
}

fn validate_common(conn: &Connection, input: &TripInput) -> AppResult<()> {
    let v = get_vehicle(conn, input.vehicle_id)?;
    if !v.active {
        return Err(AppError::bad(format!("O veículo {} está desativado.", v.plate)));
    }
    let d = get_driver(conn, input.driver_id)?;
    if !d.active {
        return Err(AppError::bad(format!("{} está com o cadastro desativado.", d.name)));
    }
    if input.destination.trim().is_empty() {
        return Err(AppError::bad("Informe o destino (local para onde o veículo vai)."));
    }
    if !(0..=60).contains(&input.passengers) {
        return Err(AppError::bad("Número de passageiros inválido."));
    }
    validate_fuel(input.fuel_start)?;
    if matches!(input.odometer_start, Some(k) if k < 0) {
        return Err(AppError::bad("Quilometragem inválida."));
    }
    Ok(())
}

pub fn create_trip(conn: &mut Connection, input: TripInput) -> AppResult<Trip> {
    let now = Utc::now();
    validate_common(conn, &input)?;

    let departure = if input.start_now {
        now
    } else {
        input
            .planned_departure
            .ok_or_else(|| AppError::bad("Informe o horário de saída previsto."))?
    };
    if input.planned_return <= departure {
        return Err(AppError::bad("O retorno previsto precisa ser depois da saída."));
    }
    check_conflict(conn, input.vehicle_id, &departure, &input.planned_return, 0, &now)?;

    let tx = conn.transaction()?;
    let (status, actual_dep, odo, fuel) = if input.start_now {
        let odo = match input.odometer_start {
            Some(k) => k,
            None => get_vehicle(&tx, input.vehicle_id)?.odometer,
        };
        (TripStatus::InProgress, Some(ts(&now)), Some(odo), input.fuel_start)
    } else {
        (TripStatus::Scheduled, None, None, None)
    };
    tx.execute(
        "INSERT INTO trips (vehicle_id, driver_id, destination, purpose, passengers,
                            planned_departure, planned_return, actual_departure,
                            odometer_start, fuel_start, notes, status, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?13)",
        params![
            input.vehicle_id,
            input.driver_id,
            input.destination.trim(),
            input.purpose.trim(),
            input.passengers,
            ts(&departure),
            ts(&input.planned_return),
            actual_dep,
            odo,
            fuel,
            input.notes.trim(),
            status.as_str(),
            ts(&now),
        ],
    )?;
    let id = tx.last_insert_rowid();
    tx.commit()?;
    get_trip(conn, id)
}

/// Edita um registro ainda aberto (agendado ou em rota).
/// Em rota só é possível mudar destino, finalidade, retorno previsto etc.
pub fn update_trip(conn: &Connection, id: i64, input: TripInput) -> AppResult<Trip> {
    let now = Utc::now();
    let current = get_trip(conn, id)?;
    validate_common(conn, &input)?;

    let departure = match current.status {
        TripStatus::Scheduled => input
            .planned_departure
            .ok_or_else(|| AppError::bad("Informe o horário de saída previsto."))?,
        TripStatus::InProgress => {
            if input.vehicle_id != current.vehicle_id {
                return Err(AppError::bad(
                    "Não é possível trocar o veículo de uma saída em andamento.",
                ));
            }
            current
                .actual_departure
                .as_deref()
                .and_then(parse_ts)
                .unwrap_or(now)
        }
        _ => {
            return Err(AppError::bad(
                "Registros encerrados ou cancelados não podem ser alterados.",
            ))
        }
    };
    if input.planned_return <= departure {
        return Err(AppError::bad("O retorno previsto precisa ser depois da saída."));
    }
    check_conflict(conn, input.vehicle_id, &departure, &input.planned_return, id, &now)?;

    let planned_dep = if current.status == TripStatus::Scheduled {
        ts(&departure)
    } else {
        current.planned_departure.clone()
    };
    conn.execute(
        "UPDATE trips SET vehicle_id=?1, driver_id=?2, destination=?3, purpose=?4, passengers=?5,
                          planned_departure=?6, planned_return=?7, notes=?8, updated_at=?9
         WHERE id=?10",
        params![
            input.vehicle_id,
            input.driver_id,
            input.destination.trim(),
            input.purpose.trim(),
            input.passengers,
            planned_dep,
            ts(&input.planned_return),
            input.notes.trim(),
            ts(&now),
            id
        ],
    )?;
    get_trip(conn, id)
}

/// Registra a saída efetiva de um agendamento.
pub fn start_trip(conn: &Connection, id: i64, input: StartInput) -> AppResult<Trip> {
    let now = Utc::now();
    let trip = get_trip(conn, id)?;
    if trip.status != TripStatus::Scheduled {
        return Err(AppError::bad("Só é possível retirar o carro de uma reserva."));
    }
    validate_fuel(input.fuel_start)?;
    let at = input.at.unwrap_or(now);
    if at > now + chrono::Duration::minutes(5) {
        return Err(AppError::bad("O horário de saída não pode estar no futuro."));
    }
    let planned_ret = parse_ts(&trip.planned_return).unwrap_or(now);
    if planned_ret <= at {
        return Err(AppError::bad(
            "O retorno previsto já passou. Ajuste o horário de retorno antes de registrar a saída.",
        ));
    }
    check_conflict(conn, trip.vehicle_id, &at, &planned_ret, id, &now)?;
    let odo = match input.odometer_start {
        Some(k) if k < 0 => return Err(AppError::bad("Quilometragem inválida.")),
        Some(k) => k,
        None => get_vehicle(conn, trip.vehicle_id)?.odometer,
    };
    conn.execute(
        "UPDATE trips SET status='in_progress', actual_departure=?1, odometer_start=?2,
                          fuel_start=?3, updated_at=?4 WHERE id=?5",
        params![ts(&at), odo, input.fuel_start, ts(&now), id],
    )?;
    get_trip(conn, id)
}

/// Registra o retorno do veículo e atualiza o hodômetro do cadastro.
pub fn finish_trip(conn: &mut Connection, id: i64, input: FinishInput) -> AppResult<Trip> {
    let now = Utc::now();
    let trip = get_trip(conn, id)?;
    if trip.status != TripStatus::InProgress {
        return Err(AppError::bad("Este registro não está em rota."));
    }
    validate_fuel(input.fuel_end)?;
    let mut at = input.at.unwrap_or(now);
    if at > now + chrono::Duration::minutes(5) {
        return Err(AppError::bad("O horário de retorno não pode estar no futuro."));
    }
    if let Some(dep) = trip.actual_departure.as_deref().and_then(parse_ts) {
        // o formulário tem precisão de minutos: tolera o mesmo minuto da saída
        if at < dep && dep - at < chrono::Duration::seconds(60) {
            at = dep;
        } else if at < dep {
            return Err(AppError::bad("O retorno não pode ser antes da saída."));
        }
    }
    if let Some(start) = trip.odometer_start {
        if input.odometer_end < start {
            return Err(AppError::bad(format!(
                "Km de chegada ({}) menor que o km de saída ({start}).",
                input.odometer_end
            )));
        }
    }
    let tx = conn.transaction()?;
    tx.execute(
        "UPDATE trips SET status='completed', actual_return=?1, odometer_end=?2, fuel_end=?3,
                          return_notes=?4, updated_at=?5 WHERE id=?6",
        params![
            ts(&at),
            input.odometer_end,
            input.fuel_end,
            input.return_notes.trim(),
            ts(&now),
            id
        ],
    )?;
    tx.execute(
        "UPDATE vehicles SET odometer = MAX(odometer, ?1) WHERE id = ?2",
        params![input.odometer_end, trip.vehicle_id],
    )?;
    tx.commit()?;
    get_trip(conn, id)
}

pub fn cancel_trip(conn: &Connection, id: i64) -> AppResult<Trip> {
    let trip = get_trip(conn, id)?;
    if trip.status != TripStatus::Scheduled {
        return Err(AppError::bad("Só reservas podem ser canceladas."));
    }
    conn.execute(
        "UPDATE trips SET status='cancelled', updated_at=?1 WHERE id=?2",
        params![ts(&Utc::now()), id],
    )?;
    get_trip(conn, id)
}

pub fn delete_trip(conn: &Connection, id: i64) -> AppResult<()> {
    get_trip(conn, id)?;
    conn.execute("DELETE FROM trips WHERE id=?1", [id])?;
    Ok(())
}

/// Situação atual de cada veículo ativo: quem está com ele e a próxima reserva.
pub fn overview(conn: &Connection) -> AppResult<Vec<VehicleOverview>> {
    let mut out = Vec::new();
    for vehicle in list_vehicles(conn, false)? {
        let current = in_progress_for_vehicle(conn, vehicle.id, 0)?;
        let next = query_trips(
            conn,
            "WHERE t.vehicle_id = ?1 AND t.status = 'scheduled'
             ORDER BY t.planned_departure LIMIT 1",
            vec![Value::Integer(vehicle.id)],
        )?
        .pop();
        out.push(VehicleOverview { vehicle, current, next });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::migrate;
    use crate::fleet::{create_driver, create_vehicle};
    use crate::models::{DriverInput, VehicleInput};
    use chrono::Duration;

    fn setup() -> (Connection, i64, i64) {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        migrate(&conn).unwrap();
        let v = create_vehicle(
            &conn,
            VehicleInput {
                plate: "bra-2e19".into(),
                model: "Fiat Strada".into(),
                color: "Branco".into(),
                odometer: 1000,
                active: true,
                notes: String::new(),
            },
        )
        .unwrap();
        let d = create_driver(
            &conn,
            DriverInput {
                name: "Joana Prado".into(),
                department: "Obras".into(),
                phone: String::new(),
                license: String::new(),
                active: true,
            },
        )
        .unwrap();
        (conn, v.id, d.id)
    }

    fn input(v: i64, d: i64, dep: DateTime<Utc>, ret: DateTime<Utc>) -> TripInput {
        TripInput {
            vehicle_id: v,
            driver_id: d,
            destination: "Obra Centro".into(),
            purpose: "Vistoria".into(),
            passengers: 1,
            planned_departure: Some(dep),
            planned_return: ret,
            notes: String::new(),
            start_now: false,
            odometer_start: None,
            fuel_start: None,
        }
    }

    #[test]
    fn schedule_conflict_start_finish() {
        let (mut conn, v, d) = setup();
        let now = Utc::now();
        let a = create_trip(&mut conn, input(v, d, now + Duration::hours(1), now + Duration::hours(3))).unwrap();
        assert_eq!(a.status, TripStatus::Scheduled);

        // sobreposição bloqueada
        let err = create_trip(&mut conn, input(v, d, now + Duration::hours(2), now + Duration::hours(4)));
        assert!(matches!(err, Err(AppError::Conflict(..))));

        // encostado no fim é permitido
        create_trip(&mut conn, input(v, d, now + Duration::hours(3), now + Duration::hours(4))).unwrap();

        // saída agora até antes da reserva funciona
        let mut now_in = input(v, d, now, now + Duration::minutes(50));
        now_in.start_now = true;
        now_in.fuel_start = Some(3);
        let b = create_trip(&mut conn, now_in).unwrap();
        assert_eq!(b.status, TripStatus::InProgress);
        assert_eq!(b.odometer_start, Some(1000));

        // não dá para sair de novo com o carro em rota
        let mut again = input(v, d, now, now + Duration::minutes(20));
        again.start_now = true;
        assert!(matches!(create_trip(&mut conn, again), Err(AppError::Conflict(..))));

        // km de chegada menor que o de saída
        let bad = finish_trip(&mut conn, b.id, FinishInput { odometer_end: 900, fuel_end: None, return_notes: String::new(), at: None });
        assert!(bad.is_err());

        let done = finish_trip(&mut conn, b.id, FinishInput { odometer_end: 1042, fuel_end: Some(2), return_notes: "ok".into(), at: None }).unwrap();
        assert_eq!(done.status, TripStatus::Completed);
        assert_eq!(done.distance, Some(42));
        assert_eq!(get_vehicle(&conn, v).unwrap().odometer, 1042);

        let ov = overview(&conn).unwrap();
        assert!(ov[0].current.is_none());
        assert_eq!(ov[0].next.as_ref().unwrap().id, a.id);

        let canceled = cancel_trip(&conn, a.id).unwrap();
        assert_eq!(canceled.status, TripStatus::Cancelled);
    }

    #[test]
    fn filters() {
        let (mut conn, v, d) = setup();
        let now = Utc::now();
        create_trip(&mut conn, input(v, d, now + Duration::hours(1), now + Duration::hours(2))).unwrap();
        create_trip(&mut conn, input(v, d, now + Duration::days(2), now + Duration::days(2) + Duration::hours(1))).unwrap();
        let f = TripFilter {
            from: Some(now),
            to: Some(now + Duration::days(1)),
            ..Default::default()
        };
        assert_eq!(list_trips(&conn, &f).unwrap().len(), 1);
        let f = TripFilter { q: Some("joana".into()), ..Default::default() };
        assert_eq!(list_trips(&conn, &f).unwrap().len(), 2);
        let f = TripFilter { status: Some("completed".into()), ..Default::default() };
        assert_eq!(list_trips(&conn, &f).unwrap().len(), 0);
    }
}
