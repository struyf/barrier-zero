use barrier_zero::{
    app::{build_router, AppState},
    config::AppConfig,
    gemini::GeminiClient,
    rate_limit::IpRateLimiter,
    tts::TtsCache,
};
use std::{net::SocketAddr, sync::Arc};
use tracing::info;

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
    let tts_cache = Arc::new(TtsCache::default());

    let port = config.port;
    let state = AppState {
        config,
        gemini,
        limiter,
        tts_cache,
    };

    let app = build_router(state);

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
