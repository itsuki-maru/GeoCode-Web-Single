"""ubuntu-desktop-smoke.py 専用。試験用アカウントを標準入力から受け取る。"""

import json
import sys
import time

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import GLib, Gtk, WebKit2


ORIGIN = "http://localhost:3000"

# フロントの自動更新やリダイレクトに左右されないよう、同一オリジンの
# /health-check から通常の fetch を使う。Cookie は読み取りも手動設定もしない。
API_LOGIN = """
    const statuses = [];
    async function request(path, method = "GET", body) {
        const response = await fetch(path, {
            method, credentials: "include", cache: "no-store", redirect: "error",
            headers: body ? {"Content-Type": "application/json"} : {},
            body: JSON.stringify(body),
        });
        statuses.push(response.status);
        return response;
    }
    const login = await request("/account/token", "POST", account);
    if (login.ok) {
        const result = await login.json();
        if (result.success !== true || result.totp_required !== false) throw Error();
        await request("/external-site-url");
        await request("/account/auth");
        await request("/account/refresh", "POST");
        await request("/account/auth");
        await request("/account/token/disable", "POST");
        await request("/account/auth");
        await request("/account/refresh", "POST");
    }
    return statuses.join(",");
"""

# 同じ WebView で本体のログインフォームを操作し、保護された地図画面に遷移する。
FORM_LOGIN = """
    async function waitFor(selector) {
        for (let i = 0; i < 150; ++i) {
            const node = document.querySelector(selector);
            if (node) return node;
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        throw Error();
    }
    for (const name of ["username", "password"]) {
        const input = await waitFor(".login #" + name);
        input.value = account[name];
        input.dispatchEvent(new Event("input", {bubbles: true}));
    }
    document.querySelector('.login button[type="submit"]').click();
    await waitFor(".map-contents");
    return String((await fetch("/account/auth", {cache: "no-store"})).status);
"""


def wait_for(ready, label, timeout):
    context = GLib.MainContext.default()
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        context.iteration(False)
        if ready():
            return
        time.sleep(0.005)
    raise TimeoutError(f"{label} が完了しませんでした。")


def check(view, path, account, script, expected):
    view.load_uri(ORIGIN + path)
    wait_for(lambda: not view.is_loading(), f"{path} 読み込み", 8)
    # 設定された接続先以外へテスト用の認証情報を送らない。
    source = (
        "(async (account) => { if (location.origin !== " + json.dumps(ORIGIN) + ") throw Error();"
        + script + "})(" + json.dumps(account) + ")"
        + ".then(value => document.title = 'probe:' + value,"
        + "      () => document.title = 'probe:error'); void 0;"
    )
    view.evaluate_javascript(source, -1, None, None, None, None, None)
    wait_for(lambda: (view.get_title() or "").startswith("probe:"), f"{path} 認証", 15)
    result = view.get_title().removeprefix("probe:")
    if not all(value.isdigit() and len(value) == 3 for value in result.split(",")):
        raise RuntimeError(f"{path} の WebKitGTK 認証試験に失敗しました。")
    print(f"WebKitGTK {path} HTTP {result}", flush=True)
    if result != expected:
        raise RuntimeError(f"{path} の HTTP ステータスが期待値 {expected} と異なります。")


if __name__ == "__main__":
    account = json.load(sys.stdin)
    context = WebKit2.WebContext.new_ephemeral()
    view = WebKit2.WebView.new_with_context(context)
    window = Gtk.Window()
    window.set_default_size(1200, 800)
    window.add(view)
    window.show_all()
    try:
        check(view, "/health-check", account, API_LOGIN, "200,200,200,200,200,200,401,401")
        check(view, "/index", account, FORM_LOGIN, "200")
    finally:
        window.destroy()
