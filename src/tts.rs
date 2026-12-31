use crate::gemini::{GeminiClient, GeminiError};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, VecDeque},
    sync::Mutex,
};

pub const DEFAULT_TTS_VOICE: &str = "Kore";
pub const MAX_TTS_TRANSCRIPT_CHARS: usize = 600;
pub const DEFAULT_TTS_CACHE_MAX_ENTRIES: usize = 64;
pub const DEFAULT_TTS_CACHE_MAX_BYTES: usize = 32 * 1024 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct TtsRequest {
    pub transcript: String,
    #[serde(default)]
    pub voice: Option<String>,
}

#[derive(Clone, Debug)]
pub struct TtsSynthesisResult {
    pub wav_bytes: Vec<u8>,
    pub cache_hit: bool,
    pub cache_key_sha256: String,
    pub voice: String,
    pub transcript_chars: usize,
}

#[derive(Debug)]
struct CacheInner {
    entries: HashMap<String, Vec<u8>>,
    order: VecDeque<String>,
    total_bytes: usize,
    max_entries: usize,
    max_bytes: usize,
}

/// Thread-safe, bounded in-memory SHA-256 cache for synthesized `audio/wav` buffers.
pub struct TtsCache {
    inner: Mutex<CacheInner>,
}

impl Default for TtsCache {
    fn default() -> Self {
        Self::new(DEFAULT_TTS_CACHE_MAX_ENTRIES, DEFAULT_TTS_CACHE_MAX_BYTES)
    }
}

impl TtsCache {
    pub fn new(max_entries: usize, max_bytes: usize) -> Self {
        Self {
            inner: Mutex::new(CacheInner {
                entries: HashMap::new(),
                order: VecDeque::new(),
                total_bytes: 0,
                max_entries: max_entries.max(1),
                max_bytes: max_bytes.max(1024),
            }),
        }
    }

    pub fn get(&self, key: &str) -> Option<Vec<u8>> {
        let mut guard = self.inner.lock().expect("tts cache lock poisoned");
        let bytes = guard.entries.get(key)?.clone();
        // Refresh LRU position
        if let Some(pos) = guard.order.iter().position(|k| k == key) {
            guard.order.remove(pos);
        }
        guard.order.push_back(key.to_string());
        Some(bytes)
    }

    pub fn insert(&self, key: String, wav_bytes: Vec<u8>) {
        let mut guard = self.inner.lock().expect("tts cache lock poisoned");
        let new_len = wav_bytes.len();
        if new_len > guard.max_bytes {
            return;
        }

        if let Some(prev) = guard.entries.remove(&key) {
            guard.total_bytes = guard.total_bytes.saturating_sub(prev.len());
            if let Some(pos) = guard.order.iter().position(|k| k == &key) {
                guard.order.remove(pos);
            }
        }

        while guard.entries.len() >= guard.max_entries
            || guard.total_bytes.saturating_add(new_len) > guard.max_bytes
        {
            let Some(oldest_key) = guard.order.pop_front() else {
                break;
            };
            if let Some(removed) = guard.entries.remove(&oldest_key) {
                guard.total_bytes = guard.total_bytes.saturating_sub(removed.len());
            }
        }

        guard.total_bytes = guard.total_bytes.saturating_add(new_len);
        guard.order.push_back(key.clone());
        guard.entries.insert(key, wav_bytes);
    }

    pub fn len(&self) -> usize {
        self.inner.lock().expect("tts cache lock poisoned").entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

/// Normalizes whitespace and caps transcript length to `MAX_TTS_TRANSCRIPT_CHARS` (600 chars)
/// on a clean word boundary where possible.
pub fn normalize_tts_transcript(raw: &str) -> Option<String> {
    let collapsed: String = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = collapsed.trim();
    if trimmed.is_empty() {
        return None;
    }

    let char_count = trimmed.chars().count();
    if char_count <= MAX_TTS_TRANSCRIPT_CHARS {
        return Some(trimmed.to_string());
    }

    let mut cut: String = trimmed.chars().take(MAX_TTS_TRANSCRIPT_CHARS).collect();
    // Try to avoid slicing a word in half if a word boundary exists near the end.
    if let Some(last_space) = cut.rfind(' ') {
        if last_space >= MAX_TTS_TRANSCRIPT_CHARS.saturating_sub(48) {
            cut.truncate(last_space);
        }
    }
    let final_str = cut.trim_end_matches([',', ';', ':', '-', ' ']).to_string();
    if final_str.is_empty() {
        None
    } else {
        Some(final_str)
    }
}

/// Sanitizes an optional Gemini TTS voice name, falling back to `Kore`.
pub fn sanitize_tts_voice(raw: Option<&str>) -> String {
    let Some(candidate) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return DEFAULT_TTS_VOICE.to_string();
    };
    let valid = candidate.len() <= 48
        && candidate
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    if valid {
        candidate.to_string()
    } else {
        DEFAULT_TTS_VOICE.to_string()
    }
}

/// Computes a deterministic SHA-256 hex cache key over `(model, voice, normalized_transcript)`.
pub fn compute_tts_cache_key(model: &str, voice: &str, transcript: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(model.as_bytes());
    hasher.update([0u8]);
    hasher.update(voice.as_bytes());
    hasher.update([0u8]);
    hasher.update(transcript.as_bytes());
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

pub async fn synthesize_tts_cached(
    gemini: &GeminiClient,
    cache: &TtsCache,
    tts_model: &str,
    normalized_transcript: &str,
    voice: &str,
) -> Result<TtsSynthesisResult, GeminiError> {
    let cache_key = compute_tts_cache_key(tts_model, voice, normalized_transcript);
    let transcript_chars = normalized_transcript.chars().count();

    if let Some(cached_wav) = cache.get(&cache_key) {
        return Ok(TtsSynthesisResult {
            wav_bytes: cached_wav,
            cache_hit: true,
            cache_key_sha256: cache_key,
            voice: voice.to_string(),
            transcript_chars,
        });
    }

    let (wav_bytes, _mime) = gemini
        .synthesize_screen_reader_wav(tts_model, normalized_transcript, voice)
        .await?;

    cache.insert(cache_key.clone(), wav_bytes.clone());

    Ok(TtsSynthesisResult {
        wav_bytes,
        cache_hit: false,
        cache_key_sha256: cache_key,
        voice: voice.to_string(),
        transcript_chars,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_and_caps_transcript_to_600_chars() {
        assert!(normalize_tts_transcript("   \n\t  ").is_none());
        assert_eq!(
            normalize_tts_transcript("  Button,   unlabeled.\nDialog\ttrapped. ").as_deref(),
            Some("Button, unlabeled. Dialog trapped.")
        );

        let long_text = "Unlabeled icon button inside trapped modal dialog. ".repeat(25);
        let capped = normalize_tts_transcript(&long_text).expect("capped transcript");
        assert!(capped.chars().count() <= MAX_TTS_TRANSCRIPT_CHARS);
        assert!(capped.chars().count() >= 550);
    }

    #[test]
    fn sanitizes_voice_and_falls_back_to_kore() {
        assert_eq!(sanitize_tts_voice(None), "Kore");
        assert_eq!(sanitize_tts_voice(Some("   ")), "Kore");
        assert_eq!(sanitize_tts_voice(Some("Puck")), "Puck");
        assert_eq!(sanitize_tts_voice(Some("voice_custom_123")), "voice_custom_123");
        assert_eq!(sanitize_tts_voice(Some("bad voice!\n")), "Kore");
    }

    #[test]
    fn sha256_cache_key_and_lru_eviction_work_deterministically() {
        let k1 = compute_tts_cache_key("gemini-3.8-flash-tts", "Kore", "Button, unlabeled.");
        let k2 = compute_tts_cache_key("gemini-3.8-flash-tts", "Kore", "Button, unlabeled.");
        let k3 = compute_tts_cache_key("gemini-3.8-flash-tts", "Puck", "Button, unlabeled.");
        assert_eq!(k1, k2);
        assert_eq!(k1.len(), 64);
        assert_ne!(k1, k3);

        let cache = TtsCache::new(2, 1024 * 1024);
        cache.insert("k1".to_string(), b"RIFF1111WAVEdata".to_vec());
        cache.insert("k2".to_string(), b"RIFF2222WAVEdata".to_vec());
        // Touch k1 so k2 becomes least-recently-used
        assert!(cache.get("k1").is_some());
        cache.insert("k3".to_string(), b"RIFF3333WAVEdata".to_vec());

        assert_eq!(cache.len(), 2);
        assert!(cache.get("k1").is_some());
        assert!(cache.get("k2").is_none());
        assert!(cache.get("k3").is_some());
    }
}
