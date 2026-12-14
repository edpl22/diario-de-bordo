mod db;
mod error;
mod fleet;
mod models;
mod trips;

use std::{net::SocketAddr, path::Path as FsPath};

use axum::{
    extract::{Path, Query, Request, State},
    http::{header, HeaderName, HeaderValue, Method},
    middleware::{self, Next},
    response::Response,
    routing::{get, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use tower_http::{
    cors::{AllowOrigin, Any, CorsLayer},
    services::ServeDir,
    trace::TraceLayer,
};

use db::Db;
use error::{AppError, AppResult};
use models::{
    Driver, DriverInput, FinishInput, StartInput, Trip, TripFilter, TripInput, Vehicle,
    VehicleInput, VehicleOverview,
};

#[derive(Clone)]
struct AppState {
    db: Db,
    access_key: Option<String>,
}

#[derive(Deserialize)]
struct ListQuery {
    #[serde(default)]
    all: Option<String>,
}

impl ListQuery {
    fn include_inactive(&self) -> bool {
        matches!(self.all.as_deref(), Some("1" | "true" | "sim"))
    }
}

// ---------- Handlers ----------

async fn health(State(s): State<AppState>) -> Json<Value> {
    Json(json!({
        "ok": true,
        "service": "diario-de-bordo",
        "version": env!("CARGO_PKG_VERSION"),
        "auth_required": s.access_key.is_some(),
    }))
}

async fn overview(State(s): State<AppState>) -> AppResult<Json<Vec<VehicleOverview>>> {
    s.db.call(|c| trips::overview(c)).await.map(Json)
}

async fn list_vehicles(
    State(s): State<AppState>,
    Query(q): Query<ListQuery>,
) -> AppResult<Json<Vec<Vehicle>>> {
    let all = q.include_inactive();
    s.db.call(move |c| fleet::list_vehicles(c, all)).await.map(Json)
}

async fn create_vehicle(
    State(s): State<AppState>,
    Json(input): Json<VehicleInput>,
) -> AppResult<Json<Vehicle>> {
    s.db.call(move |c| fleet::create_vehicle(c, input)).await.map(Json)
}

async fn update_vehicle(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    Json(input): Json<VehicleInput>,
) -> AppResult<Json<Vehicle>> {
    s.db.call(move |c| fleet::update_vehicle(c, id, input)).await.map(Json)
}

async fn delete_vehicle(State(s): State<AppState>, Path(id): Path<i64>) -> AppResult<Json<Value>> {
    let archived = s.db.call(move |c| fleet::delete_vehicle(c, id)).await?;
    Ok(Json(json!({ "ok": true, "archived": archived })))
}

async fn list_drivers(
    State(s): State<AppState>,
    Query(q): Query<ListQuery>,
) -> AppResult<Json<Vec<Driver>>> {
    let all = q.include_inactive();
    s.db.call(move |c| fleet::list_drivers(c, all)).await.map(Json)
}

async fn create_driver(
    State(s): State<AppState>,
    Json(input): Json<DriverInput>,
) -> AppResult<Json<Driver>> {
    s.db.call(move |c| fleet::create_driver(c, input)).await.map(Json)
}

async fn update_driver(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    Json(input): Json<DriverInput>,
) -> AppResult<Json<Driver>> {
    s.db.call(move |c| fleet::update_driver(c, id, input)).await.map(Json)
}

async fn delete_driver(State(s): State<AppState>, Path(id): Path<i64>) -> AppResult<Json<Value>> {
    let archived = s.db.call(move |c| fleet::delete_driver(c, id)).await?;
    Ok(Json(json!({ "ok": true, "archived": archived })))
}

async fn list_trips(
    State(s): State<AppState>,
    Query(f): Query<TripFilter>,
) -> AppResult<Json<Vec<Trip>>> {
    s.db.call(move |c| trips::list_trips(c, &f)).await.map(Json)
}

async fn get_trip(State(s): State<AppState>, Path(id): Path<i64>) -> AppResult<Json<Trip>> {
    s.db.call(move |c| trips::get_trip(c, id)).await.map(Json)
}

async fn create_trip(
    State(s): State<AppState>,
    Json(input): Json<TripInput>,
) -> AppResult<Json<Trip>> {
    s.db.call(move |c| trips::create_trip(c, input)).await.map(Json)
}

async fn update_trip(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    Json(input): Json<TripInput>,
) -> AppResult<Json<Trip>> {
    s.db.call(move |c| trips::update_trip(c, id, input)).await.map(Json)
}

async fn start_trip(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    body: Option<Json<StartInput>>,
) -> AppResult<Json<Trip>> {
    let input = body.map(|Json(b)| b).unwrap_or_default();
    s.db.call(move |c| trips::start_trip(c, id, input)).await.map(Json)
}

async fn finish_trip(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    Json(input): Json<FinishInput>,
) -> AppResult<Json<Trip>> {
    s.db.call(move |c| trips::finish_trip(c, id, input)).await.map(Json)
}

async fn cancel_trip(State(s): State<AppState>, Path(id): Path<i64>) -> AppResult<Json<Trip>> {
    s.db.call(move |c| trips::cancel_trip(c, id)).await.map(Json)
}

async fn delete_trip(State(s): State<AppState>, Path(id): Path<i64>) -> AppResult<Json<Value>> {
    s.db.call(move |c| trips::delete_trip(c, id)).await?;
    Ok(Json(json!({ "ok": true })))
}

// ---------- Chave de acesso ----------

async fn require_key(State(s): State<AppState>, req: Request, next: Next) -> Result<Response, AppError> {
    if let Some(key) = &s.access_key {
        let path = req.uri().path();
        let protected = path.starts_with("/api/") && path != "/api/health";
        if protected && req.method() != Method::OPTIONS {
            let given = req
                .headers()
                .get("x-access-key")
                .and_then(|v| v.to_str().ok())
                .unwrap_or_default();
            if !constant_time_eq(given.as_bytes(), key.as_bytes()) {
                return Err(AppError::Unauthorized);
            }
        }
    }
    Ok(next.run(req).await)
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

// ---------- Montagem ----------

fn cors_layer() -> CorsLayer {
    let origins = std::env::var("ALLOWED_ORIGINS").unwrap_or_default();
    let base = CorsLayer::new()
        .allow_methods([Method::GET, Method::POST, Method::PUT, Method::DELETE, Method::OPTIONS])
        .allow_headers([header::CONTENT_TYPE, HeaderName::from_static("x-access-key")]);
    let list: Vec<HeaderValue> = origins
        .split(',')
        .map(str::trim)
        .filter(|o| !o.is_empty() && *o != "*")
        .filter_map(|o| o.trim_end_matches('/').parse().ok())
        .collect();
    if list.is_empty() {
        base.allow_origin(Any)
    } else {
        base.allow_origin(AllowOrigin::list(list))
    }
}

fn app(state: AppState, static_dir: Option<String>) -> Router {
    let api = Router::new()
        .route("/api/health", get(health))
        .route("/api/overview", get(overview))
        .route("/api/vehicles", get(list_vehicles).post(create_vehicle))
        .route("/api/vehicles/{id}", axum::routing::put(update_vehicle).delete(delete_vehicle))
        .route("/api/drivers", get(list_drivers).post(create_driver))
        .route("/api/drivers/{id}", axum::routing::put(update_driver).delete(delete_driver))
        .route("/api/trips", get(list_trips).post(create_trip))
        .route("/api/trips/{id}", get(get_trip).put(update_trip).delete(delete_trip))
        .route("/api/trips/{id}/start", post(start_trip))
        .route("/api/trips/{id}/finish", post(finish_trip))
        .route("/api/trips/{id}/cancel", post(cancel_trip));

    let mut router = api;
    if let Some(dir) = static_dir {
        tracing::info!("servindo o frontend de {dir}");
        router = router.fallback_service(ServeDir::new(dir));
    }
    router
        .layer(middleware::from_fn_with_state(state.clone(), require_key))
        .layer(cors_layer())
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info,tower_http=warn".into()),
        )
        .init();

    let db_path = std::env::var("DATABASE_PATH").unwrap_or_else(|_| "diario.db".into());
    let port: u16 = std::env::var("PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(8080);
    let access_key = std::env::var("ACCESS_KEY").ok().filter(|k| !k.trim().is_empty());
    let static_dir = std::env::var("STATIC_DIR")
        .ok()
        .or_else(|| FsPath::new("../frontend/index.html").exists().then(|| "../frontend".into()))
        .filter(|d| !d.is_empty());

    let db = Db::open(&db_path).unwrap_or_else(|e| panic!("não foi possível abrir {db_path}: {e}"));
    tracing::info!("banco de dados: {db_path}");
    if access_key.is_none() {
        tracing::warn!("ACCESS_KEY não definida: a API está aberta para qualquer pessoa");
    }

    let router = app(state(db, access_key), static_dir);
    let addr = SocketAddr::from(([0, 0, 0, 0], port));
    let listener = tokio::net::TcpListener::bind(addr).await.expect("porta ocupada");
    tracing::info!("Diário de Bordo ouvindo em http://{addr}");
    axum::serve(listener, router)
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await
        .expect("falha no servidor");
}

fn state(db: Db, access_key: Option<String>) -> AppState {
    AppState { db, access_key }
}
