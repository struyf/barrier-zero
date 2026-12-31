use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::Mutex;
use std::time::Instant;

struct Bucket {
    tokens: f64,
    last_refill: Instant,
}

pub struct IpRateLimiter {
    capacity: f64,
    refill_per_sec: f64,
    buckets: Mutex<HashMap<IpAddr, Bucket>>,
}

impl IpRateLimiter {
    pub fn new(max_per_minute: u32) -> Self {
        let cap = f64::from(max_per_minute.max(1));
        Self {
            capacity: cap,
            refill_per_sec: cap / 60.0,
            buckets: Mutex::new(HashMap::new()),
        }
    }

    pub fn active_buckets(&self) -> usize {
        self.buckets
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .len()
    }

    pub fn check_and_consume(&self, ip: IpAddr, cost: f64) -> bool {
        let now = Instant::now();
        let mut guard = self
            .buckets
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);

        if guard.len() > 4096 {
            guard.retain(|_, b| now.duration_since(b.last_refill).as_secs() < 600);
        }

        let entry = guard.entry(ip).or_insert(Bucket {
            tokens: self.capacity,
            last_refill: now,
        });

        let elapsed = now.duration_since(entry.last_refill).as_secs_f64();
        entry.tokens = (entry.tokens + elapsed * self.refill_per_sec).min(self.capacity);
        entry.last_refill = now;

        if entry.tokens >= cost {
            entry.tokens -= cost;
            true
        } else {
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::IpRateLimiter;
    use std::net::{IpAddr, Ipv4Addr};

    #[test]
    fn enforces_per_ip_budget_independently() {
        let limiter = IpRateLimiter::new(2);
        let ip_a = IpAddr::V4(Ipv4Addr::new(203, 0, 113, 10));
        let ip_b = IpAddr::V4(Ipv4Addr::new(203, 0, 113, 11));

        assert!(limiter.check_and_consume(ip_a, 1.0));
        assert!(limiter.check_and_consume(ip_a, 1.0));
        assert!(!limiter.check_and_consume(ip_a, 1.0));
        assert!(limiter.check_and_consume(ip_b, 1.0));
        assert_eq!(limiter.active_buckets(), 2);
    }
}
