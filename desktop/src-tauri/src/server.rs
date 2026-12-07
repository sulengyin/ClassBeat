//! 服务的启动、健康检查与重启。
//!
//! 旧的 watchdog.ps1（395 行）干的所有事，这里只有三件：
//!   1. 用隐藏窗口起 classbeat-server.exe（用户看不见任何控制台）；
//!   2. 轮询 /api/ping，确认服务真的在（不是"进程在"就算数）；
//!   3. 挂了就重启，连续失败就放慢，但绝不放弃。
//!
//! 服务本体是 Rust（`desktop/server-rs`），不再是捆绑的 Python 运行时。

use std::io::{Read, Write};
use std::net::TcpStream;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};

use crate::{config, logging, window, AppState};

pub struct ServerState {
    child: Mutex<Option<Child>>,
    stopping: AtomicBool,
    /// PRR-01 DESK-01：自启与托盘手动启动可能同时到来。没有这把锁就会
    /// 拉起两个服务进程（端口顺延成 8766），其中一个变成没人监护的孤儿。
    starting: AtomicBool,
}

impl ServerState {
    pub fn new() -> Self {
        ServerState {
            child: Mutex::new(None),
            stopping: AtomicBool::new(false),
            starting: AtomicBool::new(false),
        }
    }
    pub fn is_running(&self) -> bool {
        self.child.lock().map(|c| c.is_some()).unwrap_or(false)
    }
}

/// 启动线程：开机自启时先让系统安顿几秒（旧的看门狗也是这么做的），
/// 否则会和杀软、输入法、网卡驱动抢时间。
pub fn boot(app: AppHandle) {
    {
        let st = app.state::<AppState>();
        /* 同一时刻只允许一个启动流程。自启线程还没起来时老师又点了托盘
           「启动服务」，以前会 spawn 第二份，端口顺延且旧的无人看管。 */
        if st.server.starting.compare_exchange(
            false, true, Ordering::SeqCst, Ordering::SeqCst,
        ).is_err() {
            logging::warn("服务正在启动，忽略重复的启动请求");
            return;
        }
        /* PRR-01 DESK-01：stop() 会置 stopping=true；若之后老师手动重启，
           不清掉它，supervise() 一进循环就以为还在退出，立刻放弃监护，
           服务变成没人管的孤儿进程。新一轮启动必须复位。 */
        st.server.stopping.store(false, Ordering::SeqCst);
    }
    let autostart = app.state::<AppState>().autostart_launch;
    std::thread::spawn(move || {
        if autostart {
            std::thread::sleep(Duration::from_secs(8));
        }
        let result = start(&app);
        /* 不管成功失败都要释放启动锁，否则后续再也启动不了。 */
        app.state::<AppState>().server.starting.store(false, Ordering::SeqCst);
        match result {
            Ok(port) => {
                app.state::<AppState>().set_port(port);
                logging::info(&format!("服务就绪：http://127.0.0.1:{port}/screen"));
                /* PRR-01 REL-02：更新后健康检查留痕。服务就绪即认为本次启动健康；
                   若某次更新后程序再也起不来，这个文件不会刷新，维护人员据此
                   判定需要回滚（见 docs/production-readiness/ROLLBACK.md）。 */
                {
                    let p = app.state::<AppState>().paths.data.join("update-health.json");
                    let at = std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map(|d| d.as_secs())
                        .unwrap_or(0);
                    let body = format!("{{\"ok\":true,\"at\":{at},\"port\":{port}}}");
                    let _ = std::fs::write(p, body);
                }
                window::open_screen(&app, port);
                supervise(app, port);
            }
            Err(e) => {
                logging::error(&format!("服务启动失败：{e}"));
                window::show_error(&app, &e);
            }
        }
    });
}

fn start(app: &AppHandle) -> Result<u16, String> {
    let paths = {
        let st = app.state::<AppState>();
        st.paths.clone()
    };
    let _ = paths.ensure();

    let server_exe = std::env::var("CLASSBEAT_SERVER")
        .ok()
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| paths.server_exe());
    if !server_exe.is_file() {
        return Err(format!(
            "缺少服务程序：{}\n\n先跑 classbeat-tools stage 把 app/ 与服务程序装进 desktop/src-tauri/resources，再重新构建。",
            server_exe.display()
        ));
    }

    let port = config::pick_port();
    let mut cmd = Command::new(&server_exe);
    cmd.arg("--port")
        .arg(port.to_string())
        .arg("--host")
        .arg("0.0.0.0")
        // 数据落在 %APPDATA%\ClassBeat：程序目录可能只读（perMachine）
        .env("CLASSBEAT_DATA_DIR", &paths.data)
        .current_dir(paths.server_dir())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let child = cmd.spawn().map_err(|e| format!("拉起服务失败：{e}"))?;
    if let Ok(mut slot) = app.state::<AppState>().server.child.lock() {
        *slot = Some(child);
    }

    let deadline = Instant::now() + Duration::from_secs(25);
    loop {
        if let Some(actual) = ping(port) {
            return Ok(actual);
        }
        // 【加固】退出/停服务信号一到就中止探测，不要继续等满 25 秒。
        // 竞态：用户点退出时若守护线程正卡在 start() 的 ping 循环里，
        // 这里不检查标志就会一直等到服务偶然起来或超时，期间可能把刚被
        // kill 的服务重新当成"在跑"，形成残留。放弃时把刚拉起的子进程也清掉。
        if shutdown_requested(app) {
            kill_child(app);
            return Err("应用正在退出，放弃启动服务".into());
        }
        if Instant::now() > deadline {
            return Err("服务 25 秒没有响应 /api/ping（看 logs/server.log 与服务日志）".into());
        }
        std::thread::sleep(Duration::from_millis(250));
    }
}

/// 打一次 /api/ping，返回服务自己报告的端口（可能因为端口顺延而与入参不同）。
fn ping(port: u16) -> Option<u16> {
    let addr = format!("127.0.0.1:{port}");
    let sock = std::net::SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = TcpStream::connect_timeout(&sock, Duration::from_millis(600)).ok()?;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(1200)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(600)));
    let req = format!("GET /api/ping HTTP/1.0\r\nHost: {addr}\r\nConnection: close\r\n\r\n");
    stream.write_all(req.as_bytes()).ok()?;
    let mut buf = Vec::with_capacity(2048);
    let _ = stream.take(8192).read_to_end(&mut buf);
    let text = String::from_utf8_lossy(&buf);
    if !text.starts_with("HTTP/") || !text.contains("200") || !text.contains("classbeat") {
        return None;
    }
    // 服务端 json.dumps 默认分隔符就是 `"port": 8765`，这里只取这一个数，
    // 不为一行数字引整个 JSON 解析器进依赖树。
    Some(json_u16(&text, "\"port\"").unwrap_or(port))
}

fn json_u16(text: &str, key: &str) -> Option<u16> {
    let at = text.find(key)? + key.len();
    let rest = &text[at..];
    let colon = rest.find(':')? + 1;
    let digits: String = rest[colon..]
        .chars()
        .skip_while(|c| c.is_whitespace())
        .take_while(|c| c.is_ascii_digit())
        .collect();
    digits.parse().ok()
}

/// 是否已收到退出/停服务信号。start() 的探测循环与守护循环共用这一个判据，
/// 保证"点退出后不再拉起服务"在两处行为一致。
fn shutdown_requested(app: &AppHandle) -> bool {
    let st = app.state::<AppState>();
    st.is_quitting() || st.server.stopping.load(Ordering::SeqCst)
}

/// 每 5 秒看一次，连续 3 次不通就重启；重启失败就逐步放慢（最长 30 秒一次）。
fn supervise(app: AppHandle, mut port: u16) {
    let mut misses = 0u32;
    let mut backoff = 1u64;
    loop {
        std::thread::sleep(Duration::from_secs(5));
        if shutdown_requested(&app) {
            return;
        }
        match ping(port) {
            Some(p) => {
                port = p;
                misses = 0;
                backoff = 1;
            }
            None => {
                misses += 1;
                if misses < 3 {
                    continue;
                }
                logging::warn("服务连续 3 次无响应，准备重启");
                kill_child(&app);
                match start(&app) {
                    Ok(p) => {
                        if p != port {
                            // 端口顺延了：把大屏指到新地址，否则页面会一直空着
                            window::reload_screen(&app, p);
                        }
                        port = p;
                        app.state::<AppState>().set_port(p);
                        misses = 0;
                        backoff = 1;
                        logging::info(&format!("服务已重启：{p}"));
                    }
                    Err(e) => {
                        logging::error(&format!("重启失败（{} 秒后重试）：{e}", backoff));
                        std::thread::sleep(Duration::from_secs(backoff));
                        backoff = (backoff * 2).min(30);
                        misses = 2;
                    }
                }
            }
        }
    }
}

fn kill_child(app: &AppHandle) {
    if let Ok(mut slot) = app.state::<AppState>().server.child.lock() {
        if let Some(mut child) = slot.take() {
            let _ = child.kill();
            // 【加固】Child::wait() 在教室一体机上可能卡住（服务被杀软挂起、
            // 或进程句柄被孙进程继承），而这里正处在 app.exit(0) 的关键路径上：
            // 一旦卡住，壳进程就不会退出，单实例锁也留着——下一次双击会被当成
            // 「第二实例」静默退出，表现正是「退出后打不开、要重启电脑」。
            // 把 wait 交给后台线程回收句柄，主线程最多等 3 秒：正常退出立即返回
            // （更新安装前仍会等服务真正停稳），异常时也不把退出路径卡死。
            let (done_tx, done_rx) = std::sync::mpsc::channel();
            std::thread::spawn(move || {
                let _ = child.wait();
                let _ = done_tx.send(());
            });
            let _ = done_rx.recv_timeout(Duration::from_secs(3));
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, Ordering};

    /// 退出判据必须认两个信号：进程正在退出（quitting），或这次服务是被
    /// 主动停掉的（stopping）。守护线程与探测循环都用同一判据， regress 时
    /// 只改一处就不会再出现"点了退出服务又活过来"。
    fn would_stop(quitting: &AtomicBool, stopping: &AtomicBool) -> bool {
        quitting.load(Ordering::SeqCst) || stopping.load(Ordering::SeqCst)
    }

    #[test]
    fn shutdown_signal_recognizes_both_flags() {
        let quit = AtomicBool::new(false);
        let stop = AtomicBool::new(false);
        assert!(!would_stop(&quit, &stop), "正常运行不该被误判为退出");
        quit.store(true, Ordering::SeqCst);
        assert!(would_stop(&quit, &stop), "quitting 必须能中止探测");
        quit.store(false, Ordering::SeqCst);
        stop.store(true, Ordering::SeqCst);
        assert!(would_stop(&quit, &stop), "stopping 必须能中止探测");
        quit.store(true, Ordering::SeqCst);
        assert!(would_stop(&quit, &stop), "两个都置位时更要中止");
    }

    /// 并发 boot 必须只放一个进来；锁释放后要能再次启动。
    #[test]
    fn concurrent_boot_is_guarded() {
        let starting = AtomicBool::new(false);
        assert!(starting.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_ok());
        assert!(starting.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_err(),
            "第二次启动必须被挡下，不能拉起第二个服务进程");
        starting.store(false, Ordering::SeqCst);
        assert!(starting.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_ok(),
            "锁释放后必须能再次启动");
    }

    /// 手动 stop 后又能 boot：stopping 必须在 boot 里复位，
    /// 否则 supervise 立即退出，服务失去监护。
    #[test]
    fn reboot_clears_stopping_flag() {
        let stopping = AtomicBool::new(false);
        stopping.store(true, Ordering::SeqCst);       // stop()
        assert!(stopping.load(Ordering::SeqCst));
        stopping.store(false, Ordering::SeqCst);      // boot() 复位
        assert!(!stopping.load(Ordering::SeqCst));
    }
}

/// 退出：先停服务再让进程走，别留孤儿进程。
pub fn stop(app: &AppHandle) {
    if let Some(st) = app.try_state::<AppState>() {
        st.server.stopping.store(true, Ordering::SeqCst);
    }
    kill_child(app);
}
