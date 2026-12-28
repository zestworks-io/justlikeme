//! The background service, as the shell sees it: finding it, asking it, and how often it may be started again.
use serde::Deserialize;
use std::io::{ErrorKind, Read, Write};
use std::net::TcpStream;
use std::path::PathBuf;
use std::time::{Duration, Instant, SystemTime};

#[derive(Deserialize, Clone, PartialEq, Debug)]
pub struct DaemonInfo {
    pub port: u16,
    pub token: String,
}

fn jlm_home() -> PathBuf {
    if let Ok(h) = std::env::var("JLM_HOME") {
        return PathBuf::from(h);
    }
    if cfg!(windows) {
        PathBuf::from(std::env::var("APPDATA").unwrap_or_default()).join("JustLikeMe")
    } else {
        PathBuf::from(std::env::var("HOME").unwrap_or_default()).join(".justlikeme")
    }
}

#[derive(PartialEq, Debug)]
pub enum Answer {
    /// It answered 200, with this body.
    Ok(String),
    /// Something listens there, but did not answer in time: the service may be busy.
    Busy,
    /// Nothing listens there, or it is not the service this token is for (its port was taken over).
    Gone,
}

/// Asks the service on `info.port`, with its token. `wait`: for each part of the answer. A POST sends `{}`.
pub fn ask(info: &DaemonInfo, method: &str, path: &str, wait: Duration) -> Answer {
    let exchange = || -> std::io::Result<String> {
        let mut s = TcpStream::connect_timeout(&([127, 0, 0, 1], info.port).into(), Duration::from_millis(300))?;
        s.set_read_timeout(Some(wait))?;
        s.set_write_timeout(Some(wait))?;
        // HTTP/1.0: the answer comes whole (never in chunks), and the connection closes after it.
        let head = format!("{method} {path} HTTP/1.0\r\nHost: 127.0.0.1\r\nx-jlm-token: {}\r\n", info.token);
        let body = if method == "POST" { "Content-Type: application/json\r\nContent-Length: 2\r\n\r\n{}" } else { "\r\n" };
        s.write_all(format!("{head}{body}").as_bytes())?;
        let mut answer = Vec::new();
        s.read_to_end(&mut answer)?;
        Ok(String::from_utf8_lossy(&answer).into_owned())
    };
    match exchange() {
        Ok(answer) => match answer.split_once("\r\n\r\n") {
            Some((head, body)) if head.starts_with("HTTP/1.") && head.split(' ').nth(1) == Some("200") => Answer::Ok(body.to_string()),
            _ => Answer::Gone,
        },
        // A read that runs out of time is WouldBlock on Unix and TimedOut on Windows.
        Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => Answer::Busy,
        Err(_) => Answer::Gone,
    }
}

/// The service's settings: a small answer that needs its token, so it also tells whether the service is there.
pub fn ask_config(info: &DaemonInfo) -> Answer {
    ask(info, "GET", "/api/config", Duration::from_secs(2))
}

/// The service that daemon.json names (ours, or one already started by `jlm`), when it answers with its token. A
/// daemon.json a crash left behind fails this even when something else now listens on its port.
pub fn running() -> Option<DaemonInfo> {
    let text = std::fs::read_to_string(jlm_home().join("daemon.json")).ok()?;
    let info = serde_json::from_str::<DaemonInfo>(&text).ok()?;
    matches!(ask_config(&info), Answer::Ok(_)).then_some(info)
}

/// Whether learning is on, from the settings; None when the service does not say (an older one).
pub fn learning_on(config: &str) -> Option<bool> {
    #[derive(Deserialize)]
    struct Config {
        learn: Option<bool>,
    }
    serde_json::from_str::<Config>(config).ok()?.learn
}

/// Whether to look for a new version by itself (config `updateCheck`); on when the file does not say or cannot be read.
#[cfg_attr(debug_assertions, allow(dead_code))]
pub fn update_check_on() -> bool {
    std::fs::read_to_string(jlm_home().join("config.json")).map_or(true, |text| update_check_in(&text))
}

fn update_check_in(config: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(config).ok().and_then(|c| c.get("updateCheck")?.as_bool()).unwrap_or(true)
}

/// Whether a day has passed since `last`; also when the clock was set back, or never.
#[cfg_attr(debug_assertions, allow(dead_code))]
pub fn day_passed(last: Option<SystemTime>, now: SystemTime) -> bool {
    last.is_none_or(|t| now.duration_since(t).map_or(true, |d| d >= Duration::from_secs(24 * 60 * 60 - 60)))
}

/// Why the service stopped, when this line of its stderr says so: its own last words ("jlm-core: …", sidecar.ts), or
/// the error Node prints before a stack trace.
pub fn reason_in(line: &str) -> Option<String> {
    let line = line.trim();
    let said = line.strip_prefix("jlm-core: ").or_else(|| line.contains("Error: ").then_some(line))?;
    Some(said.chars().take(300).collect())
}

/// At most this many starts of a stopped service within the window, so one that keeps failing is not started forever.
const RESTARTS: usize = 3;
const RESTART_WINDOW: Duration = Duration::from_secs(10 * 60);

#[derive(Default)]
pub struct Restarts(Vec<Instant>);

impl Restarts {
    /// Whether it may be started once more, and how long to wait first (longer each time: a cause may pass by itself).
    pub fn next(&mut self, now: Instant) -> Option<Duration> {
        self.0.retain(|t| now.duration_since(*t) < RESTART_WINDOW);
        let before = self.0.len();
        if before >= RESTARTS {
            return None;
        }
        self.0.push(now);
        Some(Duration::from_secs(before as u64))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    /// A service that gives `answer` once (None: takes the request and stays silent) and returns what it was asked.
    fn stand_in(answer: Option<&'static str>) -> (DaemonInfo, std::thread::JoinHandle<String>) {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let info = DaemonInfo { port: l.local_addr().unwrap().port(), token: "secret".into() };
        let asked = std::thread::spawn(move || {
            let (mut s, _) = l.accept().unwrap();
            let mut buf = [0u8; 1024];
            let n = s.read(&mut buf).unwrap();
            match answer {
                Some(a) => s.write_all(a.as_bytes()).unwrap(),
                None => std::thread::sleep(Duration::from_millis(600)),
            }
            String::from_utf8_lossy(&buf[..n]).into_owned()
        });
        (info, asked)
    }

    #[test]
    fn looks_for_updates_once_a_day_unless_turned_off() {
        assert!(update_check_in("{}") && update_check_in("not json") && update_check_in("{\"updateCheck\":true}"));
        assert!(!update_check_in("{\"updateCheck\":false}"));
        let now = SystemTime::now();
        let ago = |h: u64| Some(now - Duration::from_secs(h * 3600));
        assert!(day_passed(None, now) && day_passed(ago(24), now) && !day_passed(ago(23), now));
        assert!(day_passed(Some(now + Duration::from_secs(3600)), now));
    }

    #[test]
    fn tells_an_answer_from_a_busy_and_a_gone_service() {
        let wait = Duration::from_millis(200);
        let (info, asked) = stand_in(Some("HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n{\"learn\":false}"));
        assert_eq!(ask(&info, "GET", "/api/config", wait), Answer::Ok("{\"learn\":false}".into()));
        let asked = asked.join().unwrap();
        assert!(asked.starts_with("GET /api/config HTTP/1.0\r\n") && asked.contains("x-jlm-token: secret\r\n"), "{asked}");
        // Its listener is closed now.
        assert_eq!(ask(&info, "GET", "/api/config", wait), Answer::Gone);

        let (info, asked) = stand_in(Some("HTTP/1.1 200 OK\r\n\r\n[]"));
        assert_eq!(ask(&info, "POST", "/api/jobs/learn/pause", wait), Answer::Ok("[]".into()));
        assert!(asked.join().unwrap().ends_with("Content-Length: 2\r\n\r\n{}"));

        let (info, _) = stand_in(Some("HTTP/1.1 401 Unauthorized\r\n\r\n{}"));
        assert_eq!(ask(&info, "GET", "/api/config", wait), Answer::Gone);
        let (info, _) = stand_in(None);
        assert_eq!(ask(&info, "GET", "/api/config", wait), Answer::Busy);
    }

    #[test]
    fn learning_is_unknown_unless_the_service_says() {
        assert_eq!(learning_on(r#"{"learn":true,"agent":"claude"}"#), Some(true));
        assert_eq!(learning_on(r#"{"learn":false}"#), Some(false));
        assert_eq!(learning_on(r#"{"agent":"claude"}"#), None);
        assert_eq!(learning_on("<html>"), None);
    }

    #[test]
    fn a_failure_is_named_by_its_own_words() {
        assert_eq!(reason_in("jlm-core: the database was written by a newer version\n").as_deref(), Some("the database was written by a newer version"));
        assert_eq!(reason_in("TypeError: x is not a function").as_deref(), Some("TypeError: x is not a function"));
        for noise in ["    at main (sidecar.cjs:1:1)", "Node.js v22.23.5", ""] {
            assert_eq!(reason_in(noise), None);
        }
    }

    #[test]
    fn a_service_that_keeps_stopping_is_not_started_forever() {
        let mut r = Restarts::default();
        let t = Instant::now();
        let waits: Vec<_> = (0..5).map(|_| r.next(t).map(|d| d.as_secs())).collect();
        assert_eq!(waits, [Some(0), Some(1), Some(2), None, None]);
        // Later it may be again: a refusal does not count as a start.
        assert_eq!(r.next(t + RESTART_WINDOW), Some(Duration::ZERO));
    }
}
