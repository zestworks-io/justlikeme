// JustLikeMe desktop shell: starts the core daemon as a sidecar, shows the UI, lives in the tray.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod save;

use serde::Deserialize;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::menu::{Menu, MenuItem};
#[cfg(not(debug_assertions))]
use tauri_plugin_updater::Update;
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;

#[derive(Deserialize, Clone)]
struct DaemonInfo {
    port: u16,
    token: String,
}

#[derive(Default)]
struct Shell {
    child: Mutex<Option<CommandChild>>,
    /// Set when the plugin reports the sidecar terminated. It has been reaped by then, so its pid may already belong
    /// to an unrelated process: from here on it is never signalled.
    exited: Arc<AtomicBool>,
    /// A quit is in progress (the sidecar is being stopped off the main thread).
    quitting: AtomicBool,
    /// The sidecar has been stopped: the app may exit now.
    stopped: AtomicBool,
    info: Mutex<Option<DaemonInfo>>,
    /// The tray menu, so a downloaded update can add its "restart to install" item.
    menu: Mutex<Option<Menu<tauri::Wry>>>,
    /// An update downloaded and verified, waiting for the user to choose to install it.
    #[cfg(not(debug_assertions))]
    update: Mutex<Option<(Update, Vec<u8>)>>,
    /// `jlm upgrade` asked for the update: it is installed as soon as it is downloaded.
    #[cfg(not(debug_assertions))]
    install_when_ready: AtomicBool,
    /// What the updater knows, for Settings → About.
    update_state: Mutex<UpdateState>,
    /// The folder chosen last for exported playbooks (`save_files`): asked before replacing, it is used again.
    export_folder: Mutex<Option<PathBuf>>,
}

/// The updater's state as Settings → About reads it (`update_status`): `{ "state": "up-to-date" }`, and so on.
#[derive(serde::Serialize, Clone, Default)]
#[serde(tag = "state", rename_all = "kebab-case")]
enum UpdateState {
    /// This build cannot update itself (a debug build, or no updater key): About asks npm instead.
    #[default]
    Unavailable,
    Checking,
    UpToDate,
    /// Downloaded and verified; installs when the user chooses Restart to install.
    Ready { version: String },
    Failed { error: String },
}

fn set_update_state(app: &AppHandle, s: UpdateState) {
    *app.state::<Shell>().update_state.lock().unwrap() = s;
    report_update(app);
}

/// What the sidecar prints when `jlm upgrade` asks for an update (packages/core/src/appupdate.ts).
const SIDECAR_UPDATE_REQUEST: &[u8] = b"{\"request\":\"update\"}";

/// Tells the sidecar where the update is ("update {state}"), for `jlm upgrade`, which is waiting on it.
fn report_update(app: &AppHandle) {
    let shell = app.state::<Shell>();
    let Ok(json) = serde_json::to_string(&*shell.update_state.lock().unwrap()) else { return };
    let mut child = shell.child.lock().unwrap();
    if let Some(child) = child.as_mut() {
        let _ = child.write(format!("update {json}\n").as_bytes());
    }
}

/// `jlm upgrade`: finds and verifies the newest version as About does, then installs it without asking again.
fn upgrade_requested(app: &AppHandle) {
    #[cfg(not(debug_assertions))]
    {
        app.state::<Shell>().install_when_ready.store(true, Ordering::SeqCst);
        check_update(app.clone());
    }
    report_update(app);
    #[cfg(not(debug_assertions))]
    install_if_asked(app);
}

#[tauri::command]
fn update_status(app: AppHandle) -> UpdateState {
    app.state::<Shell>().update_state.lock().unwrap().clone()
}

/// Checks now (About's Check for updates); returns at once, and About polls `update_status` while it is checking.
#[tauri::command]
fn update_check(app: AppHandle) -> UpdateState {
    #[cfg(not(debug_assertions))]
    check_update(app.clone());
    update_status(app)
}

/// About's Restart to install: the same as the tray's Update ready item.
#[tauri::command]
fn update_install(app: AppHandle) {
    #[cfg(not(debug_assertions))]
    install_update(&app);
    let _ = app;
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

/// True when a JustLikeMe daemon answers on `info.port` and accepts `info.token` (an authenticated GET, like `jlm`'s
/// runningDaemon). A daemon.json a crash left behind fails this even when something else now listens on its port.
fn answers(info: &DaemonInfo) -> bool {
    let Ok(mut s) = TcpStream::connect_timeout(&format!("127.0.0.1:{}", info.port).parse().unwrap(), Duration::from_millis(300)) else {
        return false;
    };
    let _ = s.set_read_timeout(Some(Duration::from_secs(2)));
    let _ = s.set_write_timeout(Some(Duration::from_secs(2)));
    let req = format!("GET /api/config HTTP/1.1\r\nHost: 127.0.0.1\r\nx-jlm-token: {}\r\nConnection: close\r\n\r\n", info.token);
    if s.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut head = [0u8; 16];
    let mut n = 0;
    while n < head.len() {
        match s.read(&mut head[n..]) {
            Ok(0) | Err(_) => break,
            Ok(k) => n += k,
        }
    }
    let line = String::from_utf8_lossy(&head[..n]);
    line.starts_with("HTTP/1.") && line[8.min(line.len())..].trim_start().starts_with("200")
}

/// Waits for the daemon (ours, or one already started by `jlm`) to publish daemon.json and answer with its token.
fn wait_for_daemon(timeout: Duration) -> Option<DaemonInfo> {
    let file = jlm_home().join("daemon.json");
    let start = Instant::now();
    while start.elapsed() < timeout {
        if let Ok(text) = std::fs::read_to_string(&file) {
            if let Ok(info) = serde_json::from_str::<DaemonInfo>(&text) {
                if answers(&info) {
                    return Some(info);
                }
            }
        }
        std::thread::sleep(Duration::from_millis(30));
    }
    None
}

/// When to tell the user the service is slow to start (macOS may be waiting on a folder-access prompt).
const SLOW_START: Duration = Duration::from_secs(20);

fn notify(app: &AppHandle, title: &str, body: &str) {
    use tauri_plugin_notification::NotificationExt;
    let _ = app.notification().builder().title(title).body(body).show();
}

/// Off the main thread: waits for the daemon with no deadline, then loads the UI into the window. Never fails the app: a slow
/// start (a folder-access prompt, a big first scan) gets a notification and keeps waiting; a sidecar that stopped
/// with no other JustLikeMe service answering gets a notification and a clean quit. Quit from the tray works all along.
fn connect_when_ready(app: AppHandle) {
    std::thread::spawn(move || {
        let start = Instant::now();
        let mut told = false;
        loop {
            if let Some(info) = wait_for_daemon(Duration::from_secs(2)) {
                *app.state::<Shell>().info.lock().unwrap() = Some(info);
                let h = app.clone();
                let _ = app.run_on_main_thread(move || load_ui(&h));
                return;
            }
            let shell = app.state::<Shell>();
            if shell.quitting.load(Ordering::SeqCst) {
                return;
            }
            // The sidecar also exits by itself when another JustLikeMe service serves this data dir; give that one
            // the same grace period to answer before giving up.
            if shell.exited.load(Ordering::SeqCst) && start.elapsed() >= SLOW_START {
                notify(&app, "JustLikeMe could not start", "Its background service stopped. Open JustLikeMe again to retry.");
                quit(&app);
                return;
            }
            if !told && start.elapsed() >= SLOW_START {
                told = true;
                notify(&app, "JustLikeMe is still starting", "If macOS asks to let JustLikeMe access a folder, click Allow.");
            }
        }
    });
}

/// Minimal POST to the local daemon (tray actions); errors are ignored.
fn post(info: &DaemonInfo, path: &str) {
    if let Ok(mut s) = TcpStream::connect(format!("127.0.0.1:{}", info.port)) {
        let _ = s.set_read_timeout(Some(Duration::from_secs(5)));
        let req = format!(
            "POST {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nx-jlm-token: {}\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}",
            info.token
        );
        let _ = s.write_all(req.as_bytes());
        let mut sink = Vec::new();
        let _ = s.read_to_end(&mut sink);
    }
}

/// The window's first page, shown until the service answers. Holds no secret: port and token come with load_ui.
/// What the window shows until the service answers: the same splash as the UI's own (packages/ui components/ui.tsx
/// Splash, styles.css .splash), so the handover does not flash. Self-contained: no files, no scripts.
const STARTING_HTML: &str = r##"<!doctype html><html><head><meta charset="utf-8"><meta name="color-scheme" content="light dark"><title>JustLikeMe</title><style>
:root{--bg:#fff;--ink:#18191c;--ink-2:#55585f;--ink-3:#8a8d94;--line:#e7e7ea;--glow:rgb(255 227 110/.14)}
@media (prefers-color-scheme:dark){:root{--bg:#131417;--ink:#ececee;--ink-2:#a9abb1;--ink-3:#7c7f86;--line:#2a2c31;--glow:rgb(255 227 110/.06)}}
html,body{margin:0;height:100%}
body{display:grid;place-items:center;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;color:var(--ink);-webkit-font-smoothing:antialiased;background:radial-gradient(60rem 30rem at 50% 38%,var(--glow),transparent 70%),var(--bg);-webkit-user-select:none;user-select:none;cursor:default}
.in{display:flex;flex-direction:column;align-items:center;text-align:center;margin-top:-6vh}
.logo{display:block;line-height:0;border-radius:22px;box-shadow:0 18px 40px -12px rgb(24 25 28/.35)}
.name{margin-top:1.25rem;font-size:1.75rem;font-weight:650;letter-spacing:-.025em}
.tag{margin:.35rem 0 0;color:var(--ink-2)}
.bar{position:relative;overflow:hidden;width:9rem;height:3px;margin-top:2rem;border-radius:3px;background:var(--line)}
.bar:after{content:"";position:absolute;top:0;bottom:0;left:0;width:40%;border-radius:3px;background:#ffd84a}
.st{margin:.75rem 0 0;color:var(--ink-3);font-size:.86rem}
@media (prefers-reduced-motion:no-preference){.in{animation:in .4s ease-out both}.logo{animation:float 2.8s ease-in-out infinite}.bar:after{animation:slide 1.3s ease-in-out infinite}}
@keyframes in{from{opacity:0;transform:translateY(6px)}}
@keyframes float{50%{transform:translateY(-4px)}}
@keyframes slide{from{transform:translateX(-100%)}to{transform:translateX(250%)}}
</style></head><body data-tauri-drag-region><div class="in">
<span class="logo"><svg width="72" height="72" viewBox="0 0 24 24" aria-hidden="true"><rect x="1" y="1" width="22" height="22" rx="6.5" fill="#18191c" stroke="#ffffff1f"/><g><circle cx="8.7" cy="13.6" r="2.5" fill="#ffd84a"/><path d="M6.3 13.8c-.1-3.2 1.2-5.4 3.9-6.6" stroke="#ffd84a" stroke-width="2" fill="none" stroke-linecap="round"/></g><g transform="translate(6.4 0)"><circle cx="8.7" cy="13.6" r="2.5" fill="#ffd84a"/><path d="M6.3 13.8c-.1-3.2 1.2-5.4 3.9-6.6" stroke="#ffd84a" stroke-width="2" fill="none" stroke-linecap="round"/></g></svg></span>
<div class="name">JustLikeMe</div><p class="tag">Your agents, working just like you.</p><div class="bar"></div><p class="st">Starting…</p>
</div></body></html>"##;

/// STARTING_HTML as a data: URL (every byte outside a small safe set percent-encoded).
fn starting_page() -> String {
    let mut url = String::from("data:text/html;charset=utf-8,");
    for b in STARTING_HTML.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
            url.push(b as char);
        } else {
            url.push_str(&format!("%{b:02X}"));
        }
    }
    url
}

/// Runs before the page's own scripts on every load. load_ui passes port and token once in the URL fragment: they are
/// kept in sessionStorage (a reload keeps them), the fragment is dropped, and window.__JLM__ is set from them, so
/// the UI reads it synchronously at startup exactly as before.
const INIT_SCRIPT: &str = r#"(function () {
  var key = "jlm-desktop", v = null, m = /^#jlm=(\d+):([A-Za-z0-9]+)$/.exec(location.hash);
  if (m) {
    v = m[1] + ":" + m[2];
    try { history.replaceState(null, "", location.pathname + location.search); } catch (e) {}
    try { sessionStorage.setItem(key, v); } catch (e) {}
  } else {
    try { v = sessionStorage.getItem(key); } catch (e) {}
  }
  if (!v) return;
  var p = v.split(":");
  window.__JLM__ = {
    port: Number(p[0]), token: p[1], desktop: true,
    setAutostart: function (on) { return window.__TAURI__.core.invoke(on ? "plugin:autostart|enable" : "plugin:autostart|disable"); },
    getAutostart: function () { return window.__TAURI__.core.invoke("plugin:autostart|is_enabled"); },
    notify: function (title, body) { return window.__TAURI__.core.invoke("plugin:notification|notify", { options: { title: title, body: body } }); },
    saveFile: function (name, text) {
      return window.__TAURI__.core.invoke("save_file", { name: name, text: text }).catch(function (e) { throw new Error(String(e)); });
    },
    saveFiles: function (files, replace) {
      return window.__TAURI__.core.invoke("save_files", { files: files, replace: replace }).catch(function (e) { throw new Error(String(e)); });
    },
    update: {
      status: function () { return window.__TAURI__.core.invoke("update_status"); },
      check: function () { return window.__TAURI__.core.invoke("update_check"); },
      install: function () { return window.__TAURI__.core.invoke("update_install"); }
    }
  };
  // A link that opens a new tab (GitHub, the license, an agent's download page) goes to the default browser: the
  // webview does not open it by itself.
  document.addEventListener("click", function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a[target="_blank"]') : null;
    if (!a || !/^https:\/\//.test(a.href)) return;
    e.preventDefault();
    window.__TAURI__.core.invoke("open_link", { url: a.href }).catch(function () {});
  }, true);
})();"#;

/// Where the app's own pages are served (as tauri's get_app_url): the dev server, else the asset protocol.
fn app_url(app: &AppHandle) -> tauri::Url {
    #[cfg(dev)]
    if let Some(u) = app.config().build.dev_url.clone() {
        return u;
    }
    let _ = app;
    let base = if cfg!(windows) { "http://tauri.localhost/" } else { "tauri://localhost/" };
    base.parse().expect("app url")
}

/// The main window, created at launch showing STARTING_HTML, so opening the app never waits on the service.
fn create_main(app: &AppHandle) {
    let Ok(start) = starting_page().parse() else { return };
    let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(start))
        .title("JustLikeMe")
        .inner_size(1180.0, 820.0)
        .min_inner_size(720.0, 520.0)
        .initialization_script(INIT_SCRIPT)
        .on_new_window(|url, _| open_external(&url));
    // macOS: draw the sidebar under the traffic lights, like native Mac apps; the UI adds a drag strip.
    #[cfg(target_os = "macos")]
    let builder = builder.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true);
    if let Err(e) = builder.build() {
        eprintln!("jlm: could not open the window: {e}");
    }
}

/// Opens `url` in the default browser. Only https: the page cannot use this to start an app or open a file.
fn open_in_browser(url: &tauri::Url) {
    if url.scheme() != "https" {
        return eprintln!("jlm: not opening {url}: only https links open");
    }
    #[allow(deprecated)] // tauri-plugin-opener would add a plugin for this one call; the shell plugin is already here
    if let Err(e) = tauri_plugin_shell::open::open(None, url.as_str(), None) {
        eprintln!("jlm: could not open {url}: {e}");
    }
}

/// Saves an exported playbook where the user chooses (the webview can't download files). False when they cancel.
/// Async: the dialog blocks its thread, which must not be the main one.
#[tauri::command]
async fn save_file(window: tauri::WebviewWindow, name: String, text: String) -> Result<bool, String> {
    let dialog = window.dialog().file().set_parent(&window).set_file_name(name).add_filter("Markdown", &["md"]);
    let Some(chosen) = dialog.blocking_save_file() else { return Ok(false) };
    let path = chosen.into_path().map_err(|e| e.to_string())?;
    std::fs::write(&path, text).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(true)
}

#[derive(Deserialize)]
struct NewFile {
    name: String,
    text: String,
}

/// What `save_files` did. `Exists`: nothing was written, as these files are in the folder already.
#[derive(serde::Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
enum Saved {
    Cancelled,
    Exists { folder: String, files: Vec<String> },
    Saved,
}

/// Saves exported playbooks in a folder the user chooses. With `replace` (the files the user agreed to replace, after
/// `Exists`) they go in the folder chosen before. The page never names a folder. Async for its dialog, as save_file.
#[tauri::command]
async fn save_files(window: tauri::WebviewWindow, files: Vec<NewFile>, replace: Option<Vec<String>>) -> Result<Saved, String> {
    let shell = window.state::<Shell>();
    if replace.is_none() {
        let Some(chosen) = window.dialog().file().set_parent(&window).blocking_pick_folder() else { return Ok(Saved::Cancelled) };
        *shell.export_folder.lock().unwrap() = Some(chosen.into_path().map_err(|e| e.to_string())?);
    }
    let folder = shell.export_folder.lock().unwrap().clone().ok_or("no folder chosen")?;
    let files: Vec<(String, String)> = files.into_iter().map(|f| (f.name, f.text)).collect();
    let there = save::write_files(&folder, &files, &replace.unwrap_or_default())?;
    if there.is_empty() {
        return Ok(Saved::Saved);
    }
    let folder = folder.file_name().map_or_else(|| folder.display().to_string(), |n| n.to_string_lossy().into_owned());
    Ok(Saved::Exists { folder, files: there })
}

/// A link clicked in the UI that opens a new tab (INIT_SCRIPT catches those clicks).
#[tauri::command]
fn open_link(url: String) {
    match url.parse::<tauri::Url>() {
        Ok(u) => open_in_browser(&u),
        Err(e) => eprintln!("jlm: not opening {url}: {e}"),
    }
}

/// `window.open` from the page: the browser too, never a second webview window.
fn open_external(url: &tauri::Url) -> tauri::webview::NewWindowResponse<tauri::Wry> {
    open_in_browser(url);
    tauri::webview::NewWindowResponse::Deny
}

/// Once the service answers: loads the UI with its port and token (picked up by INIT_SCRIPT). The window is left as
/// the user left it (closed to the tray stays hidden).
fn load_ui(app: &AppHandle) {
    let info = app.state::<Shell>().info.lock().unwrap().clone();
    let Some(info) = info else { return };
    if app.get_webview_window("main").is_none() {
        create_main(app);
    }
    let Some(w) = app.get_webview_window("main") else { return };
    let mut url = app_url(app);
    url.set_fragment(Some(&format!("jlm={}:{}", info.port, info.token)));
    if let Err(e) = w.navigate(url) {
        eprintln!("jlm: could not load the UI: {e}");
    }
}

fn show_main(app: &AppHandle) {
    if app.get_webview_window("main").is_none() {
        create_main(app);
        load_ui(app);
    }
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// How long quitting waits for the sidecar to stop by itself (its shutdown gives runs 5 s to record their end).
const SIDECAR_STOP_WAIT: Duration = Duration::from_secs(6);

/// What the sidecar reads on stdin as a request to stop gracefully (see packages/core/src/quit.ts).
const SIDECAR_QUIT_LINE: &[u8] = b"quit\n";

/// Stops the sidecar gracefully and waits for it; blocks, so it must not run on the main thread. Asking over stdin
/// (instead of closing it) keeps our CommandChild, so the last-resort kill goes through the plugin's shared child,
/// which never signals a process it has already reaped. A sidecar that already exited (another JustLikeMe service
/// serves this data dir, or it crashed) is left alone.
fn stop_sidecar(shell: &Shell) {
    let Some(mut child) = shell.child.lock().unwrap().take() else { return };
    if shell.exited.load(Ordering::SeqCst) {
        return;
    }
    // On a closed pipe (it is exiting right now) the write fails and the wait below sees it go.
    let _ = child.write(SIDECAR_QUIT_LINE);
    let start = Instant::now();
    while start.elapsed() < SIDECAR_STOP_WAIT {
        if shell.exited.load(Ordering::SeqCst) {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    let _ = child.kill();
}

/// Quits the app after stopping the sidecar on a background thread (the event loop keeps running meanwhile).
fn quit(app: &AppHandle) {
    if app.state::<Shell>().quitting.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let shell = app.state::<Shell>();
        stop_sidecar(&shell);
        shell.stopped.store(true, Ordering::SeqCst);
        app.exit(0);
    });
}

/// The updater's public key in tauri.conf.json, or None while it is still the placeholder (nothing could be verified).
#[cfg(not(debug_assertions))]
fn updater_pubkey(app: &AppHandle) -> Option<String> {
    let key = app.config().plugins.0.get("updater")?.get("pubkey")?.as_str()?.trim().to_string();
    (!key.is_empty() && !key.starts_with("REPLACE_WITH")).then_some(key)
}

/// Checks GitHub Releases for a newer version and downloads it (the plugin verifies it against the pubkey), then
/// offers it in the tray, a notification and Settings → About. Nothing is installed until the user chooses it. Runs at
/// launch and from About; a check already running, or an update already downloaded, is left as it is.
#[cfg(not(debug_assertions))]
fn check_update(app: AppHandle) {
    use tauri_plugin_updater::UpdaterExt;
    if updater_pubkey(&app).is_none() {
        eprintln!("jlm: updater: no public key configured, update check skipped");
        return;
    }
    {
        let shell = app.state::<Shell>();
        let mut state = shell.update_state.lock().unwrap();
        if matches!(*state, UpdateState::Checking | UpdateState::Ready { .. }) {
            return;
        }
        *state = UpdateState::Checking;
    }
    tauri::async_runtime::spawn(async move {
        let failed = |app: &AppHandle, error: String| {
            eprintln!("jlm: updater: {error}");
            app.state::<Shell>().install_when_ready.store(false, Ordering::SeqCst);
            set_update_state(app, UpdateState::Failed { error });
        };
        let update = match app.updater() {
            Ok(u) => match u.check().await {
                Ok(Some(update)) => update,
                Ok(None) => {
                    app.state::<Shell>().install_when_ready.store(false, Ordering::SeqCst);
                    return set_update_state(&app, UpdateState::UpToDate);
                }
                Err(e) => return failed(&app, format!("check failed: {e}")),
            },
            Err(e) => return failed(&app, e.to_string()),
        };
        let bytes = match update.download(|_, _| {}, || {}).await {
            Ok(b) => b,
            Err(e) => return failed(&app, format!("download of {} failed: {e}", update.version)),
        };
        let version = update.version.clone();
        *app.state::<Shell>().update.lock().unwrap() = Some((update, bytes));
        set_update_state(&app, UpdateState::Ready { version: version.clone() });
        if install_if_asked(&app) {
            return;
        }
        let menu = app.state::<Shell>().menu.lock().unwrap().clone();
        if let Some(menu) = menu {
            let added = MenuItem::with_id(&app, "update", format!("Update ready ({version}): restart to install"), true, None::<&str>)
                .and_then(|item| menu.insert(&item, 0));
            if let Err(e) = added {
                eprintln!("jlm: updater: could not add the tray item: {e}");
            }
        }
        notify(&app, "Update ready: restart to install", &format!("JustLikeMe {version} is downloaded. Choose \"Update ready\" in the JustLikeMe menu when you want to restart.{}", FOLDER_NOTE));
    });
}

/// Installs a downloaded update `jlm upgrade` asked for; true when it did.
#[cfg(not(debug_assertions))]
fn install_if_asked(app: &AppHandle) -> bool {
    let shell = app.state::<Shell>();
    let ready = matches!(*shell.update_state.lock().unwrap(), UpdateState::Ready { .. });
    if !ready || !shell.install_when_ready.swap(false, Ordering::SeqCst) {
        return false;
    }
    install_update(app);
    true
}

/// The app is not signed by Apple, so macOS ties folder access to the exact build and asks again after an update.
#[cfg(not(debug_assertions))]
const FOLDER_NOTE: &str = if cfg!(target_os = "macos") { " macOS may ask again to open your Desktop, Documents or other folders." } else { "" };

/// The user chose the downloaded update: stops the sidecar as Quit does, installs, and relaunches.
#[cfg(not(debug_assertions))]
fn install_update(app: &AppHandle) {
    let Some((update, bytes)) = app.state::<Shell>().update.lock().unwrap().take() else { return };
    if app.state::<Shell>().quitting.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let shell = app.state::<Shell>();
        stop_sidecar(&shell);
        shell.stopped.store(true, Ordering::SeqCst);
        if let Err(e) = update.install(&bytes) {
            eprintln!("jlm: updater: install of {} failed: {e}", update.version);
            notify(&app, "JustLikeMe could not update", "The update could not be installed. Open JustLikeMe again to continue.");
            app.exit(0);
            return;
        }
        app.request_restart();
    });
}

/// Debug builds only: quits like the tray's Quit item once the file named by JLM_SMOKE_QUIT_FILE appears
/// (scripts/smoke.mjs drives the quit path this way).
#[cfg(debug_assertions)]
fn watch_smoke_quit(app: &AppHandle) {
    let Ok(file) = std::env::var("JLM_SMOKE_QUIT_FILE") else { return };
    let app = app.clone();
    std::thread::spawn(move || loop {
        if std::path::Path::new(&file).exists() {
            quit(&app);
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    });
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, None))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(Shell::default())
        .invoke_handler(tauri::generate_handler![update_status, update_check, update_install, open_link, save_file, save_files])
        .setup(|app| {
            let handle = app.handle().clone();
            // The sidecar exits by itself when another JustLikeMe service already serves this data dir.
            eprintln!("jlm: starting the core service");
            let (mut rx, child) = handle.shell().sidecar("jlm-core")?.args(["--exit-with-stdin"]).spawn()?;
            *handle.state::<Shell>().child.lock().unwrap() = Some(child);
            // Track the sidecar's exit, and pass its output on to the app's stderr (drained, so it never blocks on a
            // full pipe): when the service fails to start, that is where it says why.
            let h = handle.clone();
            tauri::async_runtime::spawn(async move {
                while let Some(event) = rx.recv().await {
                    match event {
                        CommandEvent::Stdout(line) if line.trim_ascii() == SIDECAR_UPDATE_REQUEST => upgrade_requested(&h),
                        CommandEvent::Stdout(line) | CommandEvent::Stderr(line) => {
                            eprintln!("jlm-core: {}", String::from_utf8_lossy(&line).trim_end());
                        }
                        CommandEvent::Error(e) => eprintln!("jlm-core: {e}"),
                        CommandEvent::Terminated(p) => {
                            eprintln!("jlm: the core service exited (code {:?}, signal {:?})", p.code, p.signal);
                            break;
                        }
                        _ => {}
                    }
                }
                let shell = h.state::<Shell>();
                shell.exited.store(true, Ordering::SeqCst);
                // Dropping a handle to a reaped child signals nothing (kill_on_drop is off).
                drop(shell.child.lock().unwrap().take());
            });
            #[cfg(debug_assertions)]
            watch_smoke_quit(&handle);
            // The window opens at once and the UI loads into it when the service answers. Setup never waits on the
            // service: an error returned here aborts the app (and orphans the sidecar).
            create_main(&handle);
            connect_when_ready(handle.clone());

            let open = MenuItem::with_id(app, "open", "Open JustLikeMe", true, None::<&str>)?;
            let pause = MenuItem::with_id(app, "pause", "Pause learning", true, None::<&str>)?;
            let resume = MenuItem::with_id(app, "resume", "Resume learning", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &pause, &resume, &quit_item])?;
            TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip("JustLikeMe")
                .menu(&menu)
                .on_menu_event(|app, e| match e.id.as_ref() {
                    "open" => show_main(app),
                    "pause" | "resume" => {
                        if let Some(info) = app.state::<Shell>().info.lock().unwrap().clone() {
                            post(&info, &format!("/api/jobs/learn/{}", e.id.as_ref()));
                        }
                    }
                    "quit" => quit(app),
                    #[cfg(not(debug_assertions))]
                    "update" => install_update(app),
                    _ => {}
                })
                .build(app)?;
            *handle.state::<Shell>().menu.lock().unwrap() = Some(menu);

            #[cfg(not(debug_assertions))]
            check_update(handle.clone());
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the window keeps JustLikeMe running in the tray.
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .build(tauri::generate_context!())
        .expect("failed to build JustLikeMe");

    app.run(|app, event| match event {
        // Setup is done and the window exists: scripts/smoke.mjs waits for this line before it quits.
        #[cfg(debug_assertions)]
        RunEvent::Ready => eprintln!("jlm: the window is ready"),
        // Any exit request (Cmd-Q, the updater, …) waits until the sidecar is stopped, off the main thread; quit()
        // then exits again with `stopped` set.
        RunEvent::ExitRequested { api, .. } => {
            if !app.state::<Shell>().stopped.load(Ordering::SeqCst) {
                api.prevent_exit();
                quit(app);
            }
        }
        // An exit that could not be held (a restart): ask the sidecar to stop and let go of it without waiting; its
        // stdin closes with this process, which stops it too.
        RunEvent::Exit => {
            if let Some(mut child) = app.state::<Shell>().child.lock().unwrap().take() {
                if !app.state::<Shell>().exited.load(Ordering::SeqCst) {
                    let _ = child.write(SIDECAR_QUIT_LINE);
                }
            }
        }
        _ => {}
    });
}
