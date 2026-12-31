use axum::{extract::State, routing::get, Json, Router};
use barrier_zero::{
    config::AppConfig,
    gemini::GeminiClient,
    rate_limit::IpRateLimiter,
};
use serde::Serialize;
use std::{net::SocketAddr, sync::Arc};
use tower_http::{
    cors::CorsLayer,
    services::{ServeDir, ServeFile},
};
use tracing::info;

#[derive(Clone)]
struct AppState {
    config: AppConfig,
    gemini: GeminiClient,
    limiter: Arc<IpRateLimiter>,
}

#[derive(Serialize)]
struct HealthResponse {
    status: &'static str,
    service: &'static str,
    version: &'static str,
    gemini_key_configured: bool,
    rate_limit_per_min: u32,
    active_rate_limit_buckets: usize,
    models: HealthModels,
}

#[derive(Serialize)]
struct HealthModels {
    reasoning: String,
    escalation: String,
    decision: String,
    tts: String,
}

async fn health_handler(State(state): State<AppState>) -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok",
        service: "barrier-zero",
        version: env!("CARGO_PKG_VERSION"),
        gemini_key_configured: state.gemini.is_configured(),
        rate_limit_per_min: state.config.rate_limit_per_min,
        active_rate_limit_buckets: state.limiter.active_buckets(),
        models: HealthModels {
            reasoning: state.config.reasoning_model.clone(),
            escalation: state.config.escalation_model.clone(),
            decision: state.config.decision_model.clone(),
            tts: state.config.tts_model.clone(),
        },
    })
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let _ = dotenvy::dotenv();
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "barrier_zero=info,tower_http=info".into()),
        )
        .init();

    let config = AppConfig::from_env();
    let gemini = GeminiClient::new(
        config.gemini_base_url.clone(),
        config.gemini_api_key.clone(),
    )?;
    let limiter = Arc::new(IpRateLimiter::new(config.rate_limit_per_min));

    let index_fallback = format!("{}/index.html", config.static_dir);
    let static_files =
        ServeDir::new(&config.static_dir).not_found_service(ServeFile::new(index_fallback));

    let port = config.port;
    let state = AppState {
        config,
        gemini,
        limiter,
    };

    let app = Router::new()
        .route("/api/health", get(health_handler))
        .fallback_service(static_files)
        .layer(CorsLayer::permissive())
        .with_state(state);

    let addr = SocketAddr::from(([0, 0, 0, 0], port));
    info!("BarrierZero server listening on http://{addr}");
    let listener = tokio::net::TcpListener::bind(addr).await?;
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown_signal())
    .await?;

    Ok(())
}

async fn shutdown_signal() {
    let _ = tokio::signal::ctrl_c().await;
}
