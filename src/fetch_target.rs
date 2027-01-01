use reqwest::redirect::Policy;
use serde::{Deserialize, Serialize};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::time::Duration;
use tokio::net::lookup_host;
use url::{Host, Url};

pub const FETCH_TIMEOUT_SECS: u64 = 8;
pub const MAX_FETCH_BYTES: usize = 512 * 1024;
pub const MAX_URL_LEN: usize = 2048;
const MAX_REDIRECT_HOPS: usize = 3;

const SANDBOX_CSP_META: &str = r#"<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline' https: http:; img-src https: http: data:; font-src https: http: data:; script-src 'unsafe-inline';">"#;

#[derive(Debug, Deserialize)]
pub struct FetchTargetRequest {
    pub url: String,
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct FetchTargetResponse {
    pub url: String,
    pub title: String,
    pub sanitized_html: String,
    pub byte_len: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FetchTargetError {
    InvalidUrl(String),
    SsrfBlocked(String),
    UnsupportedContentType(String),
    PayloadTooLarge(String),
    Timeout(String),
    Upstream(String),
}

impl std::fmt::Display for FetchTargetError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidUrl(m)
            | Self::SsrfBlocked(m)
            | Self::UnsupportedContentType(m)
            | Self::PayloadTooLarge(m)
            | Self::Timeout(m)
            | Self::Upstream(m) => write!(f, "{m}"),
        }
    }
}

impl std::error::Error for FetchTargetError {}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidatedUrl {
    pub parsed: Url,
    pub host_str: String,
    pub port: u16,
    pub literal_ip: Option<IpAddr>,
}

/// Validates scheme (`http`/`https`), standard port (`80`/`443`), absence of embedded credentials,
/// and blocks known local/metadata hostnames and non-public IP literals before DNS resolution.
pub fn validate_target_url(raw: &str) -> Result<ValidatedUrl, FetchTargetError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(FetchTargetError::InvalidUrl(
            "URL cannot be empty".to_string(),
        ));
    }
    if trimmed.len() > MAX_URL_LEN {
        return Err(FetchTargetError::InvalidUrl(format!(
            "URL exceeds maximum length of {MAX_URL_LEN} characters"
        )));
    }

    let parsed = Url::parse(trimmed)
        .map_err(|e| FetchTargetError::InvalidUrl(format!("Invalid URL syntax: {e}")))?;

    let scheme = parsed.scheme();
    if scheme != "http" && scheme != "https" {
        return Err(FetchTargetError::InvalidUrl(format!(
            "Unsupported URL scheme '{scheme}'; only http:// and https:// are permitted"
        )));
    }

    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(FetchTargetError::InvalidUrl(
            "URLs with embedded credentials are not permitted".to_string(),
        ));
    }

    let default_port = if scheme == "https" { 443 } else { 80 };
    if let Some(explicit_port) = parsed.port() {
        if explicit_port != default_port {
            return Err(FetchTargetError::InvalidUrl(format!(
                "Non-standard port {explicit_port} is blocked; only standard port {default_port} is allowed for {scheme}://"
            )));
        }
    }

    let host = parsed
        .host()
        .ok_or_else(|| FetchTargetError::InvalidUrl("URL is missing a host".to_string()))?;

    match host {
        Host::Ipv4(v4) => {
            let ip = IpAddr::V4(v4);
            if is_blocked_ip(ip) {
                return Err(FetchTargetError::SsrfBlocked(format!(
                    "Blocked non-public IPv4 address: {v4}"
                )));
            }
            Ok(ValidatedUrl {
                host_str: v4.to_string(),
                port: default_port,
                literal_ip: Some(ip),
                parsed,
            })
        }
        Host::Ipv6(v6) => {
            let ip = IpAddr::V6(v6);
            if is_blocked_ip(ip) {
                return Err(FetchTargetError::SsrfBlocked(format!(
                    "Blocked non-public IPv6 address: {v6}"
                )));
            }
            Ok(ValidatedUrl {
                host_str: v6.to_string(),
                port: default_port,
                literal_ip: Some(ip),
                parsed,
            })
        }
        Host::Domain(domain) => {
            let lower = domain.trim_end_matches('.').to_ascii_lowercase();
            if lower.is_empty() || is_blocked_hostname(&lower) {
                return Err(FetchTargetError::SsrfBlocked(format!(
                    "Blocked local or internal hostname: {domain}"
                )));
            }
            Ok(ValidatedUrl {
                host_str: lower,
                port: default_port,
                literal_ip: None,
                parsed,
            })
        }
    }
}

pub fn is_blocked_hostname(host: &str) -> bool {
    let lower = host.trim_end_matches('.').to_ascii_lowercase();
    lower == "localhost"
        || lower.ends_with(".localhost")
        || lower.ends_with(".local")
        || lower.ends_with(".localdomain")
        || lower.ends_with(".internal")
        || lower.ends_with(".home.arpa")
        || lower == "metadata"
        || lower == "metadata.google.internal"
        || lower == "instance-data"
}

/// Returns `true` if `ip` belongs to loopback, RFC1918 private, link-local / cloud metadata,
/// CGNAT, unspecified, multicast, documentation, reserved, or IPv6 local/mapped equivalents.
pub fn is_blocked_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_blocked_ipv4(v4),
        IpAddr::V6(v6) => is_blocked_ipv6(v6),
    }
}

fn is_blocked_ipv4(v4: Ipv4Addr) -> bool {
    let o = v4.octets();
    // 0.0.0.0/8 (unspecified / "this network")
    if o[0] == 0 {
        return true;
    }
    // 10.0.0.0/8 (RFC1918)
    if o[0] == 10 {
        return true;
    }
    // 100.64.0.0/10 (CGNAT / RFC6598 Shared Address Space)
    if o[0] == 100 && (64..=127).contains(&o[1]) {
        return true;
    }
    // 127.0.0.0/8 (Loopback)
    if o[0] == 127 {
        return true;
    }
    // 169.254.0.0/16 (Link-local & Cloud metadata 169.254.169.254)
    if o[0] == 169 && o[1] == 254 {
        return true;
    }
    // 172.16.0.0/12 (RFC1918)
    if o[0] == 172 && (16..=31).contains(&o[1]) {
        return true;
    }
    // 192.0.0.0/24 (IETF protocol assignments) & 192.0.2.0/24 (TEST-NET-1)
    if o[0] == 192 && o[1] == 0 && (o[2] == 0 || o[2] == 2) {
        return true;
    }
    // 192.168.0.0/16 (RFC1918)
    if o[0] == 192 && o[1] == 168 {
        return true;
    }
    // 198.18.0.0/15 (Benchmarking)
    if o[0] == 198 && (18..=19).contains(&o[1]) {
        return true;
    }
    // 198.51.100.0/24 (TEST-NET-2)
    if o[0] == 198 && o[1] == 51 && o[2] == 100 {
        return true;
    }
    // 203.0.113.0/24 (TEST-NET-3)
    if o[0] == 203 && o[1] == 0 && o[2] == 113 {
        return true;
    }
    // 224.0.0.0/4 (Multicast) & 240.0.0.0/4 (Reserved / Broadcast 255.255.255.255)
    if o[0] >= 224 {
        return true;
    }
    false
}

fn is_blocked_ipv6(v6: Ipv6Addr) -> bool {
    if v6.is_unspecified() || v6.is_loopback() || v6.is_multicast() {
        return true;
    }

    // IPv4-mapped IPv6 (::ffff:0:0/96)
    if let Some(mapped) = v6.to_ipv4_mapped() {
        return is_blocked_ipv4(mapped);
    }

    let seg = v6.segments();

    // Deprecated IPv4-compatible IPv6 (::a.b.c.d)
    if seg[0] == 0 && seg[1] == 0 && seg[2] == 0 && seg[3] == 0 && seg[4] == 0 && seg[5] == 0 {
        let embedded = Ipv4Addr::new(
            (seg[6] >> 8) as u8,
            (seg[6] & 0xff) as u8,
            (seg[7] >> 8) as u8,
            (seg[7] & 0xff) as u8,
        );
        return is_blocked_ipv4(embedded);
    }

    // NAT64 well-known prefix 64:ff9b::/96 -> inspect embedded IPv4
    if seg[0] == 0x0064
        && seg[1] == 0xff9b
        && seg[2] == 0
        && seg[3] == 0
        && seg[4] == 0
        && seg[5] == 0
    {
        let embedded = Ipv4Addr::new(
            (seg[6] >> 8) as u8,
            (seg[6] & 0xff) as u8,
            (seg[7] >> 8) as u8,
            (seg[7] & 0xff) as u8,
        );
        return is_blocked_ipv4(embedded);
    }

    // NAT64 local-use 64:ff9b:1::/48
    if seg[0] == 0x0064 && seg[1] == 0xff9b && seg[2] == 0x0001 {
        return true;
    }

    // Unique Local Addresses (ULA) fc00::/7
    if (seg[0] & 0xfe00) == 0xfc00 {
        return true;
    }

    // Link-local fe80::/10
    if (seg[0] & 0xffc0) == 0xfe80 {
        return true;
    }

    // Site-local (deprecated) fec0::/10
    if (seg[0] & 0xffc0) == 0xfec0 {
        return true;
    }

    // Discard-only 100::/64
    if seg[0] == 0x0100 && seg[1] == 0 && seg[2] == 0 && seg[3] == 0 {
        return true;
    }

    // Documentation 2001:db8::/32
    if seg[0] == 0x2001 && seg[1] == 0x0db8 {
        return true;
    }

    // Benchmarking 2001:2::/48
    if seg[0] == 0x2001 && seg[1] == 0x0002 && seg[2] == 0 {
        return true;
    }

    false
}

/// Resolves DNS and ensures EVERY returned IP address is public before returning the pinned address.
async fn resolve_and_verify_host(validated: &ValidatedUrl) -> Result<SocketAddr, FetchTargetError> {
    if let Some(ip) = validated.literal_ip {
        if is_blocked_ip(ip) {
            return Err(FetchTargetError::SsrfBlocked(format!(
                "Blocked non-public IP address: {ip}"
            )));
        }
        return Ok(SocketAddr::new(ip, validated.port));
    }

    let lookup_future = lookup_host((validated.host_str.as_str(), validated.port));
    let resolved: Vec<SocketAddr> =
        tokio::time::timeout(Duration::from_secs(FETCH_TIMEOUT_SECS), lookup_future)
            .await
            .map_err(|_| FetchTargetError::Timeout("DNS resolution timed out".to_string()))?
            .map_err(|e| {
                FetchTargetError::Upstream(format!(
                    "Failed to resolve host '{}': {e}",
                    validated.host_str
                ))
            })?
            .collect();

    if resolved.is_empty() {
        return Err(FetchTargetError::Upstream(format!(
            "No DNS records found for '{}'",
            validated.host_str
        )));
    }

    for addr in &resolved {
        if is_blocked_ip(addr.ip()) {
            return Err(FetchTargetError::SsrfBlocked(format!(
                "Host '{}' resolved to blocked non-public IP {}",
                validated.host_str,
                addr.ip()
            )));
        }
    }

    // Prefer IPv4 if present for reliable egress, otherwise first validated IPv6 address.
    let chosen = resolved
        .iter()
        .find(|a| a.is_ipv4())
        .copied()
        .unwrap_or(resolved[0]);

    Ok(chosen)
}

/// Fetches an external HTML page with strict SSRF checks on every redirect hop, pinned DNS
/// resolution (preventing DNS rebinding), an 8s timeout, a 512 KB cap, and HTML sanitization.
pub async fn fetch_and_sanitize_target(raw_url: &str) -> Result<FetchTargetResponse, FetchTargetError> {
    let mut current_url = raw_url.to_string();

    for hop in 0..=MAX_REDIRECT_HOPS {
        let validated = validate_target_url(&current_url)?;
        let pinned_addr = resolve_and_verify_host(&validated).await?;

        let mut builder = reqwest::Client::builder()
            .redirect(Policy::none())
            .timeout(Duration::from_secs(FETCH_TIMEOUT_SECS))
            .connect_timeout(Duration::from_secs(FETCH_TIMEOUT_SECS))
            .user_agent("BarrierZero-SSRF-Safe-Loader/0.1");

        if validated.literal_ip.is_none() {
            builder = builder.resolve(&validated.host_str, pinned_addr);
        }

        let client = builder
            .build()
            .map_err(|e| FetchTargetError::Upstream(format!("HTTP client init failed: {e}")))?;

        let mut resp = client
            .get(validated.parsed.clone())
            .header(
                reqwest::header::ACCEPT,
                "text/html,application/xhtml+xml;q=0.9,text/plain;q=0.5,*/*;q=0.1",
            )
            .send()
            .await
            .map_err(|e| {
                if e.is_timeout() {
                    FetchTargetError::Timeout(format!(
                        "Remote request timed out after {FETCH_TIMEOUT_SECS}s"
                    ))
                } else {
                    FetchTargetError::Upstream(format!("Failed to fetch target URL: {e}"))
                }
            })?;

        let status = resp.status();
        if status.is_redirection() {
            if hop == MAX_REDIRECT_HOPS {
                return Err(FetchTargetError::Upstream(
                    "Too many redirects (max 3 hops allowed)".to_string(),
                ));
            }
            let location = resp
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| {
                    FetchTargetError::Upstream("Redirect missing Location header".to_string())
                })?;
            let next_url = validated.parsed.join(location).map_err(|e| {
                FetchTargetError::InvalidUrl(format!("Invalid redirect Location: {e}"))
            })?;
            current_url = next_url.to_string();
            continue;
        }

        if !status.is_success() {
            return Err(FetchTargetError::Upstream(format!(
                "Remote server returned HTTP {}",
                status.as_u16()
            )));
        }

        if let Some(ct) = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
        {
            let lower_ct = ct.to_ascii_lowercase();
            let allowed = lower_ct.contains("text/html")
                || lower_ct.contains("application/xhtml+xml")
                || lower_ct.contains("text/plain");
            if !allowed {
                return Err(FetchTargetError::UnsupportedContentType(format!(
                    "Unsupported Content-Type '{ct}'; expected HTML document"
                )));
            }
        }

        if let Some(len) = resp.content_length() {
            if len > MAX_FETCH_BYTES as u64 {
                return Err(FetchTargetError::PayloadTooLarge(format!(
                    "Remote page exceeds 512 KB cap ({len} bytes)"
                )));
            }
        }

        let mut body = Vec::new();
        while let Some(chunk) = resp.chunk().await.map_err(|e| {
            if e.is_timeout() {
                FetchTargetError::Timeout(format!(
                    "Timed out reading response body after {FETCH_TIMEOUT_SECS}s"
                ))
            } else {
                FetchTargetError::Upstream(format!("Error reading response stream: {e}"))
            }
        })? {
            if body.len().saturating_add(chunk.len()) > MAX_FETCH_BYTES {
                return Err(FetchTargetError::PayloadTooLarge(
                    "Remote response exceeded 512 KB safety cap".to_string(),
                ));
            }
            body.extend_from_slice(&chunk);
        }

        let raw_html = String::from_utf8_lossy(&body).into_owned();
        let fallback_title = validated.host_str.clone();
        let (title, sanitized_without_base) = sanitize_html(&raw_html, &fallback_title);
        let sanitized_html = inject_safe_base_href(&sanitized_without_base, &validated.parsed);
        let byte_len = sanitized_html.len();

        return Ok(FetchTargetResponse {
            url: validated.parsed.to_string(),
            title,
            sanitized_html,
            byte_len,
        });
    }

    Err(FetchTargetError::Upstream(
        "Unexpected redirect termination".to_string(),
    ))
}

/// Sanitizes fetched external HTML for safe rendering in `<iframe sandbox="allow-scripts">`:
/// - Extracts document `<title>`
/// - Strips `<script>`, `<iframe>`, `<object>`, `<applet>`, `<embed>`, `<base>`, and dangerous `<meta>` tags
/// - Strips inline `on*` event handler attributes and `javascript:` / `vbscript:` / `data:text/html` URLs
/// - Injects a restrictive sandbox CSP `<meta>` allowing styles/images + BarrierZero's inline probe only
pub fn sanitize_html(raw_html: &str, fallback_title: &str) -> (String, String) {
    let title = extract_title(raw_html, fallback_title);

    let mut cleaned = raw_html.to_string();
    // Loop until fixed point (max 8 passes) to defeat nested `<scr<script></script>ipt>` tricks.
    for _ in 0..8 {
        let prev_len = cleaned.len();
        cleaned = strip_tag_block(&cleaned, "script");
        cleaned = strip_tag_block(&cleaned, "iframe");
        cleaned = strip_tag_block(&cleaned, "object");
        cleaned = strip_tag_block(&cleaned, "applet");
        cleaned = strip_single_tags(&cleaned, &["embed", "base"]);
        cleaned = strip_dangerous_meta_tags(&cleaned);
        if cleaned.len() == prev_len {
            break;
        }
    }

    cleaned = strip_html_comments(&cleaned);
    cleaned = sanitize_tag_attributes(&cleaned);
    let sanitized = inject_sandbox_csp(&cleaned);
    (title, sanitized)
}

fn strip_html_comments(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut rest = html;
    while let Some(start) = rest.find("<!--") {
        out.push_str(&rest[..start]);
        let after_open = &rest[start + 4..];
        if let Some(end) = after_open.find("-->") {
            rest = &after_open[end + 3..];
        } else {
            return out;
        }
    }
    out.push_str(rest);
    out
}

fn extract_title(html: &str, fallback: &str) -> String {
    let lower = html.to_ascii_lowercase();
    let Some(start_tag) = lower.find("<title") else {
        return fallback.to_string();
    };
    let Some(open_end_rel) = lower[start_tag..].find('>') else {
        return fallback.to_string();
    };
    let content_start = start_tag + open_end_rel + 1;
    let Some(close_rel) = lower[content_start..].find("</title") else {
        return fallback.to_string();
    };
    let raw = &html[content_start..content_start + close_rel];
    let decoded = decode_basic_entities(raw);
    let collapsed: String = decoded.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = collapsed.trim();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.chars().take(140).collect()
    }
}

fn decode_basic_entities(input: &str) -> String {
    input
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&nbsp;", " ")
}

fn is_tag_boundary(ch: Option<u8>) -> bool {
    match ch {
        None => true,
        Some(b) => b.is_ascii_whitespace() || b == b'>' || b == b'/',
    }
}

fn find_tag_end(bytes: &[u8], start: usize) -> Option<usize> {
    let mut i = start;
    let mut quote: Option<u8> = None;
    while i < bytes.len() {
        let b = bytes[i];
        if let Some(q) = quote {
            if b == q {
                quote = None;
            }
        } else if b == b'"' || b == b'\'' {
            quote = Some(b);
        } else if b == b'>' {
            return Some(i);
        }
        i += 1;
    }
    None
}

fn strip_tag_block(html: &str, tag_name: &str) -> String {
    let lower = html.to_ascii_lowercase();
    let bytes = html.as_bytes();
    let open_needle = format!("<{tag_name}");
    let close_needle = format!("</{tag_name}");

    let mut out = String::with_capacity(html.len());
    let mut pos = 0;

    while pos < html.len() {
        let Some(rel) = lower[pos..].find(&open_needle) else {
            out.push_str(&html[pos..]);
            break;
        };
        let tag_start = pos + rel;
        let next_byte = bytes.get(tag_start + open_needle.len()).copied();
        if !is_tag_boundary(next_byte) {
            out.push_str(&html[pos..tag_start + open_needle.len()]);
            pos = tag_start + open_needle.len();
            continue;
        }

        out.push_str(&html[pos..tag_start]);

        let Some(open_end) = find_tag_end(bytes, tag_start + open_needle.len()) else {
            // Unclosed dangerous tag: discard remainder
            break;
        };

        // Check self-closing `<iframe ... />`
        let inner_trimmed = html[tag_start..open_end].trim_end();
        if inner_trimmed.ends_with('/') {
            pos = open_end + 1;
            continue;
        }

        // Find matching closing tag `</tag_name ...>`
        let search_from = open_end + 1;
        let mut close_cursor = search_from;
        let mut closed_at: Option<usize> = None;
        while let Some(c_rel) = lower[close_cursor..].find(&close_needle) {
            let c_start = close_cursor + c_rel;
            let after_close = bytes.get(c_start + close_needle.len()).copied();
            if is_tag_boundary(after_close) {
                if let Some(c_end) = find_tag_end(bytes, c_start + close_needle.len()) {
                    closed_at = Some(c_end + 1);
                    break;
                }
                closed_at = Some(html.len());
                break;
            }
            close_cursor = c_start + close_needle.len();
        }

        match closed_at {
            Some(next_pos) => pos = next_pos,
            None => break,
        }
    }

    out
}

fn strip_single_tags(html: &str, tag_names: &[&str]) -> String {
    let mut current = html.to_string();
    for tag_name in tag_names {
        let lower = current.to_ascii_lowercase();
        let bytes = current.as_bytes();
        let open_needle = format!("<{tag_name}");
        let mut out = String::with_capacity(current.len());
        let mut pos = 0;

        while pos < current.len() {
            let Some(rel) = lower[pos..].find(&open_needle) else {
                out.push_str(&current[pos..]);
                break;
            };
            let tag_start = pos + rel;
            let next_byte = bytes.get(tag_start + open_needle.len()).copied();
            if !is_tag_boundary(next_byte) {
                out.push_str(&current[pos..tag_start + open_needle.len()]);
                pos = tag_start + open_needle.len();
                continue;
            }
            out.push_str(&current[pos..tag_start]);
            match find_tag_end(bytes, tag_start + open_needle.len()) {
                Some(end) => pos = end + 1,
                None => break,
            }
        }
        current = out;
    }
    current
}

fn strip_dangerous_meta_tags(html: &str) -> String {
    let lower = html.to_ascii_lowercase();
    let bytes = html.as_bytes();
    let mut out = String::with_capacity(html.len());
    let mut pos = 0;

    while pos < html.len() {
        let Some(rel) = lower[pos..].find("<meta") else {
            out.push_str(&html[pos..]);
            break;
        };
        let tag_start = pos + rel;
        let next_byte = bytes.get(tag_start + 5).copied();
        if !is_tag_boundary(next_byte) {
            out.push_str(&html[pos..tag_start + 5]);
            pos = tag_start + 5;
            continue;
        }
        let Some(end) = find_tag_end(bytes, tag_start + 5) else {
            out.push_str(&html[pos..tag_start]);
            break;
        };
        let tag_slice_lower = &lower[tag_start..=end];
        let is_dangerous = tag_slice_lower.contains("http-equiv")
            && (tag_slice_lower.contains("refresh")
                || tag_slice_lower.contains("content-security-policy")
                || tag_slice_lower.contains("set-cookie"));

        out.push_str(&html[pos..tag_start]);
        if !is_dangerous {
            out.push_str(&html[tag_start..=end]);
        }
        pos = end + 1;
    }

    out
}

fn sanitize_tag_attributes(html: &str) -> String {
    let bytes = html.as_bytes();
    let mut out = String::with_capacity(html.len());
    let mut pos = 0;

    while pos < bytes.len() {
        let Some(lt_rel) = html[pos..].find('<') else {
            out.push_str(&html[pos..]);
            break;
        };
        let tag_start = pos + lt_rel;
        out.push_str(&html[pos..tag_start]);

        // Preserve comments `<!-- ... -->`
        if html[tag_start..].starts_with("<!--") {
            if let Some(end_rel) = html[tag_start + 4..].find("-->") {
                let end = tag_start + 4 + end_rel + 3;
                out.push_str(&html[tag_start..end]);
                pos = end;
                continue;
            }
            out.push_str(&html[tag_start..]);
            break;
        }

        // Preserve closing tags, doctypes, XML processing instructions
        let after_lt = bytes.get(tag_start + 1).copied();
        if matches!(after_lt, Some(b'/') | Some(b'!') | Some(b'?'))
            || !after_lt.is_some_and(|b| b.is_ascii_alphabetic())
        {
            out.push('<');
            pos = tag_start + 1;
            continue;
        }

        let Some(tag_end) = find_tag_end(bytes, tag_start + 1) else {
            out.push_str(&html[tag_start..]);
            break;
        };

        let raw_tag = &html[tag_start..=tag_end];
        out.push_str(&clean_single_open_tag(raw_tag));
        pos = tag_end + 1;
    }

    out
}

fn clean_single_open_tag(raw_tag: &str) -> String {
    // raw_tag starts with '<' and ends with '>'
    let inner = &raw_tag[1..raw_tag.len() - 1];
    let bytes = inner.as_bytes();
    let len = bytes.len();

    let mut i = 0;
    while i < len && !bytes[i].is_ascii_whitespace() && bytes[i] != b'/' {
        i += 1;
    }
    let tag_name = &inner[..i];
    let mut out = String::with_capacity(raw_tag.len());
    out.push('<');
    out.push_str(tag_name);

    let mut self_closing = false;

    while i < len {
        while i < len && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= len {
            break;
        }
        if bytes[i] == b'/' {
            self_closing = true;
            i += 1;
            continue;
        }

        let name_start = i;
        while i < len
            && !bytes[i].is_ascii_whitespace()
            && bytes[i] != b'='
            && bytes[i] != b'/'
        {
            i += 1;
        }
        let attr_name = &inner[name_start..i];
        let attr_lower = attr_name.to_ascii_lowercase();

        while i < len && bytes[i].is_ascii_whitespace() {
            i += 1;
        }

        let mut attr_val: Option<(&str, Option<char>)> = None;
        if i < len && bytes[i] == b'=' {
            i += 1;
            while i < len && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            if i < len && (bytes[i] == b'"' || bytes[i] == b'\'') {
                let q = bytes[i];
                i += 1;
                let val_start = i;
                while i < len && bytes[i] != q {
                    i += 1;
                }
                attr_val = Some((&inner[val_start..i], Some(q as char)));
                if i < len && bytes[i] == q {
                    i += 1;
                }
            } else {
                let val_start = i;
                while i < len && !bytes[i].is_ascii_whitespace() {
                    if bytes[i] == b'/' && i + 1 == len {
                        break;
                    }
                    i += 1;
                }
                attr_val = Some((&inner[val_start..i], None));
            }
        }

        if attr_lower.is_empty() {
            continue;
        }

        // Drop all inline event handlers (`onclick`, `onload`, `onerror`, etc.)
        if attr_lower.starts_with("on") && attr_lower.len() > 2 {
            continue;
        }

        // Drop `srcdoc` attributes anywhere
        if attr_lower == "srcdoc" {
            continue;
        }

        let is_url_attr = matches!(
            attr_lower.as_str(),
            "href" | "src" | "action" | "formaction" | "xlink:href" | "poster" | "data"
        );

        if is_url_attr {
            if let Some((val, _)) = attr_val {
                if is_dangerous_uri(val) {
                    if attr_lower == "href" {
                        out.push_str(" href=\"#\"");
                    }
                    continue;
                }
            }
        }

        out.push(' ');
        out.push_str(attr_name);
        if let Some((val, quote)) = attr_val {
            out.push('=');
            match quote {
                Some(q) => {
                    out.push(q);
                    out.push_str(val);
                    out.push(q);
                }
                None => {
                    out.push('"');
                    out.push_str(&val.replace('"', "&quot;"));
                    out.push('"');
                }
            }
        }
    }

    if self_closing {
        out.push_str(" /");
    }
    out.push('>');
    out
}

fn is_dangerous_uri(raw: &str) -> bool {
    let decoded = decode_basic_entities(raw);
    let normalized: String = decoded
        .chars()
        .filter(|c| !c.is_control() && !c.is_whitespace())
        .collect::<String>()
        .to_ascii_lowercase();

    normalized.starts_with("javascript:")
        || normalized.starts_with("vbscript:")
        || normalized.starts_with("data:text/html")
        || normalized.starts_with("data:application/xhtml")
}

fn escape_html_attr(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            _ => out.push(ch),
        }
    }
    out
}

/// Injects a safe, HTML-attribute-escaped `<base href="...">` derived strictly from the
/// validated final `http(s)` URL right after `SANDBOX_CSP_META` so relative stylesheets
/// and images on fetched external pages resolve cleanly inside `<iframe srcdoc>`.
pub fn inject_safe_base_href(sanitized_html: &str, final_url: &Url) -> String {
    if final_url.scheme() != "http" && final_url.scheme() != "https" {
        return sanitized_html.to_string();
    }

    let mut base_url = final_url.clone();
    base_url.set_fragment(None);
    let escaped_href = escape_html_attr(base_url.as_str());
    let base_tag = format!(r#"<base href="{escaped_href}">"#);

    if let Some(csp_pos) = sanitized_html.find(SANDBOX_CSP_META) {
        let insert_at = csp_pos + SANDBOX_CSP_META.len();
        let mut out = String::with_capacity(sanitized_html.len() + base_tag.len() + 1);
        out.push_str(&sanitized_html[..insert_at]);
        out.push('\n');
        out.push_str(&base_tag);
        out.push_str(&sanitized_html[insert_at..]);
        return out;
    }

    let lower = sanitized_html.to_ascii_lowercase();
    if let Some(head_pos) = lower.find("<head") {
        if let Some(head_end) = find_tag_end(sanitized_html.as_bytes(), head_pos + 5) {
            let mut out = String::with_capacity(sanitized_html.len() + base_tag.len() + 1);
            out.push_str(&sanitized_html[..=head_end]);
            out.push('\n');
            out.push_str(&base_tag);
            out.push_str(&sanitized_html[head_end + 1..]);
            return out;
        }
    }

    format!("{base_tag}\n{sanitized_html}")
}

fn inject_sandbox_csp(html: &str) -> String {
    let lower = html.to_ascii_lowercase();
    if let Some(head_pos) = lower.find("<head") {
        if let Some(head_end) = find_tag_end(html.as_bytes(), head_pos + 5) {
            let mut out = String::with_capacity(html.len() + SANDBOX_CSP_META.len() + 2);
            out.push_str(&html[..=head_end]);
            out.push('\n');
            out.push_str(SANDBOX_CSP_META);
            out.push_str(&html[head_end + 1..]);
            return out;
        }
    }

    if lower.contains("<html") {
        if let Some(html_pos) = lower.find("<html") {
            if let Some(html_end) = find_tag_end(html.as_bytes(), html_pos + 5) {
                let mut out = String::with_capacity(html.len() + SANDBOX_CSP_META.len() + 24);
                out.push_str(&html[..=html_end]);
                out.push_str("\n<head>");
                out.push_str(SANDBOX_CSP_META);
                out.push_str("</head>");
                out.push_str(&html[html_end + 1..]);
                return out;
            }
        }
    }

    format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\">{SANDBOX_CSP_META}</head><body>{html}</body></html>"
    )
}

#[cfg(test)]
mod tests {
    use super::{
        escape_html_attr, inject_safe_base_href, is_blocked_ip, sanitize_html, validate_target_url,
        FetchTargetError, SANDBOX_CSP_META,
    };
    use std::net::IpAddr;
    use url::Url;

    #[test]
    fn rejects_loopback_private_link_local_cgnat_and_ipv6_local_ips() {
        let blocked = [
            "0.0.0.0",
            "0.1.2.3",
            "127.0.0.1",
            "127.255.255.254",
            "10.0.0.1",
            "10.255.255.255",
            "172.16.0.1",
            "172.31.255.255",
            "192.168.0.1",
            "192.168.255.255",
            "169.254.0.1",
            "169.254.169.254",
            "100.64.0.1",
            "100.127.255.254",
            "224.0.0.1",
            "255.255.255.255",
            "::",
            "::1",
            "fc00::1",
            "fd12:3456:789a::1",
            "fe80::1",
            "febf::ffff",
            "fec0::1",
            "ff02::1",
            "::ffff:127.0.0.1",
            "::ffff:169.254.169.254",
            "::ffff:10.0.0.5",
            "::ffff:100.64.1.1",
            "64:ff9b::169.254.169.254",
            "2001:db8::1",
        ];

        for raw in blocked {
            let ip: IpAddr = raw.parse().expect("valid test IP");
            assert!(is_blocked_ip(ip), "Expected IP {raw} to be blocked");
        }

        let allowed = [
            "1.1.1.1",
            "8.8.8.8",
            "93.184.216.34",
            "172.15.0.1",
            "172.32.0.1",
            "100.63.255.255",
            "100.128.0.1",
            "2606:2800:220:1:248:1893:25c8:1946",
        ];

        for raw in allowed {
            let ip: IpAddr = raw.parse().expect("valid test IP");
            assert!(!is_blocked_ip(ip), "Expected public IP {raw} to be allowed");
        }
    }

    #[test]
    fn validates_schemes_ports_credentials_and_hostnames() {
        assert!(matches!(
            validate_target_url("file:///etc/passwd"),
            Err(FetchTargetError::InvalidUrl(_))
        ));
        assert!(matches!(
            validate_target_url("ftp://example.com/index.html"),
            Err(FetchTargetError::InvalidUrl(_))
        ));
        assert!(matches!(
            validate_target_url("http://example.com:8080/"),
            Err(FetchTargetError::InvalidUrl(_))
        ));
        assert!(matches!(
            validate_target_url("https://example.com:8443/"),
            Err(FetchTargetError::InvalidUrl(_))
        ));
        assert!(matches!(
            validate_target_url("https://user:pass@example.com/"),
            Err(FetchTargetError::InvalidUrl(_))
        ));
        assert!(matches!(
            validate_target_url("http://localhost/admin"),
            Err(FetchTargetError::SsrfBlocked(_))
        ));
        assert!(matches!(
            validate_target_url("http://169.254.169.254/latest/meta-data/"),
            Err(FetchTargetError::SsrfBlocked(_))
        ));
        assert!(matches!(
            validate_target_url("http://metadata.google.internal/computeMetadata/v1/"),
            Err(FetchTargetError::SsrfBlocked(_))
        ));
        assert!(matches!(
            validate_target_url("http://[::1]/"),
            Err(FetchTargetError::SsrfBlocked(_))
        ));
        assert!(matches!(
            validate_target_url("https://[fe80::1]/"),
            Err(FetchTargetError::SsrfBlocked(_))
        ));

        let ok_https = validate_target_url("https://example.com:443/docs").expect("valid https");
        assert_eq!(ok_https.port, 443);
        assert_eq!(ok_https.host_str, "example.com");

        let ok_http = validate_target_url("http://example.com:80/page").expect("valid http");
        assert_eq!(ok_http.port, 80);
    }

    #[test]
    fn sanitizes_scripts_iframes_event_handlers_and_js_urls_while_preserving_markup() {
        let dirty = r#"<!doctype html>
<html lang="en">
<head>
  <title>Civic &amp; Transit Portal</title>
  <base href="https://evil.example/">
  <meta http-equiv="refresh" content="0;url=https://evil.example/">
  <style>body { color: #111; }</style>
  <script>alert('xss')</script>
  <scr<script>evil()</script>ipt>alert('nested')</scr</script>ipt>
</head>
<body onload="steal()">
  <main>
    <h1 onclick="pwn()">Welcome</h1>
    <a href="javascript:alert(1)" onmouseover="x()">Click</a>
    <a href="https://example.org/safe">Safe Link</a>
    <iframe src="https://evil.example/frame"></iframe>
    <object data="https://evil.example/obj"></object>
    <embed src="https://evil.example/emb">
    <button type="button" onfocus="bad()">Continue</button>
  </main>
</body>
</html>"#;

        let (title, clean) = sanitize_html(dirty, "fallback.example");
        assert_eq!(title, "Civic & Transit Portal");
        assert!(!clean.to_ascii_lowercase().contains("<script"));
        assert!(!clean.to_ascii_lowercase().contains("<iframe"));
        assert!(!clean.to_ascii_lowercase().contains("<object"));
        assert!(!clean.to_ascii_lowercase().contains("<embed"));
        assert!(!clean.to_ascii_lowercase().contains("<base"));
        assert!(!clean.to_ascii_lowercase().contains("http-equiv=\"refresh\""));
        assert!(!clean.to_ascii_lowercase().contains("onload="));
        assert!(!clean.to_ascii_lowercase().contains("onclick="));
        assert!(!clean.to_ascii_lowercase().contains("onmouseover="));
        assert!(!clean.to_ascii_lowercase().contains("onfocus="));
        assert!(!clean.to_ascii_lowercase().contains("javascript:"));
        assert!(clean.contains("Content-Security-Policy"));
        assert!(clean.contains("<h1>Welcome</h1>"));
        assert!(clean.contains("https://example.org/safe"));
        assert!(clean.contains("body { color: #111; }"));
    }

    #[test]
    fn injects_escaped_safe_base_href_right_after_sandbox_csp() {
        let dirty = r#"<!doctype html>
<html lang="en">
<head>
  <title>Public Docs</title>
  <base href="https://evil.example/hijack/">
  <link rel="stylesheet" href="assets/site.css">
</head>
<body><img src="/img/hero.png" alt="Hero"></body>
</html>"#;

        let (title, without_base) = sanitize_html(dirty, "example.org");
        assert_eq!(title, "Public Docs");
        assert!(!without_base.to_ascii_lowercase().contains("<base"));

        let final_url =
            Url::parse("https://example.org/docs/guide.html?lang=en&tab='main'#intro")
                .expect("valid https url");
        let with_base = inject_safe_base_href(&without_base, &final_url);

        let expected_tag =
            r#"<base href="https://example.org/docs/guide.html?lang=en&amp;tab=%27main%27">"#;
        let expected_pair = format!("{SANDBOX_CSP_META}\n{expected_tag}");
        assert!(
            with_base.contains(&expected_pair),
            "Expected safe <base href> immediately after SANDBOX_CSP_META; got:\n{with_base}"
        );
        assert!(!with_base.contains("evil.example"));
        assert!(!with_base.contains("#intro"));

        // Verify attribute escaping covers all HTML attribute metacharacters
        assert_eq!(
            escape_html_attr(r#"https://a.test/?x=1&y="2"&z='<3>'"#),
            "https://a.test/?x=1&amp;y=&quot;2&quot;&amp;z=&#39;&lt;3&gt;&#39;"
        );

        // Non-http(s) URLs must never produce a <base> tag
        let file_url = Url::parse("file:///etc/passwd").expect("valid file url");
        let unchanged = inject_safe_base_href(&without_base, &file_url);
        assert!(!unchanged.to_ascii_lowercase().contains("<base"));
    }
}
