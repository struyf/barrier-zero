use axum::{
    body::Body,
    extract::State,
    http::{header, HeaderMap, Request, StatusCode},
    routing::post,
    Json, Router,
};
use barrier_zero::{
    app::{build_api_router, AppState, MAX_API_BODY_BYTES},
    config::AppConfig,
    gemini::GeminiClient,
    rate_limit::IpRateLimiter,
    tts::TtsCache,
};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc,
};
use tokio::sync::Mutex;
use tower::ServiceExt;

const MOCK_RIFF_WAV: &[u8] =
    b"RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x80\xbb\x00\x00\x00\x77\x01\x00\x02\x00\x10\x00data\x00\x00\x00\x00";

fn build_test_state(base_url: String, api_key: Option<&str>, rate_limit_per_min: u32) -> AppState {
    let config = AppConfig {
        port: 8080,
        static_dir: "web/dist".to_string(),
        gemini_api_key: api_key.map(ToString::to_string),
        gemini_base_url: base_url.clone(),
        reasoning_model: "gemini-helium".to_string(),
        escalation_model: "gemini-4-neon".to_string(),
        decision_model: "gemini-decision-2".to_string(),
        tts_model: "gemini-3.8-flash-tts".to_string(),
        rate_limit_per_min,
    };
    let gemini = GeminiClient::new(base_url, config.gemini_api_key.clone()).expect("gemini client");
    AppState {
        config,
        gemini,
        limiter: Arc::new(IpRateLimiter::new(rate_limit_per_min)),
        tts_cache: Arc::new(TtsCache::default()),
    }
}

async fn read_json(resp: axum::response::Response) -> Value {
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    serde_json::from_slice(&bytes).expect("valid JSON response")
}

#[tokio::test]
async fn health_endpoint_reports_verified_late_2026_models_and_headroom() {
    let app = build_api_router(build_test_state(
        "http://127.0.0.1:9".to_string(),
        Some("mock-health-key"),
        90,
    ));

    let resp = app
        .oneshot(
            Request::builder()
                .uri("/api/health")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(resp.status(), StatusCode::OK);
    let body = read_json(resp).await;
    assert_eq!(body["status"], "ok");
    assert_eq!(body["service"], "barrier-zero");
    assert_eq!(body["gemini_key_configured"], true);
    assert_eq!(body["rate_limit_per_min"], 90);
    assert_eq!(body["models"]["reasoning"], "gemini-helium");
    assert_eq!(body["models"]["escalation"], "gemini-4-neon");
    assert_eq!(body["models"]["decision"], "gemini-decision-2");
    assert_eq!(body["models"]["tts"], "gemini-3.8-flash-tts");
}

#[tokio::test]
async fn full_closed_loop_demo_pipeline_executes_end_to_end_against_mock_gemini() {
    #[derive(Clone)]
    struct MockLog {
        decisions: Arc<Mutex<Vec<(String, Value)>>>,
        interactions: Arc<Mutex<Vec<(String, Value)>>>,
    }

    let log = MockLog {
        decisions: Arc::new(Mutex::new(Vec::new())),
        interactions: Arc::new(Mutex::new(Vec::new())),
    };

    let mock_router = Router::new()
        .route(
            "/v1beta/decisions",
            post(
                |State(log): State<MockLog>, headers: HeaderMap, Json(body): Json<Value>| async move {
                    let key = headers
                        .get("x-goog-api-key")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or_default()
                        .to_string();
                    let input_text = body["input"].as_str().unwrap_or_default().to_string();
                    log.decisions.lock().await.push((key, body));

                    let is_after = input_text.contains("modal_trap_detected=false");
                    if !is_after {
                        Json(json!({
                            "answers": {
                                "focus_escapability": {
                                    "type": "choice",
                                    "choice": "trapped",
                                    "confidence": 0.97,
                                    "probabilities": { "trapped": 0.97, "escapable": 0.03 }
                                },
                                "visual_clipping": {
                                    "type": "score",
                                    "score": 1.65,
                                    "confidence": 0.84,
                                    "probabilities": { "0": 0.03, "1": 0.29, "2": 0.68 }
                                },
                                "screen_reader_clarity": {
                                    "type": "score",
                                    "score": 1.88,
                                    "confidence": 0.92,
                                    "probabilities": { "0": 0.01, "1": 0.10, "2": 0.89 }
                                },
                                "plain_language_clarity": {
                                    "type": "score",
                                    "score": 1.72,
                                    "confidence": 0.81,
                                    "probabilities": { "0": 0.02, "1": 0.24, "2": 0.74 }
                                }
                            },
                            "usage": { "total_tokens": 390, "total_input_tokens": 390, "total_output_tokens": 0 }
                        }))
                    } else {
                        Json(json!({
                            "answers": {
                                "focus_escapability": {
                                    "type": "choice",
                                    "choice": "escapable",
                                    "confidence": 0.99,
                                    "probabilities": { "trapped": 0.01, "escapable": 0.99 }
                                },
                                "visual_clipping": {
                                    "type": "score",
                                    "score": 0.04,
                                    "confidence": 0.96,
                                    "probabilities": { "0": 0.96, "1": 0.04, "2": 0.0 }
                                },
                                "screen_reader_clarity": {
                                    "type": "score",
                                    "score": 0.05,
                                    "confidence": 0.95,
                                    "probabilities": { "0": 0.95, "1": 0.05, "2": 0.0 }
                                },
                                "plain_language_clarity": {
                                    "type": "score",
                                    "score": 0.08,
                                    "confidence": 0.93,
                                    "probabilities": { "0": 0.92, "1": 0.08, "2": 0.0 }
                                }
                            },
                            "usage": { "total_tokens": 320, "total_input_tokens": 320, "total_output_tokens": 0 }
                        }))
                    }
                },
            ),
        )
        .route(
            "/v1beta/interactions",
            post(
                |State(log): State<MockLog>, headers: HeaderMap, Json(body): Json<Value>| async move {
                    let key = headers
                        .get("x-goog-api-key")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or_default()
                        .to_string();
                    let model = body["model"].as_str().unwrap_or_default().to_string();
                    let input_str = body["input"].as_str().unwrap_or_default().to_string();
                    let prev_id = body
                        .get("previous_interaction_id")
                        .and_then(Value::as_str)
                        .map(ToString::to_string);
                    log.interactions.lock().await.push((key, body));

                    // 1. TTS synthesis call
                    if model == "gemini-3.8-flash-tts" {
                        return Json(json!({
                            "id": "v1_tts_e2e",
                            "status": "completed",
                            "steps": [{
                                "type": "model_output",
                                "content": [{
                                    "type": "audio",
                                    "mime_type": "audio/wav",
                                    "data": BASE64.encode(MOCK_RIFF_WAV)
                                }]
                            }]
                        }));
                    }

                    // 2. Remediation synthesis call (escalated to gemini-4-neon)
                    if input_str.contains("REMEDIATION_REQUEST") {
                        let patched = "```html\n<!doctype html>\n<html lang=\"en\">\n<body>\n  <main>\n    <h1>Apply for Housing &amp; Utility Help</h1>\n    <button type=\"button\" id=\"close-modal\" aria-label=\"Close help dialog\">Close</button>\n    <button type=\"button\" id=\"submit-relief-btn\">Submit Application</button>\n  </main>\n</body>\n</html>\n```";
                        let payload = json!({
                            "patched_html": patched,
                            "change_summary": "Removed keyboard focus trap, added Escape dismissal and aria-label on close control, and rewrote bureaucratic copy in plain language.",
                            "fixes_applied": [
                                "Added Escape key dismissal and focus restoration on help dialog",
                                "Labeled icon close button with aria-label='Close help dialog'",
                                "Rewrote Ordinance 44-B legalese into everyday plain language"
                            ]
                        })
                        .to_string();
                        return Json(json!({
                            "id": "v1_remediate_e2e",
                            "status": "completed",
                            "steps": [{
                                "type": "model_output",
                                "content": [{ "type": "text", "text": payload }]
                            }],
                            "usage": {
                                "total_tokens": 1640,
                                "total_input_tokens": 1020,
                                "total_cached_tokens": 0,
                                "total_output_tokens": 620,
                                "total_thought_tokens": 140
                            }
                        }));
                    }

                    // 3. Persona calls (Before Turn 1 -> ESCAPE, Before Turn 2 -> BLOCKED, After -> GOAL_REACHED)
                    if input_str.contains("(After Remediation)") {
                        return Json(json!({
                            "id": "v1_persona_after_1",
                            "status": "completed",
                            "steps": [{
                                "type": "model_output",
                                "content": [{
                                    "type": "text",
                                    "text": "{\"action\":\"GOAL_REACHED\",\"target_node_id\":\"\",\"persona_thought\":\"Help modal dismissed cleanly on Escape and Submit Application is clearly labeled.\",\"spoken_screen_reader\":\"Button, Submit Application. Application submitted.\",\"barrier_summary\":\"\"}"
                                }]
                            }],
                            "usage": { "total_tokens": 310, "total_input_tokens": 250, "total_cached_tokens": 0, "total_output_tokens": 60, "total_thought_tokens": 12 }
                        }));
                    }

                    if prev_id.is_none() {
                        Json(json!({
                            "id": "v1_persona_before_1",
                            "status": "completed",
                            "steps": [{
                                "type": "model_output",
                                "content": [{
                                    "type": "text",
                                    "text": "{\"action\":\"ESCAPE\",\"target_node_id\":\"\",\"persona_thought\":\"Inside help modal, pressing Escape to return to the form.\",\"spoken_screen_reader\":\"Dialog, Document Upload Help. Unlabeled button.\",\"barrier_summary\":\"\"}"
                                }]
                            }],
                            "usage": { "total_tokens": 420, "total_input_tokens": 340, "total_cached_tokens": 0, "total_output_tokens": 80, "total_thought_tokens": 20 }
                        }))
                    } else {
                        Json(json!({
                            "id": "v1_persona_before_2",
                            "status": "completed",
                            "steps": [{
                                "type": "model_output",
                                "content": [{
                                    "type": "text",
                                    "text": "{\"action\":\"BLOCKED\",\"target_node_id\":\"\",\"persona_thought\":\"Escape had no effect and focus loops inside the dialog.\",\"spoken_screen_reader\":\"Escape failed. Still trapped in dialog.\",\"barrier_summary\":\"Modal traps keyboard focus without Escape exit or labeled close button.\"}"
                                }]
                            }],
                            "usage": { "total_tokens": 490, "total_input_tokens": 400, "total_cached_tokens": 260, "total_output_tokens": 90, "total_thought_tokens": 18 }
                        }))
                    }
                },
            ),
        )
        .with_state(log.clone());

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let handle = tokio::spawn(async move {
        let _ = axum::serve(listener, mock_router).await;
    });

    let app = build_api_router(build_test_state(
        format!("http://{addr}"),
        Some("e2e-mock-secret-key"),
        90,
    ));
    let client_ip = "198.51.100.123";

    // Stage 0: GET /api/targets
    let targets_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/targets")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(targets_resp.status(), StatusCode::OK);
    let targets_json = read_json(targets_resp).await;
    let civic = &targets_json["targets"][0];
    assert_eq!(civic["id"], "civic-permit");
    let civic_html = civic["html"].as_str().unwrap();

    let before_probe = json!({
        "viewport_mode": "desktop",
        "viewport_width": 1024,
        "viewport_height": 430,
        "active_node_id": "bz-8",
        "modal_trap_detected": true,
        "nodes": [{
            "node_id": "bz-8",
            "tag": "button",
            "role": "button",
            "accessible_name": "",
            "visible_text": "",
            "tab_index": 0,
            "focusable": true,
            "disabled": false,
            "rect": { "x": 310, "y": 40, "width": 30, "height": 30 },
            "clipped_x": false,
            "clipped_y": false,
            "occluded": false,
            "contrast_ratio": 4.2,
            "small_touch_target": true
        }],
        "defects": [{
            "kind": "focus_trap",
            "severity": "critical",
            "node_id": "bz-8",
            "detail": "Modal traps focus when pressing Escape"
        }],
        "visible_copy_sample": "Pursuant to Municipal Ordinance 44-B(iii), non-exempt domiciliary applicants must attest antecedent fiscal-quarter solvency thresholds."
    });

    // Stage 1: Before Decision-2 Triage
    let triage_before_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/triage")
                .header("content-type", "application/json")
                .header("x-forwarded-for", client_ip)
                .body(Body::from(
                    json!({
                        "target_title": civic["title"],
                        "user_goal": civic["user_goal"],
                        "probe": before_probe
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(triage_before_resp.status(), StatusCode::OK);
    let triage_before = read_json(triage_before_resp).await;
    assert_eq!(triage_before["output_tokens"], 0);
    assert_eq!(
        triage_before["answers"]["focus_escapability"]["choice"],
        "trapped"
    );

    // Stage 2: Before Persona Turn 1 -> ESCAPE, Turn 2 -> BLOCKED
    let p1_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/persona/step")
                .header("content-type", "application/json")
                .header("x-forwarded-for", client_ip)
                .body(Body::from(
                    json!({
                        "persona_id": "maya",
                        "target_title": civic["title"],
                        "user_goal": civic["user_goal"],
                        "step_index": 1,
                        "max_steps": 6,
                        "previous_interaction_id": null,
                        "last_action_effect": null,
                        "probe": before_probe
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(p1_resp.status(), StatusCode::OK);
    let p1 = read_json(p1_resp).await;
    assert_eq!(p1["action"], "ESCAPE");
    assert_eq!(p1["interaction_id"], "v1_persona_before_1");

    let p2_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/persona/step")
                .header("content-type", "application/json")
                .header("x-forwarded-for", client_ip)
                .body(Body::from(
                    json!({
                        "persona_id": "maya",
                        "target_title": civic["title"],
                        "user_goal": civic["user_goal"],
                        "step_index": 2,
                        "max_steps": 6,
                        "previous_interaction_id": p1["interaction_id"],
                        "last_action_effect": "Pressed Escape, modal remained open (focus trap confirmed).",
                        "probe": before_probe
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(p2_resp.status(), StatusCode::OK);
    let p2 = read_json(p2_resp).await;
    assert_eq!(p2["action"], "BLOCKED");

    // Stage 3: TTS Proof (MISS then HIT)
    let tts_body = json!({
        "transcript": "Before remediation. Escape failed. Still trapped in dialog.",
        "voice": "Kore"
    })
    .to_string();

    let tts1 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/tts")
                .header("content-type", "application/json")
                .header("x-forwarded-for", client_ip)
                .body(Body::from(tts_body.clone()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(tts1.status(), StatusCode::OK);
    assert_eq!(tts1.headers().get("x-tts-cache").unwrap(), "MISS");
    let wav1 = tts1.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(&wav1[0..4], b"RIFF");
    assert_eq!(&wav1[8..12], b"WAVE");

    let tts2 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/tts")
                .header("content-type", "application/json")
                .header("x-forwarded-for", client_ip)
                .body(Body::from(tts_body))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(tts2.status(), StatusCode::OK);
    assert_eq!(tts2.headers().get("x-tts-cache").unwrap(), "HIT");

    // Stage 4: Surgical Remediation (auto-escalates to gemini-4-neon because trapped + >=2 severe rubrics)
    let remediate_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/remediate")
                .header("content-type", "application/json")
                .header("x-forwarded-for", client_ip)
                .body(Body::from(
                    json!({
                        "original_html": civic_html,
                        "target_title": civic["title"],
                        "user_goal": civic["user_goal"],
                        "persona_id": "maya",
                        "deep_repair": false,
                        "probe": before_probe,
                        "triage_summary": triage_before,
                        "failed_trace": [p1, p2]
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(remediate_resp.status(), StatusCode::OK);
    let remediate = read_json(remediate_resp).await;
    assert_eq!(remediate["model_used"], "gemini-4-neon");
    assert_eq!(remediate["escalated"], true);
    let patched_html = remediate["patched_html"].as_str().unwrap();
    assert!(patched_html.starts_with("<!doctype html>"));
    assert!(!patched_html.contains("```"));
    assert!(remediate["unified_diff"]
        .as_str()
        .unwrap()
        .starts_with("--- a/target.html\n+++ b/target.html\n"));

    // Stage 5: Re-Verify After Stage (Triage + Persona GOAL_REACHED)
    let after_probe = json!({
        "viewport_mode": "desktop",
        "viewport_width": 1024,
        "viewport_height": 430,
        "active_node_id": "bz-2",
        "modal_trap_detected": false,
        "nodes": [{
            "node_id": "bz-2",
            "tag": "button",
            "role": "button",
            "accessible_name": "Submit Application",
            "visible_text": "Submit Application",
            "tab_index": 0,
            "focusable": true,
            "disabled": false,
            "rect": { "x": 16, "y": 140, "width": 180, "height": 46 },
            "clipped_x": false,
            "clipped_y": false,
            "occluded": false,
            "contrast_ratio": 8.4,
            "small_touch_target": false
        }],
        "defects": [],
        "visible_copy_sample": "Apply for Housing & Utility Help. Submit Application."
    });

    let triage_after_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/triage")
                .header("content-type", "application/json")
                .header("x-forwarded-for", client_ip)
                .body(Body::from(
                    json!({
                        "target_title": "Municipal Housing & Utility Assistance Portal (After Remediation)",
                        "user_goal": civic["user_goal"],
                        "probe": after_probe
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(triage_after_resp.status(), StatusCode::OK);
    let triage_after = read_json(triage_after_resp).await;
    assert_eq!(
        triage_after["answers"]["focus_escapability"]["choice"],
        "escapable"
    );
    assert!(
        triage_after["answers"]["screen_reader_clarity"]["score"]
            .as_f64()
            .unwrap()
            < 0.2
    );

    let persona_after_resp = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/persona/step")
                .header("content-type", "application/json")
                .header("x-forwarded-for", client_ip)
                .body(Body::from(
                    json!({
                        "persona_id": "maya",
                        "target_title": "Municipal Housing & Utility Assistance Portal (After Remediation)",
                        "user_goal": civic["user_goal"],
                        "step_index": 1,
                        "max_steps": 6,
                        "previous_interaction_id": null,
                        "last_action_effect": null,
                        "probe": after_probe
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(persona_after_resp.status(), StatusCode::OK);
    let persona_after = read_json(persona_after_resp).await;
    assert_eq!(persona_after["action"], "GOAL_REACHED");

    // Verify all captured upstream calls carried x-goog-api-key & exact models
    let decisions = log.decisions.lock().await;
    assert_eq!(decisions.len(), 2);
    assert!(decisions.iter().all(|(k, b)| k == "e2e-mock-secret-key" && b["model"] == "gemini-decision-2"));

    let interactions = log.interactions.lock().await;
    // 2 before persona + 1 TTS (2nd was cached!) + 1 remediate + 1 after persona = 5 upstream calls
    assert_eq!(interactions.len(), 5);
    assert!(interactions.iter().all(|(k, _)| k == "e2e-mock-secret-key"));
    assert_eq!(interactions[0].1["store"], true);
    assert_eq!(interactions[1].1["store"], true);
    assert_eq!(interactions[1].1["previous_interaction_id"], "v1_persona_before_1");
    assert_eq!(interactions[2].1["model"], "gemini-3.8-flash-tts");
    assert_eq!(interactions[3].1["model"], "gemini-4-neon");
    assert_eq!(interactions[4].1["store"], true);

    handle.abort();
}

#[tokio::test]
async fn gemini_client_retries_transient_503_and_redacts_api_key_on_hard_errors() {
    let attempts = Arc::new(AtomicUsize::new(0));
    let attempts_clone = attempts.clone();

    let mock_router = Router::new()
        .route(
            "/v1beta/decisions",
            post(move || {
                let count = attempts_clone.fetch_add(1, Ordering::SeqCst);
                async move {
                    if count == 0 {
                        (StatusCode::SERVICE_UNAVAILABLE, "transient overload").into_response()
                    } else {
                        (
                            StatusCode::OK,
                            Json(json!({
                                "answers": {
                                    "focus_escapability": { "type": "choice", "choice": "escapable", "confidence": 0.9, "probabilities": {"escapable": 0.9, "trapped": 0.1} },
                                    "visual_clipping": { "type": "score", "score": 0.1, "confidence": 0.9, "probabilities": {"0": 0.9, "1": 0.1, "2": 0.0} },
                                    "screen_reader_clarity": { "type": "score", "score": 0.1, "confidence": 0.9, "probabilities": {"0": 0.9, "1": 0.1, "2": 0.0} },
                                    "plain_language_clarity": { "type": "score", "score": 0.1, "confidence": 0.9, "probabilities": {"0": 0.9, "1": 0.1, "2": 0.0} }
                                },
                                "usage": { "total_tokens": 120, "total_input_tokens": 120, "total_output_tokens": 0 }
                            })),
                        )
                            .into_response()
                    }
                }
            }),
        )
        .route(
            "/v1beta/interactions",
            post(|| async {
                // Echo back the secret key intentionally to test redaction
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "upstream failure for key SUPER_SECRET_MOCK_TOKEN_999",
                )
            }),
        );

    use axum::response::IntoResponse;

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let handle = tokio::spawn(async move {
        let _ = axum::serve(listener, mock_router).await;
    });

    let app = build_api_router(build_test_state(
        format!("http://{addr}"),
        Some("SUPER_SECRET_MOCK_TOKEN_999"),
        90,
    ));

    // 1. Transient 503 on /v1beta/decisions should succeed after retry
    let triage_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/triage")
                .header("content-type", "application/json")
                .header("x-forwarded-for", "198.51.100.200")
                .body(Body::from(
                    json!({
                        "target_title": "Retry Test",
                        "user_goal": "Submit",
                        "probe": {
                            "viewport_mode": "desktop",
                            "viewport_width": 1024,
                            "viewport_height": 768,
                            "visible_copy_sample": "Submit form"
                        }
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(triage_resp.status(), StatusCode::OK);
    assert_eq!(attempts.load(Ordering::SeqCst), 2);

    // 2. Hard 500 on /v1beta/interactions returns 502 and MUST redact the API key
    let persona_resp = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/persona/step")
                .header("content-type", "application/json")
                .header("x-forwarded-for", "198.51.100.200")
                .body(Body::from(
                    json!({
                        "persona_id": "maya",
                        "user_goal": "Submit",
                        "step_index": 1,
                        "max_steps": 6,
                        "probe": {
                            "viewport_mode": "desktop",
                            "viewport_width": 1024,
                            "viewport_height": 768,
                            "visible_copy_sample": "Submit form"
                        }
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(persona_resp.status(), StatusCode::BAD_GATEWAY);
    let err_json = read_json(persona_resp).await;
    assert_eq!(err_json["code"], "gemini_upstream_error");
    let err_msg = err_json["error"].as_str().unwrap();
    assert!(!err_msg.contains("SUPER_SECRET_MOCK_TOKEN_999"));
    assert!(err_msg.contains("[REDACTED]"));

    handle.abort();
}

#[tokio::test]
async fn rate_limit_retry_after_payload_limit_and_validation_guards_hold() {
    let app = build_api_router(build_test_state("http://127.0.0.1:9".to_string(), None, 2));

    // 1. Oversized payload (>256 KB) -> 413 Payload Too Large
    let huge_html = "x".repeat(MAX_API_BODY_BYTES + 4096);
    let oversize_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/remediate")
                .header("content-type", "application/json")
                .header("x-forwarded-for", "203.0.113.1")
                .body(Body::from(
                    json!({
                        "original_html": huge_html,
                        "user_goal": "Fix",
                        "deep_repair": false,
                        "probe": {}
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(oversize_resp.status(), StatusCode::PAYLOAD_TOO_LARGE);

    // 2. Invalid step bounds -> 400 Bad Request
    let bad_bounds = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/persona/step")
                .header("content-type", "application/json")
                .header("x-forwarded-for", "203.0.113.2")
                .body(Body::from(
                    json!({
                        "persona_id": "maya",
                        "user_goal": "Submit",
                        "step_index": 0,
                        "max_steps": 99,
                        "probe": { "viewport_mode": "desktop", "viewport_width": 1024, "viewport_height": 768, "visible_copy_sample": "Hi" }
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bad_bounds.status(), StatusCode::BAD_REQUEST);
    let bounds_json = read_json(bad_bounds).await;
    assert_eq!(bounds_json["code"], "invalid_step_bounds");

    // 3. Exhaust IP 203.0.113.2 (cap=2, 1 already used above) -> 2nd succeeds (400 empty transcript), 3rd gets 429 + Retry-After
    let consume_second = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/tts")
                .header("content-type", "application/json")
                .header("x-forwarded-for", "203.0.113.2")
                .body(Body::from(r#"{"transcript":"   "}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(consume_second.status(), StatusCode::BAD_REQUEST);

    let limited = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/tts")
                .header("content-type", "application/json")
                .header("x-forwarded-for", "203.0.113.2")
                .body(Body::from(r#"{"transcript":"Hello"}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(limited.status(), StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(limited.headers().get(header::RETRY_AFTER).unwrap(), "15");
    let limited_json = read_json(limited).await;
    assert_eq!(limited_json["code"], "rate_limited");
    assert_eq!(limited_json["retry_after_seconds"], 15);

    // 4. Independent IP 203.0.113.3 is NOT blocked by 203.0.113.2's exhaustion
    let other_ip = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/tts")
                .header("content-type", "application/json")
                .header("x-forwarded-for", "203.0.113.3")
                .body(Body::from(r#"{"transcript":"   "}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(other_ip.status(), StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn malformed_upstream_tts_and_remediate_payloads_return_502_decode_error() {
    let mock_router = Router::new().route(
        "/v1beta/interactions",
        post(|Json(body): Json<Value>| async move {
            let model = body["model"].as_str().unwrap_or_default();
            if model == "gemini-3.8-flash-tts" {
                // Return non-RIFF base64 bytes
                Json(json!({
                    "id": "v1_bad_tts",
                    "status": "completed",
                    "steps": [{
                        "type": "model_output",
                        "content": [{
                            "type": "audio",
                            "mime_type": "audio/wav",
                            "data": BASE64.encode(b"NOT_A_WAV_FILE_AT_ALL")
                        }]
                    }]
                }))
            } else {
                // Return non-HTML patched_html
                Json(json!({
                    "id": "v1_bad_remediate",
                    "status": "completed",
                    "steps": [{
                        "type": "model_output",
                        "content": [{
                            "type": "text",
                            "text": "{\"patched_html\":\"plain text without tags\",\"change_summary\":\"none\",\"fixes_applied\":[]}"
                        }]
                    }]
                }))
            }
        }),
    );

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let handle = tokio::spawn(async move {
        let _ = axum::serve(listener, mock_router).await;
    });

    let app = build_api_router(build_test_state(
        format!("http://{addr}"),
        Some("mock-malformed-key"),
        90,
    ));

    let bad_tts = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/tts")
                .header("content-type", "application/json")
                .header("x-forwarded-for", "198.51.100.250")
                .body(Body::from(r#"{"transcript":"Unlabeled button."}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bad_tts.status(), StatusCode::BAD_GATEWAY);
    assert_eq!(read_json(bad_tts).await["code"], "gemini_decode_error");

    let bad_rem = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/remediate")
                .header("content-type", "application/json")
                .header("x-forwarded-for", "198.51.100.250")
                .body(Body::from(
                    json!({
                        "original_html": "<!doctype html><html><body><button>X</button></body></html>",
                        "user_goal": "Fix",
                        "deep_repair": false,
                        "probe": { "viewport_mode": "desktop", "viewport_width": 1024, "viewport_height": 768 }
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bad_rem.status(), StatusCode::BAD_GATEWAY);
    assert_eq!(read_json(bad_rem).await["code"], "gemini_decode_error");

    handle.abort();
}
