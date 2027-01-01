pub mod app;
pub mod config;
pub mod fetch_target;
pub mod gemini;
pub mod persona;
pub mod probe;
pub mod rate_limit;
pub mod remediate;
pub mod targets;
pub mod triage;
pub mod tts;

#[cfg(test)]
mod tests {
    use crate::{
        app::{build_router, AppState, MAX_ROUTER_BODY_BYTES},
        config::AppConfig,
        gemini::GeminiClient,
        rate_limit::IpRateLimiter,
        tts::TtsCache,
    };
    use axum::{
        body::Body,
        http::{header, Request, StatusCode},
    };
    use http_body_util::BodyExt;
    use std::sync::Arc;
    use tower::ServiceExt;

    fn integration_test_state() -> AppState {
        let mut config = AppConfig::from_env();
        config.gemini_api_key = None;
        config.rate_limit_per_min = 90;
        let gemini = GeminiClient::new(config.gemini_base_url.clone(), None).expect("client");
        AppState {
            config,
            gemini,
            limiter: Arc::new(IpRateLimiter::new(90)),
            tts_cache: Arc::new(TtsCache::default()),
        }
    }

    fn assert_security_headers(headers: &axum::http::HeaderMap) {
        assert_eq!(
            headers
                .get("x-content-type-options")
                .and_then(|v| v.to_str().ok()),
            Some("nosniff")
        );
        assert_eq!(
            headers.get("x-frame-options").and_then(|v| v.to_str().ok()),
            Some("DENY")
        );
        assert_eq!(
            headers.get("referrer-policy").and_then(|v| v.to_str().ok()),
            Some("strict-origin-when-cross-origin")
        );
        assert_eq!(
            headers
                .get("permissions-policy")
                .and_then(|v| v.to_str().ok()),
            Some("camera=(), microphone=(), geolocation=()")
        );
    }

    #[tokio::test]
    async fn health_and_static_responses_include_production_security_headers_and_body_limit() {
        let router = build_router(integration_test_state());

        // 1. GET /api/health returns 200 OK with all four security headers
        let health_resp = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/health")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(health_resp.status(), StatusCode::OK);
        assert_security_headers(health_resp.headers());

        // 2. Fallback/static asset route also carries all four security headers
        let static_resp = router
            .clone()
            .oneshot(Request::builder().uri("/").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_security_headers(static_resp.headers());

        // 3. Oversized (> 1 MB) request payload is cleanly rejected with 413 Payload Too Large
        let oversized_body = vec![b'a'; MAX_ROUTER_BODY_BYTES + 1024];
        let oversized_resp = router
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/triage")
                    .header("content-type", "application/json")
                    .body(Body::from(oversized_body))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(oversized_resp.status(), StatusCode::PAYLOAD_TOO_LARGE);
        assert_security_headers(oversized_resp.headers());
    }

    #[tokio::test]
    async fn favicon_route_serves_branded_svg_and_never_returns_404() {
        let router = build_router(integration_test_state());

        let resp = router
            .oneshot(
                Request::builder()
                    .uri("/favicon.ico")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_ne!(resp.status(), StatusCode::NOT_FOUND);
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some("image/svg+xml")
        );
        assert!(resp
            .headers()
            .get(header::CACHE_CONTROL)
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default()
            .contains("max-age="));
        assert_security_headers(resp.headers());

        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let body = String::from_utf8(bytes.to_vec()).expect("utf-8 svg");
        assert!(body.contains("<svg"));
        assert!(body.contains("B0"));
    }
}
