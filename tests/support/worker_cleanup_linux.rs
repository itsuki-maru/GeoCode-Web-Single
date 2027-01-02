//! 試験が起動した子だけを pidfd 経由で追跡する。PID の再利用後に別プロセスへ通知しない。
use std::{
    fs, io,
    os::fd::{AsRawFd, FromRawFd, OwnedFd},
    path::Path,
    time::Duration,
};

pub fn process_clock() -> u64 {
    let mut time = libc::timespec {
        tv_sec: 0,
        tv_nsec: 0,
    };
    // SAFETY: 有効な timespec の書き込み先と引数を要しない sysconf のキーを渡す。
    assert_eq!(
        unsafe { libc::clock_gettime(libc::CLOCK_BOOTTIME, &mut time) },
        0
    );
    let rate = u64::try_from(unsafe { libc::sysconf(libc::_SC_CLK_TCK) }).unwrap();
    time.tv_sec as u64 * rate + time.tv_nsec as u64 * rate / 1_000_000_000
}

pub(super) struct ProcessHandle(OwnedFd);

impl ProcessHandle {
    pub(super) fn capture(
        pid: u32,
        executable: &Path,
        before: u64,
        after: u64,
    ) -> io::Result<Option<Self>> {
        let id = i32::try_from(pid)
            .ok()
            .filter(|id| *id > 0)
            .ok_or_else(|| io::Error::other("worker PIDが不正です"))?;
        // SAFETY: pidfd_open に数値の PID とフラグ 0 を渡す。成功時だけ新しい fd を所有する。
        let raw = unsafe { libc::syscall(libc::SYS_pidfd_open, id, 0u32) };
        if raw < 0 {
            let error = io::Error::last_os_error();
            return if error.raw_os_error() == Some(libc::ESRCH) {
                Ok(None)
            } else {
                Err(error)
            };
        }
        let process = Self(unsafe { OwnedFd::from_raw_fd(raw as i32) });
        let dir = Path::new("/proc").join(pid.to_string());
        let info = fs::read_to_string(dir.join("stat"))
            .and_then(|stat| Ok((stat, fs::read_link(dir.join("exe"))?)));
        // 照合中に終了した場合も再利用された PID を追わない。
        if process.wait(Duration::ZERO)? {
            return Ok(None);
        }
        let (stat, image) = info?;
        // comm（第2列）は空白と括弧を含みうる。以降の第4列が親、第22列が開始時刻。
        let tail = stat
            .rsplit_once(')')
            .ok_or_else(|| io::Error::other("worker stat が不正です"))?
            .1;
        let number = |column: usize| {
            tail.split_ascii_whitespace()
                .nth(column - 3)?
                .parse::<u64>()
                .ok()
        };
        if image != executable
            || number(4) != Some(std::process::id().into())
            || !number(22).is_some_and(|start| (before..=after).contains(&start))
        {
            return Err(io::Error::other(
                "workerの実行ファイル・生成時刻・親PIDが試験の受付と一致しません",
            ));
        }
        Ok(Some(process))
    }

    pub(super) fn wait(&self, timeout: Duration) -> io::Result<bool> {
        let mut fd = libc::pollfd {
            fd: self.0.as_raw_fd(),
            events: libc::POLLIN,
            revents: 0,
        };
        let limit = i32::try_from(timeout.as_millis()).unwrap_or(i32::MAX);
        // SAFETY: 有効な単一要素を指定し、poll の終了まで pidfd を保持する。
        let result = unsafe { libc::poll(&mut fd, 1, limit) };
        if result < 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(result != 0)
    }

    pub(super) fn stop(&self) -> io::Result<()> {
        if !self.wait(Duration::ZERO)? {
            // SAFETY: 照合済みの子に紐づく pidfd だけに送る。追加の siginfo は不要。
            let result = unsafe {
                libc::syscall(
                    libc::SYS_pidfd_send_signal,
                    self.0.as_raw_fd(),
                    libc::SIGKILL,
                    std::ptr::null::<libc::siginfo_t>(),
                    0u32,
                )
            };
            if result < 0 {
                let error = io::Error::last_os_error();
                if error.raw_os_error() != Some(libc::ESRCH) {
                    return Err(error);
                }
            }
        }
        if !self.wait(Duration::from_secs(2))? {
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "workerの終了待ちが期限切れです",
            ));
        }
        Ok(())
    }
}
