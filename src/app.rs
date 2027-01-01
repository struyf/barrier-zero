use crate::{
    config::AppConfig,
    fetch_target::{fetch_and_sanitize_target, FetchTargetError, FetchTargetRequest},
    gemini::{GeminiClient, GeminiError},
    persona::{run_persona_step, PersonaStepRequest, MAX_ALLOWED_STEPS},
    rate_limit::IpRateLimiter,
    remediate::{
        run_remediation, strip_probe_artifacts, validate_remediate_html_size, RemediateRequest,
    },
    targets::{builtin_targets, TargetsResponse},
    triage::{run_triage, TriageRequest},
    tts::{
        normalize_tts_transcript, sanitize_tts_voice, synthesize_tts_cached, TtsCache, TtsRequest,
    },
};
use axum::{
    extract::{ConnectInfo, DefaultBodyLimit, Request, State},
    http::{header, HeaderMap, HeaderName, HeaderValue, StatusCode},
    middleware::{self, Next},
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

pub const MAX_API_BODY_BYTES: usize = 512 * 1024;
pub const MAX_ROUTER_BODY_BYTES: usize = 1024 * 1024;

pub const BRANDED_FAVICON_SVG: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect x="1" y="1" width="30" height="30" rx="7" fill="#09090b" stroke="#3f3f46" stroke-width="1.5"/><text x="16" y="21.5" text-anchor="middle" fill="#fafafa" font-family="ui-monospace,SFMono-Regular,Menlo,Consolas,monospace" font-size="15.5" font-weight="800" letter-spacing="-0.8">B0</text></svg>"##;

pub async fn security_headers_middleware(req: Request, next: Next) -> Response {
    let mut resp = next.run(req).await;
    let headers = resp.headers_mut();
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("strict-origin-when-cross-origin"),
    );
    headers.insert(
        HeaderName::from_static("permissions-policy"),
        HeaderValue::from_static("camera=(), microphone=(), geolocation=()"),
    );
    resp
}

#[derive(Clone)]
pub struct AppState {
    pub config: AppConfig,
    pub gemini: GeminiClient,
    pub limiter: Arc<IpRateLimiter>,
    pub tts_cache: Arc<TtsCache>,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    retry_after_seconds: Option<u64>,
}

fn error_response(status: StatusCode, code: &'static str, message: impl Into<String>) -> Response {
    error_response_with_retry(status, code, message, None)
}

fn error_response_with_retry(
    status: StatusCode,
    code: &'static str,
    message: impl Into<String>,
    retry_after_seconds: Option<u64>,
) -> Response {
    let mut resp = (
        status,
        Json(ApiErrorBody {
            error: message.into(),
            code,
            retry_after_seconds,
        }),
    )
        .into_response();
    if let Some(secs) = retry_after_seconds {
        if let Ok(val) = HeaderValue::from_str(&secs.to_string()) {
            resp.headers_mut().insert(header::RETRY_AFTER, val);
        }
    }
    resp
}

fn rate_limit_response() -> Response {
    error_response_with_retry(
        StatusCode::TOO_MANY_REQUESTS,
        "rate_limited",
        "Rate limit exceeded for this IP; please wait a moment and try again.",
        Some(15),
    )
}

fn gemini_error_response(err: GeminiError) -> Response {
    match err {
        GeminiError::MissingApiKey => error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "gemini_not_configured",
            "GEMINI_API_KEY is not configured on the server.",
        ),
        GeminiError::HttpStatus { status: 429, message } => error_response_with_retry(
            StatusCode::TOO_MANY_REQUESTS,
            "gemini_quota_exceeded",
            format!("Gemini API rate limit or quota exceeded: {message}"),
            Some(20),
        ),
        GeminiError::HttpStatus { status: 503, message } => error_response_with_retry(
            StatusCode::SERVICE_UNAVAILABLE,
            "gemini_unavailable",
            format!("Gemini API temporarily unavailable: {message}"),
            Some(10),
        ),
        GeminiError::HttpStatus { status, message } => error_response(
            StatusCode::BAD_GATEWAY,
            "gemini_upstream_error",
            format!("Gemini API returned HTTP {status}: {message}"),
        ),
        GeminiError::Transport(msg) => error_response(
            StatusCode::BAD_GATEWAY,
            "gemini_transport_error",
            format!("Failed to reach Gemini API: {msg}"),
        ),
        GeminiError::EmptyOutput(kind) => error_response(
            StatusCode::BAD_GATEWAY,
            "gemini_empty_output",
            format!("Gemini API returned empty {kind} output."),
        ),
        GeminiError::Decode(msg) => error_response(
            StatusCode::BAD_GATEWAY,
            "gemini_decode_error",
            format!("Failed to parse Gemini API response: {msg}"),
        ),
    }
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
        // Cloud Run / Google Front End appends the real client IP on the right.
        // Reading right-to-left prevents clients from spoofing left-hand entries.
        for candidate in xff.split(',').rev().map(str::trim) {
            if let Ok(ip) = candidate.parse::<IpAddr>() {
                return ip;
            }
        }
    }
    if let Some(ConnectInfo(addr)) = connect_info {
        return addr.ip();
    }
    IpAddr::V4(Ipv4Addr::LOCALHOST)
}

async fn favicon_handler() -> Response {
    (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, HeaderValue::from_static("image/svg+xml")),
            (
                header::CACHE_CONTROL,
                HeaderValue::from_static("public, max-age=86400"),
            ),
        ],
        BRANDED_FAVICON_SVG,
    )
        .into_response()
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
        return rate_limit_response();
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

async fn triage_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    connect_info: Option<ConnectInfo<SocketAddr>>,
    Json(payload): Json<TriageRequest>,
) -> Response {
    let client_ip = extract_client_ip(&headers, connect_info);
    if !state.limiter.check_and_consume(client_ip, 1.0) {
        return rate_limit_response();
    }

    if payload.probe.nodes.is_empty()
        && payload.probe.defects.is_empty()
        && payload.probe.visible_copy_sample.trim().is_empty()
        && payload.probe.viewport_width <= 0.0
    {
        return error_response(
            StatusCode::BAD_REQUEST,
            "invalid_probe_snapshot",
            "ProbeSnapshot is empty; mount and probe a target before running triage.",
        );
    }

    match run_triage(&state.gemini, &state.config.decision_model, &payload).await {
        Ok(res) => (StatusCode::OK, Json(res)).into_response(),
        Err(err) => gemini_error_response(err),
    }
}

async fn persona_step_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    connect_info: Option<ConnectInfo<SocketAddr>>,
    Json(payload): Json<PersonaStepRequest>,
) -> Response {
    let client_ip = extract_client_ip(&headers, connect_info);
    if !state.limiter.check_and_consume(client_ip, 1.0) {
        return rate_limit_response();
    }

    if payload.user_goal.trim().is_empty() {
        return error_response(
            StatusCode::BAD_REQUEST,
            "invalid_user_goal",
            "user_goal must be non-empty when running a persona step.",
        );
    }

    if payload.step_index == 0 || payload.max_steps == 0 || payload.max_steps > MAX_ALLOWED_STEPS {
        return error_response(
            StatusCode::BAD_REQUEST,
            "invalid_step_bounds",
            format!(
                "step_index must be >= 1 and max_steps must be between 1 and {MAX_ALLOWED_STEPS}."
            ),
        );
    }

    if payload.probe.nodes.is_empty()
        && payload.probe.defects.is_empty()
        && payload.probe.visible_copy_sample.trim().is_empty()
        && payload.probe.viewport_width <= 0.0
    {
        return error_response(
            StatusCode::BAD_REQUEST,
            "invalid_probe_snapshot",
            "ProbeSnapshot is empty; mount and probe a target before stepping a persona.",
        );
    }

    match run_persona_step(&state.gemini, &state.config.reasoning_model, &payload).await {
        Ok(res) => (StatusCode::OK, Json(res)).into_response(),
        Err(err) => gemini_error_response(err),
    }
}

async fn tts_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    connect_info: Option<ConnectInfo<SocketAddr>>,
    Json(payload): Json<TtsRequest>,
) -> Response {
    let client_ip = extract_client_ip(&headers, connect_info);
    if !state.limiter.check_and_consume(client_ip, 1.0) {
        return rate_limit_response();
    }

    let Some(transcript) = normalize_tts_transcript(&payload.transcript) else {
        return error_response(
            StatusCode::BAD_REQUEST,
            "empty_transcript",
            "transcript must contain non-empty text to synthesize.",
        );
    };

    let voice = sanitize_tts_voice(payload.voice.as_deref());

    match synthesize_tts_cached(
        &state.gemini,
        &state.tts_cache,
        &state.config.tts_model,
        &transcript,
        &voice,
    )
    .await
    {
        Ok(res) => {
            let cache_status = if res.cache_hit { "HIT" } else { "MISS" };
            let key_prefix = &res.cache_key_sha256[..16];
            let mut resp_headers = HeaderMap::new();
            resp_headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("audio/wav"));
            resp_headers.insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static("private, max-age=300"),
            );
            resp_headers.insert(
                HeaderName::from_static("x-tts-cache"),
                HeaderValue::from_static(cache_status),
            );
            if let Ok(val) = HeaderValue::from_str(&res.voice) {
                resp_headers.insert(HeaderName::from_static("x-tts-voice"), val);
            }
            if let Ok(val) = HeaderValue::from_str(&res.transcript_chars.to_string()) {
                resp_headers.insert(HeaderName::from_static("x-tts-chars"), val);
            }
            if let Ok(val) = HeaderValue::from_str(key_prefix) {
                resp_headers.insert(HeaderName::from_static("x-tts-key"), val);
            }
            (StatusCode::OK, resp_headers, res.wav_bytes).into_response()
        }
        Err(err) => gemini_error_response(err),
    }
}

async fn remediate_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    connect_info: Option<ConnectInfo<SocketAddr>>,
    Json(payload): Json<RemediateRequest>,
) -> Response {
    let client_ip = extract_client_ip(&headers, connect_info);
    if !state.limiter.check_and_consume(client_ip, 1.0) {
        return rate_limit_response();
    }

    let clean_original_html = strip_probe_artifacts(&payload.original_html);
    if clean_original_html.is_empty() {
        return error_response(
            StatusCode::BAD_REQUEST,
            "empty_html",
            "original_html must contain non-empty HTML source to remediate.",
        );
    }

    if let Err(msg) = validate_remediate_html_size(&clean_original_html) {
        return error_response(StatusCode::PAYLOAD_TOO_LARGE, "payload_too_large", msg);
    }

    match run_remediation(
        &state.gemini,
        &state.config.reasoning_model,
        &state.config.escalation_model,
        &payload,
    )
    .await
    {
        Ok(res) => (StatusCode::OK, Json(res)).into_response(),
        Err(err) => gemini_error_response(err),
    }
}

fn build_base_api_router(state: AppState) -> Router {
    let mutation_routes = Router::new()
        .route("/api/fetch-target", post(fetch_target_handler))
        .route("/api/triage", post(triage_handler))
        .route("/api/persona/step", post(persona_step_handler))
        .route("/api/tts", post(tts_handler))
        .route("/api/remediate", post(remediate_handler))
        .layer(DefaultBodyLimit::max(MAX_API_BODY_BYTES));

    Router::new()
        .route("/favicon.ico", get(favicon_handler))
        .route("/api/health", get(health_handler))
        .route("/api/targets", get(targets_handler))
        .merge(mutation_routes)
        .with_state(state)
}

pub fn build_api_router(state: AppState) -> Router {
    build_base_api_router(state)
        .layer(DefaultBodyLimit::max(MAX_ROUTER_BODY_BYTES))
        .layer(CorsLayer::permissive())
        .layer(middleware::from_fn(security_headers_middleware))
}

pub fn build_router(state: AppState) -> Router {
    let index_fallback = format!("{}/index.html", state.config.static_dir);
    let static_files =
        ServeDir::new(&state.config.static_dir).not_found_service(ServeFile::new(index_fallback));

    build_base_api_router(state)
        .fallback_service(static_files)
        .layer(DefaultBodyLimit::max(MAX_ROUTER_BODY_BYTES))
        .layer(CorsLayer::permissive())
        .layer(middleware::from_fn(security_headers_middleware))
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
        let tts_cache = Arc::new(crate::tts::TtsCache::default());
        AppState {
            config,
            gemini,
            limiter,
            tts_cache,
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

    #[tokio::test]
    async fn triage_endpoint_calls_gemini_decision_2_and_returns_calibrated_rubrics() {
        use axum::{
            extract::State as AxumState,
            http::HeaderMap as AxumHeaders,
            routing::post as axum_post,
            Json as AxumJson, Router as AxumRouter,
        };
        use serde_json::json;
        use tokio::sync::Mutex;

        type CapturedDecision = Arc<Mutex<Option<(String, Value)>>>;

        let captured: CapturedDecision = Arc::new(Mutex::new(None));
        let mock_state = captured.clone();

        let mock_app = AxumRouter::new()
            .route(
                "/v1beta/decisions",
                axum_post(
                    |AxumState(slot): AxumState<CapturedDecision>,
                     headers: AxumHeaders,
                     AxumJson(body): AxumJson<Value>| async move {
                        let key = headers
                            .get("x-goog-api-key")
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or_default()
                            .to_string();
                        *slot.lock().await = Some((key, body));
                        AxumJson(json!({
                            "answers": {
                                "focus_escapability": {
                                    "type": "choice",
                                    "choice": "trapped",
                                    "confidence": 0.962,
                                    "probabilities": {
                                        "trapped": 0.962,
                                        "escapable": 0.038
                                    }
                                },
                                "visual_clipping": {
                                    "type": "score",
                                    "score": 1.74,
                                    "confidence": 0.78,
                                    "probabilities": {
                                        "0": 0.02,
                                        "1": 0.22,
                                        "2": 0.76
                                    },
                                    "legend": {
                                        "0": "None",
                                        "1": "Minor",
                                        "2": "Severe"
                                    }
                                },
                                "screen_reader_clarity": {
                                    "type": "score",
                                    "score": 1.85,
                                    "confidence": 0.87,
                                    "probabilities": {
                                        "0": 0.01,
                                        "1": 0.13,
                                        "2": 0.86
                                    },
                                    "legend": {
                                        "0": "Clear",
                                        "1": "Ambiguous",
                                        "2": "Broken"
                                    }
                                },
                                "plain_language_clarity": {
                                    "type": "score",
                                    "score": 1.62,
                                    "confidence": 0.69,
                                    "probabilities": {
                                        "0": 0.05,
                                        "1": 0.28,
                                        "2": 0.67
                                    },
                                    "legend": {
                                        "0": "Plain & clear",
                                        "1": "Moderately complex",
                                        "2": "Opaque jargon"
                                    }
                                }
                            },
                            "usage": {
                                "total_tokens": 384,
                                "total_input_tokens": 384,
                                "total_output_tokens": 0
                            }
                        }))
                    },
                ),
            )
            .with_state(mock_state);

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server_handle = tokio::spawn(async move {
            let _ = axum::serve(listener, mock_app).await;
        });

        let mut config = AppConfig::from_env();
        config.gemini_base_url = format!("http://{addr}");
        config.gemini_api_key = Some("mock-test-key-do-not-use".to_string());
        config.decision_model = "gemini-decision-2".to_string();
        config.rate_limit_per_min = 30;
        let gemini = GeminiClient::new(
            config.gemini_base_url.clone(),
            config.gemini_api_key.clone(),
        )
        .expect("client");
        let state = AppState {
            config,
            gemini,
            limiter: Arc::new(IpRateLimiter::new(30)),
            tts_cache: Arc::new(crate::tts::TtsCache::default()),
        };

        let app = build_api_router(state);
        let payload = json!({
            "target_title": "Municipal Housing & Utility Assistance Portal",
            "user_goal": "Submit utility relief application without keyboard traps",
            "probe": {
                "viewport_mode": "mobile_360",
                "viewport_width": 360,
                "viewport_height": 480,
                "active_node_id": "bz-4",
                "modal_trap_detected": true,
                "nodes": [
                    {
                        "node_id": "bz-4",
                        "tag": "button",
                        "role": "button",
                        "accessible_name": "",
                        "visible_text": "",
                        "tab_index": 0,
                        "focusable": true,
                        "disabled": false,
                        "rect": { "x": 310, "y": 420, "width": 88, "height": 36 },
                        "clipped_x": true,
                        "clipped_y": false,
                        "occluded": false,
                        "contrast_ratio": 2.4,
                        "small_touch_target": true
                    }
                ],
                "defects": [
                    {
                        "kind": "focus_trap",
                        "severity": "critical",
                        "node_id": "bz-4",
                        "detail": "Modal traps focus when pressing Escape"
                    }
                ],
                "visible_copy_sample": "Pursuant to Municipal Ordinance 42-B, remit attested affidavit."
            }
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/triage")
            .header("content-type", "application/json")
            .header("x-forwarded-for", "198.51.100.10")
            .body(Body::from(payload.to_string()))
            .unwrap();

        let resp = app.oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let body: Value = serde_json::from_slice(&bytes).unwrap();

        assert_eq!(body["model"], "gemini-decision-2");
        assert_eq!(body["input_tokens"], 384);
        assert_eq!(body["output_tokens"], 0);
        assert!(body["latency_ms"].is_u64());
        assert_eq!(body["answers"]["focus_escapability"]["choice"], "trapped");
        assert!(
            body["answers"]["visual_clipping"]["score"]
                .as_f64()
                .unwrap()
                > 1.7
        );
        assert!(
            body["answers"]["screen_reader_clarity"]["score"]
                .as_f64()
                .unwrap()
                > 1.8
        );
        assert!(
            body["answers"]["plain_language_clarity"]["score"]
                .as_f64()
                .unwrap()
                > 1.6
        );

        // Verify exact wire contract sent to mock Gemini Decisions endpoint
        let sent = captured.lock().await.clone().expect("upstream request captured");
        assert_eq!(sent.0, "mock-test-key-do-not-use");
        assert_eq!(sent.1["model"], "gemini-decision-2");
        assert!(sent.1["questions"]["focus_escapability"].is_object());
        assert!(sent.1["questions"]["visual_clipping"].is_object());
        assert!(sent.1["questions"]["screen_reader_clarity"].is_object());
        assert!(sent.1["questions"]["plain_language_clarity"].is_object());
        assert!(sent.1["input"]
            .as_str()
            .unwrap()
            .contains("modal_trap_detected=true"));

        server_handle.abort();
    }

    #[tokio::test]
    async fn triage_endpoint_returns_503_when_api_key_missing_and_400_on_empty_probe() {
        let app = build_api_router(test_state(10));

        // Empty probe -> 400 Bad Request
        let empty_req = Request::builder()
            .method("POST")
            .uri("/api/triage")
            .header("content-type", "application/json")
            .header("x-forwarded-for", "198.51.100.22")
            .body(Body::from(
                r#"{"target_title":"Test","user_goal":"Test","probe":{}}"#,
            ))
            .unwrap();
        let empty_resp = app.clone().oneshot(empty_req).await.unwrap();
        assert_eq!(empty_resp.status(), StatusCode::BAD_REQUEST);

        // Valid probe without GEMINI_API_KEY -> 503 Service Unavailable
        let valid_req = Request::builder()
            .method("POST")
            .uri("/api/triage")
            .header("content-type", "application/json")
            .header("x-forwarded-for", "198.51.100.22")
            .body(Body::from(
                r#"{"target_title":"Test","user_goal":"Submit","probe":{"viewport_mode":"desktop","viewport_width":1024,"viewport_height":768,"visible_copy_sample":"Submit form"}}"#,
            ))
            .unwrap();
        let missing_key_resp = app.oneshot(valid_req).await.unwrap();
        assert_eq!(missing_key_resp.status(), StatusCode::SERVICE_UNAVAILABLE);
        let bytes = missing_key_resp.into_body().collect().await.unwrap().to_bytes();
        let json: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["code"], "gemini_not_configured");
    }

    #[tokio::test]
    async fn persona_step_endpoint_chains_stateful_interactions_with_store_true() {
        use axum::{
            extract::State as AxumState,
            http::HeaderMap as AxumHeaders,
            routing::post as axum_post,
            Json as AxumJson, Router as AxumRouter,
        };
        use serde_json::json;
        use tokio::sync::Mutex;

        type CapturedInteractions = Arc<Mutex<Vec<(String, Value)>>>;

        let captured: CapturedInteractions = Arc::new(Mutex::new(Vec::new()));
        let mock_state = captured.clone();

        let mock_app = AxumRouter::new()
            .route(
                "/v1beta/interactions",
                axum_post(
                    |AxumState(log): AxumState<CapturedInteractions>,
                     headers: AxumHeaders,
                     AxumJson(body): AxumJson<Value>| async move {
                        let key = headers
                            .get("x-goog-api-key")
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or_default()
                            .to_string();
                        let mut guard = log.lock().await;
                        let turn = guard.len() + 1;
                        guard.push((key, body));
                        drop(guard);

                        if turn == 1 {
                            AxumJson(json!({
                                "id": "v1_interaction_turn_1",
                                "status": "completed",
                                "steps": [{
                                    "type": "model_output",
                                    "content": [{
                                        "type": "text",
                                        "text": "{\"action\":\"ESCAPE\",\"target_node_id\":\"\",\"persona_thought\":\"I am inside the help dialog. Trying Escape to close it.\",\"spoken_screen_reader\":\"Dialog: Document Upload Help. Text input, Municipal Dossier Reference.\",\"barrier_summary\":\"\"}"
                                    }]
                                }],
                                "usage": {
                                    "total_tokens": 520,
                                    "total_input_tokens": 410,
                                    "total_cached_tokens": 0,
                                    "total_output_tokens": 110,
                                    "total_thought_tokens": 40
                                }
                            }))
                        } else {
                            AxumJson(json!({
                                "id": "v1_interaction_turn_2",
                                "status": "completed",
                                "steps": [{
                                    "type": "model_output",
                                    "content": [{
                                        "type": "text",
                                        "text": "{\"action\":\"BLOCKED\",\"target_node_id\":\"\",\"persona_thought\":\"Escape did not close the dialog and the close icon has no accessible name. I am trapped.\",\"spoken_screen_reader\":\"Dialog still open. Escape had no effect. Unlabeled button.\",\"barrier_summary\":\"Modal traps keyboard focus: Escape fails and the close icon button is unlabeled.\"}"
                                    }]
                                }],
                                "usage": {
                                    "total_tokens": 640,
                                    "total_input_tokens": 510,
                                    "total_cached_tokens": 350,
                                    "total_output_tokens": 130,
                                    "total_thought_tokens": 45
                                }
                            }))
                        }
                    },
                ),
            )
            .with_state(mock_state);

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server_handle = tokio::spawn(async move {
            let _ = axum::serve(listener, mock_app).await;
        });

        let mut config = AppConfig::from_env();
        config.gemini_base_url = format!("http://{addr}");
        config.gemini_api_key = Some("mock-persona-key-do-not-use".to_string());
        config.reasoning_model = "gemini-helium".to_string();
        config.rate_limit_per_min = 30;
        let gemini = GeminiClient::new(
            config.gemini_base_url.clone(),
            config.gemini_api_key.clone(),
        )
        .expect("client");
        let state = AppState {
            config,
            gemini,
            limiter: Arc::new(IpRateLimiter::new(30)),
            tts_cache: Arc::new(crate::tts::TtsCache::default()),
        };

        let app = build_api_router(state);

        // Turn 1: initial turn without previous_interaction_id
        let turn1_payload = json!({
            "persona_id": "maya",
            "target_title": "Municipal Housing & Utility Assistance Portal",
            "user_goal": "Close the help dialog and submit the application",
            "step_index": 1,
            "max_steps": 6,
            "previous_interaction_id": null,
            "last_action_effect": null,
            "probe": {
                "viewport_mode": "desktop",
                "viewport_width": 1024,
                "viewport_height": 430,
                "active_node_id": "bz-11",
                "modal_trap_detected": true,
                "nodes": [{
                    "node_id": "bz-11",
                    "tag": "input",
                    "role": "textbox",
                    "accessible_name": "Municipal Dossier Reference",
                    "visible_text": "",
                    "tab_index": 0,
                    "focusable": true,
                    "disabled": false,
                    "rect": { "x": 120, "y": 180, "width": 240, "height": 34 }
                }],
                "defects": [{
                    "kind": "focus_trap",
                    "severity": "critical",
                    "node_id": "bz-9",
                    "detail": "Active modal traps keyboard focus"
                }],
                "visible_copy_sample": "Document Upload & Eligibility Help"
            }
        });

        let resp1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/persona/step")
                    .header("content-type", "application/json")
                    .header("x-forwarded-for", "198.51.100.44")
                    .body(Body::from(turn1_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp1.status(), StatusCode::OK);
        let body1: Value =
            serde_json::from_slice(&resp1.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(body1["interaction_id"], "v1_interaction_turn_1");
        assert_eq!(body1["model"], "gemini-helium");
        assert_eq!(body1["action"], "ESCAPE");
        assert!(body1["target_node_id"].is_null());
        assert!(body1["barrier_summary"].is_null());

        // Turn 2: passes previous_interaction_id from Turn 1 and DOM mutation effect
        let turn2_payload = json!({
            "persona_id": "maya",
            "target_title": "Municipal Housing & Utility Assistance Portal",
            "user_goal": "Close the help dialog and submit the application",
            "step_index": 2,
            "max_steps": 6,
            "previous_interaction_id": "v1_interaction_turn_1",
            "last_action_effect": "Pressed Escape, but active modal remained open (focus trap confirmed).",
            "probe": {
                "viewport_mode": "desktop",
                "viewport_width": 1024,
                "viewport_height": 430,
                "active_node_id": "bz-11",
                "modal_trap_detected": true,
                "nodes": [],
                "defects": [{
                    "kind": "focus_trap",
                    "severity": "critical",
                    "node_id": "bz-9",
                    "detail": "Modal remained open after Escape key press"
                }],
                "visible_copy_sample": "Document Upload & Eligibility Help"
            }
        });

        let resp2 = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/persona/step")
                    .header("content-type", "application/json")
                    .header("x-forwarded-for", "198.51.100.44")
                    .body(Body::from(turn2_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp2.status(), StatusCode::OK);
        let body2: Value =
            serde_json::from_slice(&resp2.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(body2["interaction_id"], "v1_interaction_turn_2");
        assert_eq!(body2["action"], "BLOCKED");
        assert!(body2["barrier_summary"]
            .as_str()
            .unwrap()
            .contains("Modal traps keyboard focus"));
        assert_eq!(body2["usage"]["total_cached_tokens"], 350);

        // Verify exact wire contracts on both captured upstream calls
        let calls = captured.lock().await;
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[0].0, "mock-persona-key-do-not-use");
        assert_eq!(calls[0].1["model"], "gemini-helium");
        assert_eq!(calls[0].1["store"], true);
        assert!(calls[0].1.get("previous_interaction_id").is_none());
        assert_eq!(calls[0].1["response_format"]["type"], "text");
        assert_eq!(
            calls[0].1["response_format"]["mime_type"],
            "application/json"
        );

        assert_eq!(calls[1].1["store"], true);
        assert_eq!(
            calls[1].1["previous_interaction_id"],
            "v1_interaction_turn_1"
        );
        assert!(calls[1].1["input"]
            .as_str()
            .unwrap()
            .contains("Pressed Escape, but active modal remained open"));

        server_handle.abort();
    }

    #[tokio::test]
    async fn persona_step_validates_inputs_and_missing_api_key() {
        let app = build_api_router(test_state(10));

        // Empty user_goal -> 400
        let bad_goal = Request::builder()
            .method("POST")
            .uri("/api/persona/step")
            .header("content-type", "application/json")
            .header("x-forwarded-for", "198.51.100.77")
            .body(Body::from(
                r#"{"persona_id":"arthur","user_goal":"   ","step_index":1,"max_steps":6,"probe":{"viewport_mode":"zoom_200","viewport_width":390,"viewport_height":430}}"#,
            ))
            .unwrap();
        let resp = app.clone().oneshot(bad_goal).await.unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        // Missing API key -> 503
        let missing_key = Request::builder()
            .method("POST")
            .uri("/api/persona/step")
            .header("content-type", "application/json")
            .header("x-forwarded-for", "198.51.100.77")
            .body(Body::from(
                r#"{"persona_id":"amina","user_goal":"Toggle weekend swap","step_index":1,"max_steps":6,"probe":{"viewport_mode":"i18n_expand_35","viewport_width":600,"viewport_height":430,"visible_copy_sample":"Shift Swap"}}"#,
            ))
            .unwrap();
        let resp2 = app.oneshot(missing_key).await.unwrap();
        assert_eq!(resp2.status(), StatusCode::SERVICE_UNAVAILABLE);
    }

    #[tokio::test]
    async fn tts_endpoint_synthesizes_wav_omits_store_and_caches_by_sha256() {
        use axum::{
            extract::State as AxumState,
            http::HeaderMap as AxumHeaders,
            routing::post as axum_post,
            Json as AxumJson, Router as AxumRouter,
        };
        use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
        use serde_json::json;
        use tokio::sync::Mutex;

        type CapturedTts = Arc<Mutex<Vec<(String, Value)>>>;

        let captured: CapturedTts = Arc::new(Mutex::new(Vec::new()));
        let mock_state = captured.clone();

        let mock_wav = b"RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x80\xbb\x00\x00\x00\x77\x01\x00\x02\x00\x10\x00data\x00\x00\x00\x00";
        let mock_wav_b64 = BASE64.encode(mock_wav);
        let mock_wav_b64_handler = mock_wav_b64.clone();

        let mock_app = AxumRouter::new()
            .route(
                "/v1beta/interactions",
                axum_post(
                    move |AxumState(log): AxumState<CapturedTts>,
                          headers: AxumHeaders,
                          AxumJson(body): AxumJson<Value>| {
                        let b64 = mock_wav_b64_handler.clone();
                        async move {
                            let key = headers
                                .get("x-goog-api-key")
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or_default()
                                .to_string();
                            log.lock().await.push((key, body));
                            AxumJson(json!({
                                "id": "v1_tts_interaction_1",
                                "status": "completed",
                                "steps": [{
                                    "type": "model_output",
                                    "content": [{
                                        "type": "audio",
                                        "mime_type": "audio/wav",
                                        "data": b64
                                    }]
                                }]
                            }))
                        }
                    },
                ),
            )
            .with_state(mock_state);

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server_handle = tokio::spawn(async move {
            let _ = axum::serve(listener, mock_app).await;
        });

        let mut config = AppConfig::from_env();
        config.gemini_base_url = format!("http://{addr}");
        config.gemini_api_key = Some("mock-tts-key-do-not-use".to_string());
        config.tts_model = "gemini-3.8-flash-tts".to_string();
        config.rate_limit_per_min = 30;
        let gemini = GeminiClient::new(
            config.gemini_base_url.clone(),
            config.gemini_api_key.clone(),
        )
        .expect("client");
        let state = AppState {
            config,
            gemini,
            limiter: Arc::new(IpRateLimiter::new(30)),
            tts_cache: Arc::new(crate::tts::TtsCache::default()),
        };

        let app = build_api_router(state);

        // Request 1 -> Cache MISS, calls upstream gemini-3.8-flash-tts
        let req1 = Request::builder()
            .method("POST")
            .uri("/api/tts")
            .header("content-type", "application/json")
            .header("x-forwarded-for", "198.51.100.88")
            .body(Body::from(
                r#"{"transcript":"Button, unlabeled. Dialog open. Escape key had no effect."}"#,
            ))
            .unwrap();
        let resp1 = app.clone().oneshot(req1).await.unwrap();
        assert_eq!(resp1.status(), StatusCode::OK);
        assert_eq!(
            resp1.headers().get("content-type").and_then(|v| v.to_str().ok()),
            Some("audio/wav")
        );
        assert_eq!(
            resp1.headers().get("x-tts-cache").and_then(|v| v.to_str().ok()),
            Some("MISS")
        );
        assert_eq!(
            resp1.headers().get("x-tts-voice").and_then(|v| v.to_str().ok()),
            Some("Kore")
        );
        let bytes1 = resp1.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(bytes1.as_ref(), mock_wav);

        // Request 2 with whitespace-equivalent transcript -> Cache HIT, zero extra upstream calls
        let req2 = Request::builder()
            .method("POST")
            .uri("/api/tts")
            .header("content-type", "application/json")
            .header("x-forwarded-for", "198.51.100.88")
            .body(Body::from(
                r#"{"transcript":"  Button,   unlabeled.\nDialog open. Escape key had no effect.  ","voice":"Kore"}"#,
            ))
            .unwrap();
        let resp2 = app.clone().oneshot(req2).await.unwrap();
        assert_eq!(resp2.status(), StatusCode::OK);
        assert_eq!(
            resp2.headers().get("content-type").and_then(|v| v.to_str().ok()),
            Some("audio/wav")
        );
        assert_eq!(
            resp2.headers().get("x-tts-cache").and_then(|v| v.to_str().ok()),
            Some("HIT")
        );
        let bytes2 = resp2.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(bytes2.as_ref(), mock_wav);

        // Request 3 with >600 chars transcript -> capped safely to <= 600 chars upstream
        let long_transcript = "Unlabeled button trapped inside modal dialog. ".repeat(25);
        let req3 = Request::builder()
            .method("POST")
            .uri("/api/tts")
            .header("content-type", "application/json")
            .header("x-forwarded-for", "198.51.100.88")
            .body(Body::from(
                json!({"transcript": long_transcript, "voice": "Puck"}).to_string(),
            ))
            .unwrap();
        let resp3 = app.oneshot(req3).await.unwrap();
        assert_eq!(resp3.status(), StatusCode::OK);
        assert_eq!(
            resp3.headers().get("x-tts-cache").and_then(|v| v.to_str().ok()),
            Some("MISS")
        );
        assert_eq!(
            resp3.headers().get("x-tts-voice").and_then(|v| v.to_str().ok()),
            Some("Puck")
        );

        let calls = captured.lock().await;
        assert_eq!(calls.len(), 2, "second identical request should hit SHA-256 cache");

        // Verify exact late-2026 TTS wire contract on first upstream call
        assert_eq!(calls[0].0, "mock-tts-key-do-not-use");
        assert_eq!(calls[0].1["model"], "gemini-3.8-flash-tts");
        assert!(
            calls[0].1.get("store").is_none(),
            "TTS requests must omit `store`"
        );
        assert_eq!(calls[0].1["response_format"]["type"], "audio");
        assert_eq!(
            calls[0].1["generation_config"]["speech_config"][0]["voice"],
            "Kore"
        );
        assert_eq!(calls[0].1["input"][0]["type"], "user_input");
        assert_eq!(
            calls[0].1["input"][0]["content"][0]["annotations"][0]["type"],
            "speech_metadata"
        );
        assert_eq!(
            calls[0].1["input"][0]["content"][0]["annotations"][0]["style"],
            "clear neutral assistive screen reader"
        );

        // Verify transcript budget cap on call 2 (req3)
        let sent_long = calls[1].1["input"][0]["content"][0]["text"]
            .as_str()
            .expect("text string");
        assert!(sent_long.chars().count() <= crate::tts::MAX_TTS_TRANSCRIPT_CHARS);
        assert_eq!(
            calls[1].1["generation_config"]["speech_config"][0]["voice"],
            "Puck"
        );

        server_handle.abort();
    }

    #[tokio::test]
    async fn tts_endpoint_validates_empty_transcript_and_missing_api_key() {
        let app = build_api_router(test_state(10));

        // Empty transcript -> 400 Bad Request
        let empty_req = Request::builder()
            .method("POST")
            .uri("/api/tts")
            .header("content-type", "application/json")
            .header("x-forwarded-for", "198.51.100.90")
            .body(Body::from(r#"{"transcript":"   \n\t  "}"#))
            .unwrap();
        let resp1 = app.clone().oneshot(empty_req).await.unwrap();
        assert_eq!(resp1.status(), StatusCode::BAD_REQUEST);
        let body1: Value =
            serde_json::from_slice(&resp1.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(body1["code"], "empty_transcript");

        // Valid transcript without GEMINI_API_KEY -> 503 Service Unavailable
        let missing_key_req = Request::builder()
            .method("POST")
            .uri("/api/tts")
            .header("content-type", "application/json")
            .header("x-forwarded-for", "198.51.100.90")
            .body(Body::from(r#"{"transcript":"Button, Submit Application."}"#))
            .unwrap();
        let resp2 = app.oneshot(missing_key_req).await.unwrap();
        assert_eq!(resp2.status(), StatusCode::SERVICE_UNAVAILABLE);
        let body2: Value =
            serde_json::from_slice(&resp2.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(body2["code"], "gemini_not_configured");
    }

    #[tokio::test]
    async fn remediate_endpoint_synthesizes_patch_strips_probe_and_computes_unified_diff() {
        use axum::{
            extract::State as AxumState,
            http::HeaderMap as AxumHeaders,
            routing::post as axum_post,
            Json as AxumJson, Router as AxumRouter,
        };
        use serde_json::json;
        use tokio::sync::Mutex;

        type CapturedRemediate = Arc<Mutex<Vec<(String, Value)>>>;

        let captured: CapturedRemediate = Arc::new(Mutex::new(Vec::new()));
        let mock_state = captured.clone();

        let patched_html_fenced = "```html\n<!doctype html>\n<html lang=\"en\">\n<body>\n  <button type=\"button\" aria-label=\"Close dialog\" data-bz-id=\"bz-leak\">Close</button>\n  <p>Upload your utility bill to apply for heating support.</p>\n</body>\n</html>\n```";
        let model_json_payload = json!({
            "patched_html": patched_html_fenced,
            "change_summary": "Added accessible close button label, Escape dismissal, and plain-language instructions.",
            "fixes_applied": [
                "Added aria-label='Close dialog' to icon close control",
                "Rewrote bureaucratic ordinance notice into plain language"
            ]
        })
        .to_string();

        let mock_app = AxumRouter::new()
            .route(
                "/v1beta/interactions",
                axum_post(
                    move |AxumState(log): AxumState<CapturedRemediate>,
                          headers: AxumHeaders,
                          AxumJson(body): AxumJson<Value>| {
                        let resp_text = model_json_payload.clone();
                        async move {
                            let key = headers
                                .get("x-goog-api-key")
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or_default()
                                .to_string();
                            log.lock().await.push((key, body));
                            AxumJson(json!({
                                "id": "v1_remediate_1",
                                "status": "completed",
                                "steps": [{
                                    "type": "model_output",
                                    "content": [{
                                        "type": "text",
                                        "text": resp_text
                                    }]
                                }],
                                "usage": {
                                    "total_tokens": 1420,
                                    "total_input_tokens": 920,
                                    "total_cached_tokens": 0,
                                    "total_output_tokens": 500,
                                    "total_thought_tokens": 110
                                }
                            }))
                        }
                    },
                ),
            )
            .with_state(mock_state);

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server_handle = tokio::spawn(async move {
            let _ = axum::serve(listener, mock_app).await;
        });

        let mut config = AppConfig::from_env();
        config.gemini_base_url = format!("http://{addr}");
        config.gemini_api_key = Some("mock-remediate-key-do-not-use".to_string());
        config.reasoning_model = "gemini-helium".to_string();
        config.escalation_model = "gemini-4-neon".to_string();
        config.rate_limit_per_min = 90;
        let gemini = GeminiClient::new(
            config.gemini_base_url.clone(),
            config.gemini_api_key.clone(),
        )
        .expect("client");
        let state = AppState {
            config,
            gemini,
            limiter: Arc::new(IpRateLimiter::new(90)),
            tts_cache: Arc::new(crate::tts::TtsCache::default()),
        };

        let app = build_api_router(state);

        let dirty_original_html = "<!doctype html>\n<html lang=\"en\">\n<body>\n  <button data-bz-id=\"bz-2\">×</button>\n  <p>Pursuant to Ordinance 42-B, remit attested affidavit.</p>\n<script data-bz-probe=\"runtime\">window.__BZ_PROBE__=1;</script>\n</body>\n</html>";

        // 1. Standard repair -> gemini-helium
        let standard_req = json!({
            "original_html": dirty_original_html,
            "target_title": "Municipal Housing Portal",
            "user_goal": "Close dialog and submit",
            "persona_id": "maya",
            "deep_repair": false,
            "probe": {
                "viewport_mode": "desktop",
                "viewport_width": 1024,
                "viewport_height": 430,
                "modal_trap_detected": false,
                "nodes": [],
                "defects": [{
                    "kind": "unlabeled_control",
                    "severity": "high",
                    "node_id": "bz-2",
                    "detail": "Icon button has no accessible name"
                }],
                "visible_copy_sample": "Pursuant to Ordinance 42-B"
            },
            "triage_summary": {
                "answers": {
                    "focus_escapability": { "choice": "escapable", "confidence": 0.9 },
                    "visual_clipping": { "score": 0.3 },
                    "screen_reader_clarity": { "score": 1.6 },
                    "plain_language_clarity": { "score": 1.4 }
                }
            },
            "failed_trace": [{
                "step_index": 1,
                "action": "BLOCKED",
                "persona_thought": "Unlabeled close button.",
                "spoken_screen_reader": "Unlabeled button.",
                "barrier_summary": "Icon button has no accessible name."
            }]
        });

        let resp1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/remediate")
                    .header("content-type", "application/json")
                    .header("x-forwarded-for", "198.51.100.91")
                    .body(Body::from(standard_req.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp1.status(), StatusCode::OK);
        let body1: Value =
            serde_json::from_slice(&resp1.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(body1["model_used"], "gemini-helium");
        assert_eq!(body1["escalated"], false);
        let patched = body1["patched_html"].as_str().expect("patched_html");
        assert!(patched.starts_with("<!doctype html>"));
        assert!(!patched.contains("```"));
        assert!(!patched.contains("data-bz-id"));
        let diff = body1["unified_diff"].as_str().expect("unified_diff");
        assert!(diff.starts_with("--- a/target.html\n+++ b/target.html\n"));
        assert!(diff.contains("@@ "));
        assert!(!diff.contains("data-bz-probe"));
        assert!(!diff.contains("data-bz-id"));
        assert_eq!(body1["fixes_applied"].as_array().unwrap().len(), 2);
        assert_eq!(body1["usage"]["total_tokens"], 1420);

        // 2. Compound trap (focus_escapability=trapped + >=2 severe rubrics >= 1.5) -> escalates to gemini-4-neon
        let compound_req = json!({
            "original_html": dirty_original_html,
            "target_title": "Municipal Housing Portal",
            "user_goal": "Close dialog and submit",
            "persona_id": "maya",
            "deep_repair": false,
            "probe": {
                "viewport_mode": "mobile_360",
                "viewport_width": 360,
                "viewport_height": 480,
                "modal_trap_detected": true,
                "nodes": [],
                "defects": [],
                "visible_copy_sample": "Ordinance 42-B"
            },
            "triage_summary": {
                "answers": {
                    "focus_escapability": { "choice": "trapped", "confidence": 0.96 },
                    "visual_clipping": { "score": 1.72 },
                    "screen_reader_clarity": { "score": 1.85 },
                    "plain_language_clarity": { "score": 1.61 }
                }
            },
            "failed_trace": []
        });

        let resp2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/remediate")
                    .header("content-type", "application/json")
                    .header("x-forwarded-for", "198.51.100.91")
                    .body(Body::from(compound_req.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp2.status(), StatusCode::OK);
        let body2: Value =
            serde_json::from_slice(&resp2.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(body2["model_used"], "gemini-4-neon");
        assert_eq!(body2["escalated"], true);

        // 3. Explicit deep_repair=true -> escalates to gemini-4-neon even without triage_summary
        let deep_req = json!({
            "original_html": dirty_original_html,
            "user_goal": "Close dialog and submit",
            "deep_repair": true,
            "probe": {
                "viewport_mode": "desktop",
                "viewport_width": 1024,
                "viewport_height": 430
            },
            "triage_summary": null,
            "failed_trace": []
        });

        let resp3 = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/remediate")
                    .header("content-type", "application/json")
                    .header("x-forwarded-for", "198.51.100.91")
                    .body(Body::from(deep_req.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp3.status(), StatusCode::OK);
        let body3: Value =
            serde_json::from_slice(&resp3.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(body3["model_used"], "gemini-4-neon");
        assert_eq!(body3["escalated"], true);

        // Inspect captured upstream payloads
        let calls = captured.lock().await;
        assert_eq!(calls.len(), 3);
        assert_eq!(calls[0].0, "mock-remediate-key-do-not-use");
        assert_eq!(calls[0].1["model"], "gemini-helium");
        assert_eq!(calls[0].1["response_format"]["type"], "text");
        assert_eq!(calls[0].1["response_format"]["mime_type"], "application/json");
        let sent_prompt = calls[0].1["input"].as_str().unwrap();
        assert!(!sent_prompt.contains("data-bz-probe"));
        assert!(!sent_prompt.contains("data-bz-id=\"bz-2\""));
        assert_eq!(calls[1].1["model"], "gemini-4-neon");
        assert_eq!(calls[2].1["model"], "gemini-4-neon");

        server_handle.abort();
    }

    #[tokio::test]
    async fn remediate_endpoint_validates_empty_html_and_missing_api_key() {
        let app = build_api_router(test_state(10));

        // Empty HTML -> 400 Bad Request
        let empty_req = Request::builder()
            .method("POST")
            .uri("/api/remediate")
            .header("content-type", "application/json")
            .header("x-forwarded-for", "198.51.100.92")
            .body(Body::from(
                r#"{"original_html":"   ","user_goal":"Fix","deep_repair":false,"probe":{}}"#,
            ))
            .unwrap();
        let resp1 = app.clone().oneshot(empty_req).await.unwrap();
        assert_eq!(resp1.status(), StatusCode::BAD_REQUEST);
        let body1: Value =
            serde_json::from_slice(&resp1.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(body1["code"], "empty_html");

        // Missing API key -> 503 Service Unavailable
        let missing_key_req = Request::builder()
            .method("POST")
            .uri("/api/remediate")
            .header("content-type", "application/json")
            .header("x-forwarded-for", "198.51.100.92")
            .body(Body::from(
                r#"{"original_html":"<html><body><button>X</button></body></html>","user_goal":"Fix","deep_repair":false,"probe":{}}"#,
            ))
            .unwrap();
        let resp2 = app.oneshot(missing_key_req).await.unwrap();
        assert_eq!(resp2.status(), StatusCode::SERVICE_UNAVAILABLE);
        let body2: Value =
            serde_json::from_slice(&resp2.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(body2["code"], "gemini_not_configured");
    }

    #[tokio::test]
    async fn remediate_endpoint_returns_413_when_clean_html_exceeds_256_kb_without_calling_gemini() {
        use axum::{routing::post as axum_post, Json as AxumJson, Router as AxumRouter};
        use serde_json::json;
        use std::sync::atomic::{AtomicUsize, Ordering};

        let upstream_calls = Arc::new(AtomicUsize::new(0));
        let calls_counter = upstream_calls.clone();

        let mock_app = AxumRouter::new().route(
            "/v1beta/interactions",
            axum_post(move || {
                let counter = calls_counter.clone();
                async move {
                    counter.fetch_add(1, Ordering::SeqCst);
                    AxumJson(json!({ "id": "unexpected", "status": "completed", "steps": [] }))
                }
            }),
        );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server_handle = tokio::spawn(async move {
            let _ = axum::serve(listener, mock_app).await;
        });

        let mut config = AppConfig::from_env();
        config.gemini_base_url = format!("http://{addr}");
        config.gemini_api_key = Some("mock-cap-key-do-not-use".to_string());
        config.rate_limit_per_min = 30;
        let gemini = GeminiClient::new(
            config.gemini_base_url.clone(),
            config.gemini_api_key.clone(),
        )
        .expect("client");
        let state = AppState {
            config,
            gemini,
            limiter: Arc::new(IpRateLimiter::new(30)),
            tts_cache: Arc::new(crate::tts::TtsCache::default()),
        };

        let app = build_api_router(state);

        // Build ~268 KB clean HTML (exceeds 256 KB surgical cap, stays below 512 KB API body cap)
        let filler = "x".repeat(crate::remediate::MAX_REMEDIATE_HTML_BYTES + 12 * 1024);
        let oversized_html = format!("<!doctype html><html><body><p>{filler}</p></body></html>");
        let payload = json!({
            "original_html": oversized_html,
            "user_goal": "Fix page",
            "deep_repair": false,
            "probe": {}
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/remediate")
            .header("content-type", "application/json")
            .header("x-forwarded-for", "198.51.100.99")
            .body(Body::from(payload.to_string()))
            .unwrap();

        let resp = app.oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::PAYLOAD_TOO_LARGE);
        let body: Value =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(body["code"], "payload_too_large");
        let err_msg = body["error"].as_str().expect("error string");
        assert!(err_msg.contains("256 KB live surgical remediation limit"));
        assert!(err_msg.contains("Inspect DOM barriers & Rubric Scores directly"));
        assert!(err_msg.contains("URL / HTML"));
        assert_eq!(
            upstream_calls.load(Ordering::SeqCst),
            0,
            "Gemini must not be invoked when HTML exceeds 256 KB cap"
        );

        server_handle.abort();
    }

    #[test]
    fn extract_client_ip_uses_rightmost_proxy_appended_xff_entry() {
        use super::extract_client_ip;
        use axum::http::HeaderMap;
        use std::net::{IpAddr, Ipv4Addr};

        let mut headers = HeaderMap::new();
        headers.insert(
            "x-forwarded-for",
            "10.0.0.1, 198.51.100.7, 203.0.113.42".parse().unwrap(),
        );
        assert_eq!(
            extract_client_ip(&headers, None),
            IpAddr::V4(Ipv4Addr::new(203, 0, 113, 42))
        );

        let mut malformed = HeaderMap::new();
        malformed.insert("x-forwarded-for", "203.0.113.9, not-an-ip".parse().unwrap());
        assert_eq!(
            extract_client_ip(&malformed, None),
            IpAddr::V4(Ipv4Addr::new(203, 0, 113, 9))
        );
    }
}