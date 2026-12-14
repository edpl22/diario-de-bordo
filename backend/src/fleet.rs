//! Cadastro de veículos e motoristas.

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension, Row};

use crate::error::{AppError, AppResult};
use crate::models::{ts, Driver, DriverInput, Vehicle, VehicleInput};

// ---------- Placas ----------

/// Normaliza a placa (maiúsculas, sem hífen/espaço) e valida os formatos
/// antigo (ABC1234) e Mercosul (ABC1D23).
pub fn normalize_plate(raw: &str) -> AppResult<String> {
    let p: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_uppercase())
        .collect();
    let b = p.as_bytes();
    let ok = b.len() == 7
        && b[..3].iter().all(u8::is_ascii_alphabetic)
        && b[3].is_ascii_digit()
        && b[4].is_ascii_alphanumeric()
        && b[5..].iter().all(u8::is_ascii_digit);
    if ok {
        Ok(p)
    } else {
        Err(AppError::bad(format!(
            "Placa \"{}\" inválida. Use o formato ABC1234 ou ABC1D23.",
            raw.trim()
        )))
    }
}

// ---------- Veículos ----------

const VEHICLE_COLS: &str = "id, plate, model, color, odometer, active, notes, created_at";

fn vehicle_from_row(r: &Row) -> rusqlite::Result<Vehicle> {
    Ok(Vehicle {
        id: r.get(0)?,
        plate: r.get(1)?,
        model: r.get(2)?,
        color: r.get(3)?,
        odometer: r.get(4)?,
        active: r.get(5)?,
        notes: r.get(6)?,
        created_at: r.get(7)?,
    })
}

fn validate_vehicle(input: &VehicleInput) -> AppResult<String> {
    if input.model.trim().is_empty() {
        return Err(AppError::bad("Informe o modelo do veículo."));
    }
    if input.odometer < 0 {
        return Err(AppError::bad("A quilometragem não pode ser negativa."));
    }
    normalize_plate(&input.plate)
}

fn plate_taken(conn: &Connection, plate: &str, except: i64) -> AppResult<bool> {
    Ok(conn
        .query_row(
            "SELECT 1 FROM vehicles WHERE plate = ?1 AND id <> ?2",
            params![plate, except],
            |_| Ok(()),
        )
        .optional()?
        .is_some())
}

pub fn list_vehicles(conn: &Connection, include_inactive: bool) -> AppResult<Vec<Vehicle>> {
    let sql = format!(
        "SELECT {VEHICLE_COLS} FROM vehicles {} ORDER BY active DESC, model, plate",
        if include_inactive { "" } else { "WHERE active = 1" }
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([], vehicle_from_row)?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn get_vehicle(conn: &Connection, id: i64) -> AppResult<Vehicle> {
    conn.query_row(
        &format!("SELECT {VEHICLE_COLS} FROM vehicles WHERE id = ?1"),
        [id],
        vehicle_from_row,
    )
    .optional()?
    .ok_or_else(|| AppError::not_found(format!("Veículo #{id} não encontrado.")))
}

pub fn create_vehicle(conn: &Connection, input: VehicleInput) -> AppResult<Vehicle> {
    let plate = validate_vehicle(&input)?;
    if plate_taken(conn, &plate, 0)? {
        return Err(AppError::conflict(format!("A placa {plate} já está cadastrada.")));
    }
    conn.execute(
        "INSERT INTO vehicles (plate, model, color, odometer, active, notes, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            plate,
            input.model.trim(),
            input.color.trim(),
            input.odometer,
            input.active,
            input.notes.trim(),
            ts(&Utc::now())
        ],
    )?;
    get_vehicle(conn, conn.last_insert_rowid())
}

pub fn update_vehicle(conn: &Connection, id: i64, input: VehicleInput) -> AppResult<Vehicle> {
    get_vehicle(conn, id)?;
    let plate = validate_vehicle(&input)?;
    if plate_taken(conn, &plate, id)? {
        return Err(AppError::conflict(format!("A placa {plate} já está cadastrada.")));
    }
    conn.execute(
        "UPDATE vehicles SET plate=?1, model=?2, color=?3, odometer=?4, active=?5, notes=?6
         WHERE id=?7",
        params![
            plate,
            input.model.trim(),
            input.color.trim(),
            input.odometer,
            input.active,
            input.notes.trim(),
            id
        ],
    )?;
    get_vehicle(conn, id)
}

/// Exclui o veículo. Se já tiver histórico, apenas arquiva (active = 0)
/// para não perder o livro de registros. Retorna `true` se foi arquivado.
pub fn delete_vehicle(conn: &Connection, id: i64) -> AppResult<bool> {
    get_vehicle(conn, id)?;
    let in_use: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM trips WHERE vehicle_id=?1 AND status='in_progress')",
        [id],
        |r| r.get(0),
    )?;
    if in_use {
        return Err(AppError::conflict(
            "O veículo está em rota. Registre o retorno antes de removê-lo.",
        ));
    }
    let has_history: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM trips WHERE vehicle_id=?1)",
        [id],
        |r| r.get(0),
    )?;
    if has_history {
        conn.execute(
            "UPDATE trips SET status='cancelled', updated_at=?2
             WHERE vehicle_id=?1 AND status='scheduled'",
            params![id, ts(&Utc::now())],
        )?;
        conn.execute("UPDATE vehicles SET active=0 WHERE id=?1", [id])?;
        Ok(true)
    } else {
        conn.execute("DELETE FROM vehicles WHERE id=?1", [id])?;
        Ok(false)
    }
}

// ---------- Motoristas ----------

const DRIVER_COLS: &str = "id, name, department, phone, license, active, created_at";

fn driver_from_row(r: &Row) -> rusqlite::Result<Driver> {
    Ok(Driver {
        id: r.get(0)?,
        name: r.get(1)?,
        department: r.get(2)?,
        phone: r.get(3)?,
        license: r.get(4)?,
        active: r.get(5)?,
        created_at: r.get(6)?,
    })
}

pub fn list_drivers(conn: &Connection, include_inactive: bool) -> AppResult<Vec<Driver>> {
    let sql = format!(
        "SELECT {DRIVER_COLS} FROM drivers {} ORDER BY active DESC, name COLLATE NOCASE",
        if include_inactive { "" } else { "WHERE active = 1" }
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([], driver_from_row)?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn get_driver(conn: &Connection, id: i64) -> AppResult<Driver> {
    conn.query_row(
        &format!("SELECT {DRIVER_COLS} FROM drivers WHERE id = ?1"),
        [id],
        driver_from_row,
    )
    .optional()?
    .ok_or_else(|| AppError::not_found(format!("Motorista #{id} não encontrado.")))
}

fn validate_driver(input: &DriverInput) -> AppResult<()> {
    if input.name.trim().chars().count() < 2 {
        return Err(AppError::bad("Informe o nome de quem vai dirigir."));
    }
    Ok(())
}

pub fn create_driver(conn: &Connection, input: DriverInput) -> AppResult<Driver> {
    validate_driver(&input)?;
    conn.execute(
        "INSERT INTO drivers (name, department, phone, license, active, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            input.name.trim(),
            input.department.trim(),
            input.phone.trim(),
            input.license.trim(),
            input.active,
            ts(&Utc::now())
        ],
    )?;
    get_driver(conn, conn.last_insert_rowid())
}

pub fn update_driver(conn: &Connection, id: i64, input: DriverInput) -> AppResult<Driver> {
    get_driver(conn, id)?;
    validate_driver(&input)?;
    conn.execute(
        "UPDATE drivers SET name=?1, department=?2, phone=?3, license=?4, active=?5 WHERE id=?6",
        params![
            input.name.trim(),
            input.department.trim(),
            input.phone.trim(),
            input.license.trim(),
            input.active,
            id
        ],
    )?;
    get_driver(conn, id)
}

pub fn delete_driver(conn: &Connection, id: i64) -> AppResult<bool> {
    get_driver(conn, id)?;
    let in_use: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM trips WHERE driver_id=?1 AND status='in_progress')",
        [id],
        |r| r.get(0),
    )?;
    if in_use {
        return Err(AppError::conflict(
            "Essa pessoa está com um veículo agora. Registre o retorno antes de removê-la.",
        ));
    }
    let has_history: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM trips WHERE driver_id=?1)",
        [id],
        |r| r.get(0),
    )?;
    if has_history {
        conn.execute("UPDATE drivers SET active=0 WHERE id=?1", [id])?;
        Ok(true)
    } else {
        conn.execute("DELETE FROM drivers WHERE id=?1", [id])?;
        Ok(false)
    }
}

#[cfg(test)]
mod tests {
    use super::normalize_plate;

    #[test]
    fn plates() {
        assert_eq!(normalize_plate("abc-1234").unwrap(), "ABC1234");
        assert_eq!(normalize_plate(" BRA 2E19 ").unwrap(), "BRA2E19");
        assert!(normalize_plate("AB12345").is_err());
        assert!(normalize_plate("ABC12345").is_err());
        assert!(normalize_plate("ABC1DD3").is_err());
    }
}
