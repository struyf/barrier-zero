use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use rand::Rng;
use reqwest::{Client, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fmt;
use std::time::Duration;

#[derive(Debug)]
pub enum GeminiError {
    MissingApiKey,
    HttpStatus { status: u16, message: String },
    Transport(String),
    EmptyOutput(&'static str),
    Decode(String),
}

impl fmt::Display for GeminiError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::MissingApiKey => write!(f, "GEMINI_API_KEY is not configured on the server"),
            Self::HttpStatus { status, message } => {
                write!(f, "Gemini API HTTP {status}: {message}")
            }
            Self::Transport(msg) => write!(f, "Gemini transport error: {msg}"),
            Self::EmptyOutput(kind) => write!(f, "Gemini returned no {kind} output"),
            Self::Decode(msg) => write!(f, "Gemini payload decode error: {msg}"),
        }
    }
}

impl std::error::Error for GeminiError {}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct TokenUsage {
    #[serde(default)]
    pub total_tokens: u64,
    #[serde(default)]
    pub total_input_tokens: u64,
    #[serde(default)]
    pub total_cached_tokens: u64,
    #[serde(default)]
    pub total_output_tokens: u64,
    #[serde(default)]
    pub total_thought_tokens: u64,
}

#[derive(Clone, Debug, Serialize)]
pub struct CreateInteractionRequest {
    pub model: String,
    pub input: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub system_instruction: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub previous_interaction_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub store: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub response_mime_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub response_format: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub generation_config: Option<Value>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct InteractionContentBlock {
    #[serde(rename = "type", default)]
    pub block_type: String,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub data: Option<String>,
    #[serde(default)]
    pub mime_type: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct InteractionStep {
    #[serde(rename = "type", default)]
    pub step_type: String,
    #[serde(default)]
    pub content: Vec<InteractionContentBlock>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct InteractionResponse {
    pub id: String,
    pub status: String,
    #[serde(default)]
    pub usage: Option<TokenUsage>,
    #[serde(default)]
    pub steps: Vec<InteractionStep>,
    #[serde(default)]
    pub output_text: Option<String>,
}

impl InteractionResponse {
    pub fn extract_text(&self) -> Option<String> {
        let mut chunks = Vec::new();
        for step in &self.steps {
            if step.step_type == "model_output" {
                for block in &step.content {
                    if block.block_type == "text" {
                        if let Some(t) = &block.text {
                            if !t.is_empty() {
                                chunks.push(t.as_str());
                            }
                        }
                    }
                }
            }
        }
        if !chunks.is_empty() {
            return Some(chunks.join(""));
        }
        self.output_text.clone().filter(|s| !s.is_empty())
    }

    pub fn extract_wav_audio(&self) -> Result<(Vec<u8>, String), GeminiError> {
        let mut last_audio: Option<(&str, String)> = None;
        for step in &self.steps {
            if step.step_type == "model_output" {
                for block in &step.content {
                    if block.block_type == "audio" {
                        if let Some(b64) = block.data.as_deref() {
                            let mime = block
                                .mime_type
                                .clone()
                                .unwrap_or_else(|| "audio/wav".to_string());
                            last_audio = Some((b64, mime));
                        }
                    }
                }
            }
        }
        let Some((b64_data, mime)) = last_audio else {
            return Err(GeminiError::EmptyOutput("audio"));
        };
        let decoded = BASE64
            .decode(b64_data.trim())
            .map_err(|e| GeminiError::Decode(e.to_string()))?;
        if decoded.len() < 12 || &decoded[0..4] != b"RIFF" || &decoded[8..12] != b"WAVE" {
            return Err(GeminiError::Decode(
                "Gemini TTS audio payload is not valid RIFF/WAVE data".to_string(),
            ));
        }
        Ok((decoded, mime))
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum DecisionQuestion {
    Noul {
        instructions: String,
    },
    Choice {
        instructions: String,
        criteria: BTreeMap<String, String>,
    },
    Score {
        instructions: String,
        criteria: Vec<String>,
    },
}

#[derive(Clone, Debug, Serialize)]
pub struct CreateDecisionRequest {
    pub model: String,
    pub input: Value,
    pub questions: BTreeMap<String, DecisionQuestion>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DecisionAnswer {
    #[serde(rename = "type", default)]
    pub answer_type: String,
    #[serde(default)]
    pub confidence: f64,
    #[serde(default)]
    pub noul: Option<f64>,
    #[serde(default)]
    pub choice: Option<String>,
    #[serde(default)]
    pub score: Option<f64>,
    #[serde(default)]
    pub probabilities: BTreeMap<String, f64>,
    #[serde(default)]
    pub legend: BTreeMap<String, String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CreateDecisionResponse {
    #[serde(default)]
    pub answers: BTreeMap<String, DecisionAnswer>,
    #[serde(default)]
    pub usage: Option<TokenUsage>,
}

#[derive(Clone)]
pub struct GeminiClient {
    http: Client,
    base_url: String,
    api_key: Option<String>,
}

impl GeminiClient {
    pub fn new(base_url: String, api_key: Option<String>) -> Result<Self, GeminiError> {
        let http = Client::builder()
            .timeout(Duration::from_secs(120))
            .build()
            .map_err(|e| GeminiError::Transport(e.to_string()))?;
        Ok(Self {
            http,
            base_url: base_url.trim_end_matches('/').to_string(),
            api_key,
        })
    }

    pub fn is_configured(&self) -> bool {
        self.api_key.is_some()
    }

    pub async fn create_interaction(
        &self,
        req: &CreateInteractionRequest,
    ) -> Result<InteractionResponse, GeminiError> {
        let body = serde_json::to_value(req).map_err(|e| GeminiError::Decode(e.to_string()))?;
        let raw = self.post_with_retry("/v1beta/interactions", &body).await?;
        serde_json::from_str::<InteractionResponse>(&raw)
            .map_err(|e| GeminiError::Decode(format!("InteractionResponse parse failed: {e}")))
    }

    pub async fn create_decision(
        &self,
        req: &CreateDecisionRequest,
    ) -> Result<CreateDecisionResponse, GeminiError> {
        let body = serde_json::to_value(req).map_err(|e| GeminiError::Decode(e.to_string()))?;
        let raw = self.post_with_retry("/v1beta/decisions", &body).await?;
        serde_json::from_str::<CreateDecisionResponse>(&raw)
            .map_err(|e| GeminiError::Decode(format!("CreateDecisionResponse parse failed: {e}")))
    }

    pub async fn synthesize_screen_reader_wav(
        &self,
        tts_model: &str,
        transcript: &str,
        voice: &str,
    ) -> Result<(Vec<u8>, String), GeminiError> {
        let req = CreateInteractionRequest {
            model: tts_model.to_string(),
            input: json!([{
                "type": "user_input",
                "content": [{
                    "type": "text",
                    "text": transcript,
                    "annotations": [{
                        "type": "speech_metadata",
                        "style": "clear neutral assistive screen reader"
                    }]
                }]
            }]),
            system_instruction: None,
            previous_interaction_id: None,
            store: None,
            response_mime_type: None,
            response_format: Some(json!({ "type": "audio" })),
            generation_config: Some(json!({
                "speech_config": [{ "voice": voice }]
            })),
        };
        let resp = self.create_interaction(&req).await?;
        resp.extract_wav_audio()
    }

    async fn post_with_retry(&self, path: &str, payload: &Value) -> Result<String, GeminiError> {
        let Some(key) = self.api_key.as_deref() else {
            return Err(GeminiError::MissingApiKey);
        };
        let url = format!("{}{}", self.base_url, path);
        let max_retries = 3_u32;

        for attempt in 0..=max_retries {
            let result = self
                .http
                .post(&url)
                .header("x-goog-api-key", key)
                .json(payload)
                .send()
                .await;

            match result {
                Ok(resp) => {
                    let status = resp.status();
                    let text = resp.text().await.unwrap_or_default();
                    if status.is_success() {
                        return Ok(text);
                    }
                    let retryable = matches!(
                        status,
                        StatusCode::TOO_MANY_REQUESTS
                            | StatusCode::SERVICE_UNAVAILABLE
                            | StatusCode::BAD_GATEWAY
                            | StatusCode::GATEWAY_TIMEOUT
                    );
                    if retryable && attempt < max_retries {
                        let base_ms = 450_u64 * (1_u64 << attempt);
                        let jitter_ms = rand::thread_rng().gen_range(0..=280_u64);
                        tokio::time::sleep(Duration::from_millis(base_ms + jitter_ms)).await;
                        continue;
                    }
                    let redacted = text.replace(key, "[REDACTED]");
                    let snippet: String = redacted.chars().take(360).collect();
                    return Err(GeminiError::HttpStatus {
                        status: status.as_u16(),
                        message: snippet,
                    });
                }
                Err(err) => {
                    if attempt < max_retries {
                        let base_ms = 450_u64 * (1_u64 << attempt);
                        let jitter_ms = rand::thread_rng().gen_range(0..=280_u64);
                        tokio::time::sleep(Duration::from_millis(base_ms + jitter_ms)).await;
                        continue;
                    }
                    let redacted = err.to_string().replace(key, "[REDACTED]");
                    return Err(GeminiError::Transport(redacted));
                }
            }
        }
        Err(GeminiError::Transport("exhausted retries".to_string()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_verified_decisions_v1beta_response() {
        let raw = r#"{
            "answers": {
                "focus_status": {
                    "confidence": 0.9633144,
                    "choice": "trapped",
                    "probabilities": {"trapped": 0.9633144, "escapable": 0.0366856},
                    "type": "choice"
                },
                "clipping_score": {
                    "confidence": 0.6390651,
                    "score": 1.7669692,
                    "probabilities": {"0": 0.0074668, "1": 0.2180971, "2": 0.7744361},
                    "legend": {"0": "None", "1": "Minor", "2": "Severe"},
                    "type": "score"
                }
            },
            "usage": {"total_tokens": 230, "total_input_tokens": 230, "total_output_tokens": 0}
        }"#;

        let parsed: CreateDecisionResponse =
            serde_json::from_str(raw).expect("valid CreateDecisionResponse");
        assert_eq!(
            parsed.answers["focus_status"].choice.as_deref(),
            Some("trapped")
        );
        assert!(parsed.answers["clipping_score"].score.unwrap_or_default() > 1.7);
        assert_eq!(parsed.usage.expect("usage").total_output_tokens, 0);
    }

    #[test]
    fn extracts_text_and_riff_wav_from_interaction_steps() {
        let fake_wav = b"RIFF\x24\x00\x00\x00WAVEfmt ";
        let b64_wav = BASE64.encode(fake_wav);
        let raw = format!(
            r#"{{
                "id": "v1_test_interaction",
                "status": "completed",
                "steps": [
                    {{"type": "thought", "content": [{{"type": "text", "text": "internal reasoning"}}]}},
                    {{"type": "model_output", "content": [
                        {{"type": "text", "text": "{{\"ok\":true}}"}},
                        {{"type": "audio", "mime_type": "audio/wav", "data": "{b64_wav}"}}
                    ]}}
                ]
            }}"#
        );

        let parsed: InteractionResponse =
            serde_json::from_str(&raw).expect("valid InteractionResponse");
        assert_eq!(parsed.extract_text().as_deref(), Some(r#"{"ok":true}"#));
        let (bytes, mime) = parsed.extract_wav_audio().expect("wav audio");
        assert_eq!(mime, "audio/wav");
        assert_eq!(&bytes[0..4], b"RIFF");
    }
}
