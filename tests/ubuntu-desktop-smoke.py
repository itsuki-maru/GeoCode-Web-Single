"""Ubuntu のインストール済みアプリを、専用の Xvfb と空の HOME で起動する。

一般ユーザーで実行。追加パッケージは xvfb xauth python3-xlib dbus-daemon fonts-noto-cjk、
python3-gi gir1.2-gtk-3.0 gir1.2-webkit2-4.1。
/usr/bin/python3 tests/ubuntu-desktop-smoke.py /usr/bin/geocode_web_single
"""

import argparse
import contextlib
import http.client
from http.cookies import SimpleCookie
import json
import os
from pathlib import Path
import re
import secrets
import signal
import socket
import subprocess
import sys
import tempfile
import time

from Xlib import X, XK, display, error, protocol
from Xlib.ext import xtest


HOST = "127.0.0.1"
PORT = 3000
TITLE = "GeoCode-Web"
WEBKIT_TEST = Path(__file__).resolve().with_name("ubuntu-webkit-login.py")


def interrupted(sig, _frame):
    raise RuntimeError(f"中断シグナルを受信しました（{sig}）")


@contextlib.contextmanager
def running(*args):
    """自分で開始したプロセスグループだけを、失敗・中断時も子孫ごと回収する。"""
    proc = subprocess.Popen(args, start_new_session=True, stdin=subprocess.DEVNULL)
    try:
        yield proc
    finally:
        with contextlib.suppress(ProcessLookupError):
            os.killpg(proc.pid, signal.SIGTERM)
        with contextlib.suppress(subprocess.TimeoutExpired):
            proc.wait(timeout=4)
        with contextlib.suppress(ProcessLookupError):
            os.killpg(proc.pid, signal.SIGKILL)
        proc.wait(timeout=3)


def wait_for(proc, label, check, timeout=25):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            raise RuntimeError(f"{label} の前にプロセス終了（{proc.returncode}）")
        value = check()
        if value:
            return value
        time.sleep(0.2)
    raise TimeoutError(f"{label} を確認できませんでした。")


@contextlib.contextmanager
def virtual_desktop(home):
    # 外側の X11、Wayland、D-Bus、設定、鍵、ブラウザプロファイルを一切引き継がない。
    number = 1000 + secrets.randbelow(20000)
    name = f":{number}"
    auth = home / ".Xauthority"
    auth.touch(mode=0o600)
    bus = home / "bus"
    os.environ.clear()
    os.environ.update(
        HOME=str(home), PATH="/usr/bin:/bin", LANG="C.UTF-8", TMPDIR=str(home),
        XDG_RUNTIME_DIR=str(home), XAUTHORITY=str(auth), DISPLAY=name,
        DBUS_SESSION_BUS_ADDRESS=f"unix:path={bus}",
        GDK_BACKEND="x11", GSETTINGS_BACKEND="memory", LIBGL_ALWAYS_SOFTWARE="1",
        WEBKIT_DISABLE_DMABUF_RENDERER="1",
    )
    subprocess.run(
        ["xauth", "source", "-"], check=True, text=True, timeout=5,
        input=f"add {name} MIT-MAGIC-COOKIE-1 {secrets.token_hex(16)}\n",
    )
    lock = Path(f"/tmp/.X{number}-lock")
    sock = Path(f"/tmp/.X11-unix/X{number}")
    with running("Xvfb", name, "-nolisten", "tcp", "-auth", str(auth),
                 "-screen", "0", "2200x1280x24") as xserver:
        wait_for(xserver, "専用 Xvfb の起動", lambda: (
            sock.is_socket() and lock.is_file() and lock.read_text().strip() == str(xserver.pid)
        ), timeout=10)
        with running("dbus-daemon", "--session", "--nofork", "--nopidfile",
                     f"--address=unix:path={bus}") as daemon:
            wait_for(daemon, "専用 D-Bus の起動", bus.is_socket, timeout=10)
            # 入力はこの接続だけに送る。別の DISPLAY を検索・再接続しない。
            with contextlib.closing(display.Display(name)) as screen:
                yield screen


def window(screen, proc, title):
    pid_atom = screen.intern_atom("_NET_WM_PID")
    name_atom = screen.intern_atom("_NET_WM_NAME")

    def find():
        for win in screen.screen().root.query_tree().children:
            try:
                pid = win.get_full_property(pid_atom, X.AnyPropertyType)
                if not pid or pid.value[0] != proc.pid or win.get_attributes().map_state != X.IsViewable:
                    continue
                name = win.get_full_property(name_atom, X.AnyPropertyType)
                if name and name.value.decode("utf-8", "replace") == title:
                    return win
            except error.BadWindow:
                continue

    return wait_for(proc, f"「{title}」の表示", find)


def frame(win):
    # 固定した Xvfb の 24-bit TrueColor は BGRX の4バイト。画像はディスクに保存しない。
    size = win.get_geometry()
    image = win.get_image(0, 0, size.width, size.height, X.ZPixmap, 0xFFFFFF)
    return size.width, image.data


def submit_setup(screen, proc):
    win = window(screen, proc, "初回セットアップ")
    win.set_input_focus(X.RevertToParent, X.CurrentTime)

    def button():
        width, pixels = frame(win)
        # setup/index.html の完了ボタンの塗りを検出。フォント差で下端が切れたらスクロール。
        for color in ("f76c4a", "e05c3a"):
            for pad in ("00", "ff"):
                offset = pixels.find(bytes.fromhex(color + pad) * 90)
                if offset >= 0:
                    y, x = divmod(offset // 4, width)
                    return x + 45, y
        win.warp_pointer(40, 300)
        xtest.fake_input(screen, X.ButtonPress, 5)
        xtest.fake_input(screen, X.ButtonRelease, 5)
        screen.sync()

    x, y = wait_for(proc, "初回設定フォームの描画", button)
    win.warp_pointer(x, y)
    xtest.fake_input(screen, X.ButtonPress, 1)
    xtest.fake_input(screen, X.ButtonRelease, 1)
    screen.sync()


def port_free():
    with socket.socket() as probe:
        probe.settimeout(1)
        return probe.connect_ex((HOST, PORT)) != 0


def check_http(proc):
    def request(path):
        with contextlib.closing(http.client.HTTPConnection(HOST, PORT, timeout=2)) as client:
            client.request("GET", path)
            reply = client.getresponse()
            if reply.status != 200:
                raise RuntimeError(f"{path} の応答が HTTP {reply.status} です。")
            return reply.read()

    wait_for(proc, "HTTP の待受開始", lambda: not port_free())
    if not json.loads(request("/health-check")).get("message"):
        raise RuntimeError("ヘルスチェックの応答が不正です。")
    if json.loads(request("/app-init"))["app_title"] != TITLE:
        raise RuntimeError("設定されたアプリ名が一致しません。")
    if b'id="app"' not in request("/index"):
        raise RuntimeError("PC 用の画面を取得できませんでした。")


def test_account(config):
    # この試験の空の HOME で作成した管理者に限る。設定全体を子プロセスに渡さない。
    return {"username": config["admin_username"], "password": config["admin_passwotd"]}


def check_webkit_login(proc, config):
    # WebKitGTK 自身の Cookie 保持と再送を検査する。試験ごとにプロファイルを破棄する。
    if proc.poll() is not None:
        raise RuntimeError("認証試験の前に本体が終了しました。")
    subprocess.run(
        [sys.executable, str(WEBKIT_TEST)], check=True, timeout=50,
        input=json.dumps(test_account(config)), text=True,
    )


def check_auth_headers(config, secure):
    # 同一ポートでの -s と内蔵サーバーを比較する。認証情報はログに残さない。
    with contextlib.closing(http.client.HTTPConnection(HOST, PORT, timeout=10)) as client:
        client.request("POST", "/account/token", json.dumps(test_account(config)), {
            "Content-Type": "application/json", "Host": f"localhost:{PORT}",
            "Origin": f"http://localhost:{PORT}",
        })
        reply = client.getresponse()
        if reply.status != 200 or json.loads(reply.read()).get("success") is not True:
            raise RuntimeError(f"認証 API が失敗しました（HTTP {reply.status}）。")
        hsts = reply.getheader("Strict-Transport-Security")
        fields = reply.headers.get_all("Set-Cookie", [])
    expected_hsts = "max-age=31536000; includeSubDomains" if config["secure_cookie"] == "true" else None
    if hsts != expected_hsts:
        raise RuntimeError("HSTS が保存設定と一致しません。")
    paths = {"access_token": "/", "refresh_token": "/account/refresh"}
    for field in fields:
        parsed = SimpleCookie(field)
        if len(parsed) != 1:
            raise RuntimeError("認証 Cookie の形式が不正です。")
        name, cookie = parsed.popitem()
        if (cookie["path"] != paths.pop(name, None) or cookie["domain"]
                or not cookie["httponly"] or cookie["samesite"] != "Strict"
                or bool(cookie["secure"]) != secure):
            raise RuntimeError(f"認証 Cookie の属性が不正です（Secure の期待値 {secure}）。")
    if paths:
        raise RuntimeError("2種類の認証 Cookie が発行されませんでした。")
    print(f"認証 Cookie Secure={secure}、HSTS={bool(hsts)} OK", flush=True)


def close_window(screen, proc, win):
    # ウィンドウマネージャーの閉じる操作と同じ通知で正常終了を確認する。
    win.send_event(protocol.event.ClientMessage(
        window=win.id, client_type=screen.intern_atom("WM_PROTOCOLS"),
        data=(32, [screen.intern_atom("WM_DELETE_WINDOW"), X.CurrentTime, 0, 0, 0]),
    ))
    screen.flush()
    check_stop(proc)


def check_stop(proc):
    if proc.wait(timeout=15) != 0 or not port_free():
        raise RuntimeError("正常終了またはポートの解放に失敗しました。")


def check_picker(home, screen, proc, manager):
    def button():
        width, pixels = frame(manager)
        # PBF 選択は「取り込み条件」内の最初の右寄せボタン。枠線から位置を取得する。
        for hit in re.finditer(rb"(?:\xd1\xc2\xb8[\x00\xff]){85,170}", pixels):
            y, x = divmod(hit.start() // 4, width)
            if y > 250 and x > width * 0.65:
                return x + 45, y + 18

    def press(symbol, modifier=None):
        code = screen.keysym_to_keycode(symbol)
        if modifier:
            xtest.fake_input(screen, X.KeyPress, screen.keysym_to_keycode(modifier))
        xtest.fake_input(screen, X.KeyPress, code)
        if modifier == XK.XK_Control_L or symbol in (XK.XK_Return, XK.XK_Escape):
            # GTK が入力欄やダイアログを切り替えてからキーを解放する。
            screen.sync()
            time.sleep(0.15)
        xtest.fake_input(screen, X.KeyRelease, code)
        if modifier:
            xtest.fake_input(screen, X.KeyRelease, screen.keysym_to_keycode(modifier))
        screen.sync()
        time.sleep(0.06)

    def closed():
        try:
            return dialog.get_attributes().map_state != X.IsViewable
        except error.BadWindow:
            return True

    x, y = wait_for(proc, "PBF 選択ボタン", button, timeout=8)
    def input_row():
        # 入力欄のテキスト部分だけを比較し、ボタンのホバー表示は含めない。
        return manager.get_image(180, y - 10, x - 255, 20, X.ZPixmap, 0xFFFFFF).data

    blank = input_row()
    file = home / "map.pbf"
    file.touch(mode=0o600)
    for select in (True, False):
        manager.set_input_focus(X.RevertToParent, X.CurrentTime)
        manager.warp_pointer(x, y)
        xtest.fake_input(screen, X.ButtonPress, 1)
        xtest.fake_input(screen, X.ButtonRelease, 1)
        screen.sync()
        dialog = window(screen, proc, "OSM PBF")
        dialog.set_input_focus(X.RevertToParent, X.CurrentTime)
        screen.sync()
        time.sleep(0.5)
        if select:
            press(XK.XK_l, XK.XK_Control_L)
            time.sleep(0.3)
            press(XK.XK_a, XK.XK_Control_L)
            for ch in str(file):
                if ch == "_":
                    press(XK.XK_minus, XK.XK_Shift_L)
                else:
                    press(ord(ch))
            time.sleep(0.5)
            press(XK.XK_Return)
        else:
            press(XK.XK_Escape)
        wait_for(proc, "PBF ダイアログの終了", closed, timeout=6)
        time.sleep(0.5)
        if select:
            selected = wait_for(proc, "選択した PBF パスの反映", lambda: (
                row if (row := input_row()) != blank else None
            ), timeout=5)
        elif input_row() != selected:
            raise RuntimeError("取消時に PBF 入力欄が変わりました。")
    print("GTK ファイル選択・取消 OK", flush=True)


def smoke(binary, home, screen):
    root = home / ".geocode-web-single"
    settings = root / "geocode-web-single.env.json"
    database = root / "geocode-web.sqlite"
    if root.exists() or not port_free():
        raise RuntimeError("空の設定領域と未使用の TCP 3000 が必要です。")

    for first in (True, False):
        with running(binary) as proc:
            if first:
                submit_setup(screen, proc)
            main = window(screen, proc, TITLE)
            check_http(proc)
            config = json.loads(settings.read_bytes())
            if Path(config["sqlite_database_path"]) != database or not database.is_file():
                raise RuntimeError("一時 HOME の本体 DB が見つかりません。")
            if first:
                secret = config["secret_key"]
            elif not secret or secret != config["secret_key"]:
                raise RuntimeError("再起動時に設定が失われました。")
            if config["secure_cookie"] != "true":
                raise RuntimeError("設定 JSON の secure_cookie が既定値から変更されました。")
            check_webkit_login(proc, config)
            check_auth_headers(config, secure=False)
            close_window(screen, proc, main)
            print("初回設定・HTTP 応答 OK" if first else "通常再起動・設定保持 OK", flush=True)

    with running(binary, "local-tiles", "gui") as proc:
        manager = window(screen, proc, "GeoCode-Web ローカル地図管理")
        # タイトルだけで判定せず tile-manager/style.css のヘッダーと選択中のタブも確認する。
        def drawn():
            _, pixels = frame(manager)
            return pixels.count(b"\x18\x18\x18") > 4000 and pixels.count(b"\x28\x28\x28") > 500

        wait_for(proc, "管理画面の描画", drawn)
        if not port_free():
            raise RuntimeError("管理画面で HTTP サーバーが起動しています。")
        check_picker(home, screen, proc, manager)
        close_window(screen, proc, manager)
        print("管理画面の表示・HTTP 非起動 OK", flush=True)

    with running(binary, "-s", f"{HOST}:{PORT}") as proc:
        check_http(proc)
        config = json.loads(settings.read_bytes())
        if config["secure_cookie"] != "true":
            raise RuntimeError("サーバー単体起動時の secure_cookie が既定値と異なります。")
        check_auth_headers(config, secure=True)
        proc.send_signal(signal.SIGINT)
        check_stop(proc)
        print("サーバー単体起動・HTTP 応答・Ctrl+C 終了 OK", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    args = parser.parse_args()
    if os.geteuid() == 0:
        parser.error("一般ユーザーで実行してください。")
    executable = args.binary.resolve(strict=True)
    for sig in (signal.SIGTERM, signal.SIGHUP, signal.SIGALRM):
        signal.signal(sig, interrupted)
    signal.alarm(180)
    with tempfile.TemporaryDirectory(prefix="geocode-smoke-", dir="/tmp") as directory:
        home = Path(directory)
        os.chdir(home)
        try:
            with virtual_desktop(home) as screen:
                smoke(executable, home, screen)
        finally:
            os.chdir("/tmp")
            signal.alarm(0)
