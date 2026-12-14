use std::sync::{Arc, Mutex};

use rusqlite::Connection;

use crate::error::{AppError, AppResult};

/// Conexão SQLite compartilhada. As consultas rodam numa thread de bloqueio
/// para não travar o runtime assíncrono.
#[derive(Clone)]
pub struct Db(Arc<Mutex<Connection>>);

impl Db {
    pub fn open(path: &str) -> rusqlite::Result<Self> {
        let conn = Connection::open(path)?;
        conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;")?;
        migrate(&conn)?;
        Ok(Self(Arc::new(Mutex::new(conn))))
    }

    pub async fn call<T, F>(&self, f: F) -> AppResult<T>
    where
        F: FnOnce(&mut Connection) -> AppResult<T> + Send + 'static,
        T: Send + 'static,
    {
        let inner = self.0.clone();
        tokio::task::spawn_blocking(move || {
            let mut conn = inner
                .lock()
                .map_err(|_| AppError::Internal("conexão com o banco envenenada".into()))?;
            f(&mut conn)
        })
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?
    }
}

pub fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS vehicles (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            plate       TEXT    NOT NULL UNIQUE,
            model       TEXT    NOT NULL,
            color       TEXT    NOT NULL DEFAULT '',
            odometer    INTEGER NOT NULL DEFAULT 0,
            active      INTEGER NOT NULL DEFAULT 1,
            notes       TEXT    NOT NULL DEFAULT '',
            created_at  TEXT    NOT NULL
        );

        CREATE TABLE IF NOT EXISTS drivers (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            name        TEXT    NOT NULL,
            department  TEXT    NOT NULL DEFAULT '',
            phone       TEXT    NOT NULL DEFAULT '',
            license     TEXT    NOT NULL DEFAULT '',
            active      INTEGER NOT NULL DEFAULT 1,
            created_at  TEXT    NOT NULL
        );

        CREATE TABLE IF NOT EXISTS trips (
            id                 INTEGER PRIMARY KEY AUTOINCREMENT,
            vehicle_id         INTEGER NOT NULL REFERENCES vehicles(id),
            driver_id          INTEGER NOT NULL REFERENCES drivers(id),
            destination        TEXT    NOT NULL,
            purpose            TEXT    NOT NULL DEFAULT '',
            passengers         INTEGER NOT NULL DEFAULT 0,
            planned_departure  TEXT    NOT NULL,
            planned_return     TEXT    NOT NULL,
            actual_departure   TEXT,
            actual_return      TEXT,
            odometer_start     INTEGER,
            odometer_end       INTEGER,
            fuel_start         INTEGER,
            fuel_end           INTEGER,
            notes              TEXT    NOT NULL DEFAULT '',
            return_notes       TEXT    NOT NULL DEFAULT '',
            status             TEXT    NOT NULL DEFAULT 'scheduled',
            created_at         TEXT    NOT NULL,
            updated_at         TEXT    NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_trips_vehicle ON trips(vehicle_id, status);
        CREATE INDEX IF NOT EXISTS idx_trips_driver  ON trips(driver_id);
        CREATE INDEX IF NOT EXISTS idx_trips_planned ON trips(planned_departure);
        "#,
    )
}
