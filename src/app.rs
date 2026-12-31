use crate::{
    config::AppConfig,
    fetch_target::{fetch_and_sanitize_target, FetchTargetError, FetchTargetRequest},
    gemini::GeminiClient,
    rate_limit::IpRateLimiter,
    targets::{builtin_targets, TargetsResponse},
};
use axum::{
    extract::{ConnectInfo, DefaultBodyLimit, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde::Serialize;
use std::{
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::Arc,
};
use tower_http::{
    cors::CorsLayer,
    services::{ServeDir, ServeFile},
};

pub const MAX_API_BODY_BYTES: usize = 256 * 1024;

#[derive(Clone)]
pub struct AppState {
    pub config: AppConfig,
    pub gemini: GeminiClient,
    pub limiter: Arc<IpRateLimiter>,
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

#[derive(Serialize)]
struct ApiErrorBody {
    error: String,
    code: &'static str,
}

fn error_response(status: StatusCode, code: &'static str, message: impl Into<String>) -> Response {
    (
        status,
        Json(ApiErrorBody {
            error: message.into(),
            code,
        }),
    )
        .into_response()
}

/// Extracts client IP for per-IP rate limiting, honoring `X-Forwarded-For` on Cloud Run.
pub fn extract_client_ip(
    headers: &HeaderMap,
    connect_info: Option<ConnectInfo<SocketAddr>>,
) -> IpAddr {
    if let Some(xff) = headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
    {
        if let Some(first) = xff.split(',').next().map(str::trim) {
            if let Ok(ip) = first.parse::<IpAddr>() {
                return ip;
            }
        }
    }
    if let Some(ConnectInfo(addr)) = connect_info {
        return addr.ip();
    }
    IpAddr::V4(Ipv4Addr::LOCALHOST)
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

async fn targets_handler() -> Json<TargetsResponse> {
    Json(TargetsResponse {
        targets: builtin_targets(),
    })
}

async fn fetch_target_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    connect_info: Option<ConnectInfo<SocketAddr>>,
    Json(payload): Json<FetchTargetRequest>,
) -> Response {
    let client_ip = extract_client_ip(&headers, connect_info);
    if !state.limiter.check_and_consume(client_ip, 1.0) {
        return error_response(
            StatusCode::TOO_MANY_REQUESTS,
            "rate_limited",
            "Rate limit exceeded for this IP; please wait a moment and try again.",
        );
    }

    match fetch_and_sanitize_target(&payload.url).await {
        Ok(res) => (StatusCode::OK, Json(res)).into_response(),
        Err(FetchTargetError::InvalidUrl(msg)) => {
            error_response(StatusCode::BAD_REQUEST, "invalid_url", msg)
        }
        Err(FetchTargetError::SsrfBlocked(msg)) => {
            error_response(StatusCode::FORBIDDEN, "ssrf_blocked", msg)
        }
        Err(FetchTargetError::PayloadTooLarge(msg)) => {
            error_response(StatusCode::PAYLOAD_TOO_LARGE, "payload_too_large", msg)
        }
        Err(FetchTargetError::UnsupportedContentType(msg)) => error_response(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "unsupported_media_type",
            msg,
        ),
        Err(FetchTargetError::Timeout(msg)) => {
            error_response(StatusCode::GATEWAY_TIMEOUT, "fetch_timeout", msg)
        }
        Err(FetchTargetError::Upstream(msg)) => {
            error_response(StatusCode::BAD_GATEWAY, "upstream_error", msg)
        }
    }
}

pub fn build_api_router(state: AppState) -> Router {
    let mutation_routes = Router::new()
        .route("/api/fetch-target", post(fetch_target_handler))
        .layer(DefaultBodyLimit::max(MAX_API_BODY_BYTES));

    Router::new()
        .route("/api/health", get(health_handler))
        .route("/api/targets", get(targets_handler))
        .merge(mutation_routes)
        .layer(CorsLayer::permissive())
        .with_state(state)
}

pub fn build_router(state: AppState) -> Router {
    let index_fallback = format!("{}/index.html", state.config.static_dir);
    let static_files =
        ServeDir::new(&state.config.static_dir).not_found_service(ServeFile::new(index_fallback));

    build_api_router(state).fallback_service(static_files)
}

#[cfg(test)]
mod tests {
    use super::{build_api_router, AppState};
    use crate::{config::AppConfig, gemini::GeminiClient, rate_limit::IpRateLimiter};
    use axum::{
        body::Body,
        http::{Request, StatusCode},
    };
    use http_body_util::BodyExt;
    use serde_json::Value;
    use std::sync::Arc;
    use tower::ServiceExt;

    fn test_state(rate_limit_per_min: u32) -> AppState {
        let mut config = AppConfig::from_env();
        config.gemini_api_key = None;
        config.rate_limit_per_min = rate_limit_per_min;
        let gemini = GeminiClient::new(config.gemini_base_url.clone(), None).expect("client");
        let limiter = Arc::new(IpRateLimiter::new(rate_limit_per_min));
        AppState {
            config,
            gemini,
            limiter,
        }
    }

    #[tokio::test]
    async fn targets_endpoint_returns_three_showcase_apps() {
        let app = build_api_router(test_state(45));
        let resp = app
            .oneshot(
                Request::builder()
                    .uri("/api/targets")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let json: Value = serde_json::from_slice(&bytes).unwrap();
        let targets = json["targets"].as_array().expect("targets array");
        assert_eq!(targets.len(), 3);
        assert_eq!(targets[0]["id"], "civic-permit");
        assert_eq!(targets[1]["id"], "transit-kiosk");
        assert_eq!(targets[2]["id"], "shift-roster");
    }

    #[tokio::test]
    async fn fetch_target_blocks_ssrf_and_invalid_urls_and_enforces_rate_limit() {
        let app = build_api_router(test_state(3));

        // 1. Metadata IP -> 403 Forbidden
        let req1 = Request::builder()
            .method("POST")
            .uri("/api/fetch-target")
            .header("content-type", "application/json")
            .header("x-forwarded-for", "203.0.113.55")
            .body(Body::from(
                r#"{"url":"http://169.254.169.254/latest/meta-data/"}"#,
            ))
            .unwrap();
        let resp1 = app.clone().oneshot(req1).await.unwrap();
        assert_eq!(resp1.status(), StatusCode::FORBIDDEN);

        // 2. Non-standard port -> 400 Bad Request
        let req2 = Request::builder()
            .method("POST")
            .uri("/api/fetch-target")
            .header("content-type", "application/json")
            .header("x-forwarded-for", "203.0.113.55")
            .body(Body::from(r#"{"url":"https://example.com:8443/"}"#))
            .unwrap();
        let resp2 = app.clone().oneshot(req2).await.unwrap();
        assert_eq!(resp2.status(), StatusCode::BAD_REQUEST);

        // 3. IPv6 loopback -> 403 Forbidden
        let req3 = Request::builder()
            .method("POST")
            .uri("/api/fetch-target")
            .header("content-type", "application/json")
            .header("x-forwarded-for", "203.0.113.55")
            .body(Body::from(r#"{"url":"http://[::1]/"}"#))
            .unwrap();
        let resp3 = app.clone().oneshot(req3).await.unwrap();
        assert_eq!(resp3.status(), StatusCode::FORBIDDEN);

        // 4. 4th request from same IP exceeds bucket capacity of 3 -> 429 Too Many Requests
        let req4 = Request::builder()
            .method("POST")
            .uri("/api/fetch-target")
            .header("content-type", "application/json")
            .header("x-forwarded-for", "203.0.113.55")
            .body(Body::from(r#"{"url":"http://127.0.0.1/"}"#))
            .unwrap();
        let resp4 = app.oneshot(req4).await.unwrap();
        assert_eq!(resp4.status(), StatusCode::TOO_MANY_REQUESTS);
    }
}
