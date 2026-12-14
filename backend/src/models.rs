use chrono::{DateTime, SecondsFormat, Utc};
use serde::{Deserialize, Serialize};

/// Todas as datas são gravadas em UTC, RFC 3339, precisão de segundos.
/// Nesse formato a comparação de texto equivale à comparação de datas.
pub fn ts(dt: &DateTime<Utc>) -> String {
    dt.to_rfc3339_opts(SecondsFormat::Secs, true)
}

pub fn parse_ts(s: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(s)
        .ok()
        .map(|d| d.with_timezone(&Utc))
}

fn yes() -> bool {
    true
}

// ---------- Veículos ----------

#[derive(Debug, Serialize, Clone)]
pub struct Vehicle {
    pub id: i64,
    pub plate: String,
    pub model: String,
    pub color: String,
    pub odometer: i64,
    pub active: bool,
    pub notes: String,
    pub created_at: String,
}

#[derive(Debug, Deserialize)]
pub struct VehicleInput {
    pub plate: String,
    pub model: String,
    #[serde(default)]
    pub color: String,
    #[serde(default)]
    pub odometer: i64,
    #[serde(default = "yes")]
    pub active: bool,
    #[serde(default)]
    pub notes: String,
}

// ---------- Motoristas ----------

#[derive(Debug, Serialize, Clone)]
pub struct Driver {
    pub id: i64,
    pub name: String,
    pub department: String,
    pub phone: String,
    pub license: String,
    pub active: bool,
    pub created_at: String,
}

#[derive(Debug, Deserialize)]
pub struct DriverInput {
    pub name: String,
    #[serde(default)]
    pub department: String,
    #[serde(default)]
    pub phone: String,
    #[serde(default)]
    pub license: String,
    #[serde(default = "yes")]
    pub active: bool,
}

// ---------- Viagens (saídas) ----------

#[derive(Debug, Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TripStatus {
    Scheduled,
    InProgress,
    Completed,
    Cancelled,
}

impl TripStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            TripStatus::Scheduled => "scheduled",
            TripStatus::InProgress => "in_progress",
            TripStatus::Completed => "completed",
            TripStatus::Cancelled => "cancelled",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "scheduled" => Some(Self::Scheduled),
            "in_progress" => Some(Self::InProgress),
            "completed" => Some(Self::Completed),
            "cancelled" => Some(Self::Cancelled),
            _ => None,
        }
    }
}

#[derive(Debug, Serialize, Clone)]
pub struct Trip {
    pub id: i64,
    pub vehicle_id: i64,
    pub vehicle_plate: String,
    pub vehicle_model: String,
    pub driver_id: i64,
    pub driver_name: String,
    pub driver_department: String,
    pub destination: String,
    pub purpose: String,
    pub passengers: i64,
    pub planned_departure: String,
    pub planned_return: String,
    pub actual_departure: Option<String>,
    pub actual_return: Option<String>,
    pub odometer_start: Option<i64>,
    pub odometer_end: Option<i64>,
    pub fuel_start: Option<i64>,
    pub fuel_end: Option<i64>,
    /// km rodados (quando a viagem foi encerrada)
    pub distance: Option<i64>,
    pub notes: String,
    pub return_notes: String,
    pub status: TripStatus,
    /// em rota e já passou do retorno previsto
    pub overdue: bool,
    /// minutos de atraso: na saída (agendada), no retorno (em rota/encerrada)
    pub late_minutes: i64,
    pub created_at: String,
    pub updated_at: String,
}

impl Trip {
    /// Recalcula os campos derivados em relação a `now`.
    pub fn compute(&mut self, now: &DateTime<Utc>) {
        self.distance = match (self.odometer_start, self.odometer_end) {
            (Some(a), Some(b)) => Some(b - a),
            _ => None,
        };
        let planned_dep = parse_ts(&self.planned_departure);
        let planned_ret = parse_ts(&self.planned_return);
        let minutes = |from: Option<DateTime<Utc>>, to: Option<DateTime<Utc>>| match (from, to) {
            (Some(a), Some(b)) if b > a => (b - a).num_minutes(),
            _ => 0,
        };
        self.overdue = false;
        self.late_minutes = match self.status {
            TripStatus::Scheduled => minutes(planned_dep, Some(*now)),
            TripStatus::InProgress => {
                let m = minutes(planned_ret, Some(*now));
                self.overdue = planned_ret.map(|r| *now > r).unwrap_or(false);
                m
            }
            TripStatus::Completed => minutes(
                planned_ret,
                self.actual_return.as_deref().and_then(parse_ts),
            ),
            TripStatus::Cancelled => 0,
        };
    }
}

#[derive(Debug, Deserialize)]
pub struct TripInput {
    pub vehicle_id: i64,
    pub driver_id: i64,
    pub destination: String,
    #[serde(default)]
    pub purpose: String,
    #[serde(default)]
    pub passengers: i64,
    pub planned_departure: Option<DateTime<Utc>>,
    pub planned_return: DateTime<Utc>,
    #[serde(default)]
    pub notes: String,
    /// registra a saída imediatamente (status "em rota")
    #[serde(default)]
    pub start_now: bool,
    pub odometer_start: Option<i64>,
    pub fuel_start: Option<i64>,
}

#[derive(Debug, Deserialize, Default)]
pub struct StartInput {
    pub odometer_start: Option<i64>,
    pub fuel_start: Option<i64>,
    pub at: Option<DateTime<Utc>>,
}

#[derive(Debug, Deserialize)]
pub struct FinishInput {
    pub odometer_end: i64,
    pub fuel_end: Option<i64>,
    #[serde(default)]
    pub return_notes: String,
    pub at: Option<DateTime<Utc>>,
}

#[derive(Debug, Deserialize, Default)]
pub struct TripFilter {
    pub vehicle_id: Option<i64>,
    pub driver_id: Option<i64>,
    /// lista separada por vírgula: scheduled,in_progress,...
    pub status: Option<String>,
    pub from: Option<DateTime<Utc>>,
    pub to: Option<DateTime<Utc>>,
    pub q: Option<String>,
    pub limit: Option<i64>,
}

#[derive(Debug, Serialize)]
pub struct VehicleOverview {
    pub vehicle: Vehicle,
    pub current: Option<Trip>,
    pub next: Option<Trip>,
}
