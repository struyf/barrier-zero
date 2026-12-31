use std::env;

#[derive(Clone, Debug)]
pub struct AppConfig {
    pub port: u16,
    pub static_dir: String,
    pub gemini_api_key: Option<String>,
    pub gemini_base_url: String,
    pub reasoning_model: String,
    pub escalation_model: String,
    pub decision_model: String,
    pub tts_model: String,
    pub rate_limit_per_min: u32,
}

impl AppConfig {
    pub fn from_env() -> Self {
        let port = env::var("PORT")
            .ok()
            .and_then(|v| v.parse::<u16>().ok())
            .unwrap_or(8080);

        let static_dir = env::var("STATIC_DIR").unwrap_or_else(|_| "web/dist".to_string());

        let gemini_api_key = env::var("GEMINI_API_KEY")
            .ok()
            .map(|k| k.trim().to_string())
            .filter(|k| !k.is_empty());

        let gemini_base_url = env::var("GEMINI_BASE_URL")
            .unwrap_or_else(|_| "https://generativelanguage.googleapis.com".to_string());

        let reasoning_model = Self::sanitize_model(
            env::var("GEMINI_REASONING_MODEL").ok().as_deref(),
            "gemini-helium",
        );
        let escalation_model = Self::sanitize_model(
            env::var("GEMINI_ESCALATION_MODEL").ok().as_deref(),
            "gemini-4-neon",
        );
        let decision_model = Self::sanitize_model(
            env::var("GEMINI_DECISION_MODEL").ok().as_deref(),
            "gemini-decision-2",
        );
        let tts_model = Self::sanitize_model(
            env::var("GEMINI_TTS_MODEL").ok().as_deref(),
            "gemini-3.8-flash-tts",
        );

        let rate_limit_per_min = env::var("RATE_LIMIT_PER_MIN")
            .ok()
            .and_then(|v| v.parse::<u32>().ok())
            .unwrap_or(45);

        Self {
            port,
            static_dir,
            gemini_api_key,
            gemini_base_url,
            reasoning_model,
            escalation_model,
            decision_model,
            tts_model,
            rate_limit_per_min,
        }
    }

    /// Rejects deprecated models (`gemini-4-argon`, `gemini-2.5-*`) and falls back safely.
    pub fn sanitize_model(candidate: Option<&str>, fallback: &str) -> String {
        let Some(raw) = candidate else {
            return fallback.to_string();
        };
        let trimmed = raw.trim().trim_start_matches("models/");
        if trimmed.is_empty()
            || trimmed.eq_ignore_ascii_case("gemini-4-argon")
            || trimmed.starts_with("gemini-2.5")
            || trimmed.starts_with("gemini-2.0")
            || trimmed.starts_with("gemini-1.")
        {
            return fallback.to_string();
        }
        trimmed.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::AppConfig;

    #[test]
    fn blocks_deprecated_models() {
        assert_eq!(
            AppConfig::sanitize_model(Some("gemini-4-argon"), "gemini-helium"),
            "gemini-helium"
        );
        assert_eq!(
            AppConfig::sanitize_model(Some("models/gemini-2.5-flash"), "gemini-helium"),
            "gemini-helium"
        );
        assert_eq!(
            AppConfig::sanitize_model(Some("models/gemini-4-neon"), "gemini-helium"),
            "gemini-4-neon"
        );
    }
}
