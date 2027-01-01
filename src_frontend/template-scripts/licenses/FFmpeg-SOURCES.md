# GeoCode-Web の MOV 変換用 FFmpeg.wasm 対応ソース

対象は `@ffmpeg/core` 0.13.0 のシングルスレッド版（Asyncify、ES モジュール）です。
GeoCode-Web は npm パッケージの `dist/esm/ffmpeg-core.js` と
`dist/esm/ffmpeg-core.wasm` を、内容を変更せずに
`mov-ffmpeg-core-0.13.0.js` と `mov-ffmpeg-core-0.13.0.wasm` の名前で配布しています。
上流の [ffmpeg.wasm v0.13.0](https://github.com/ffmpegwasm/ffmpeg.wasm/tree/v0.13.0)
には FFmpeg 自体へのパッチやライブラリのビルド時の変更が含まれます。

- `SHA256SUMS` は配布したコア 2 ファイルの照合用です。
- `ffmpeg-sources.json` はコアの SHA-256、および各ソースのリビジョン、取得元、ファイル名、サイズ、SHA-256 を記録しています。
- `sources/` は上流のビルド手順、パッチ、ソースと依存ライブラリを収録したアーカイブです。
- `COPYING.GPLv2.txt` は GNU GPL 第 2 版の全文、`template-third-party-licenses.txt` は第三者の著作権表示、利用条件、免責等です。
- GeoCode-Web の変換処理とフロントエンドのビルド手順は同じ配布元の `/assets/geocode-frontend-sources.zip` にあります。

## 同梱したソースからコアをビルドする

Linux 上で GNU make、GNU tar、Python 3、Docker（BuildKit と Buildx）を用意します。
ZIP を新しいディレクトリに展開し、この README と同じ階層から次の手順を実行してください。
[上流の Dockerfile](https://github.com/ffmpegwasm/ffmpeg.wasm/blob/v0.13.0/Dockerfile)
が指定する Dockerfile フロントエンド、Emscripten SDK 6.0.10 のコンテナイメージ、
APT のビルドツール取得にはネットワーク接続または対応するキャッシュが必要です。
Emscripten のソースはランタイムの確認用にも収録しています。ビルドには指定の SDK イメージを使用します。

次の処理は全ソースを検証し、上流の Dockerfile のソース取得部分だけを同梱ファイルの展開に置き換えた
`Dockerfile.local` を作ります。元の Dockerfile はそのまま残ります。

```sh
set -eu
python3 - <<'PY'
from pathlib import Path
import hashlib, json, re, shutil, subprocess

manifest = json.loads(Path("ffmpeg-sources.json").read_text(encoding="utf-8"))
files = {}
for item in manifest["sources"]:
    path = Path("sources") / item["filename"]
    if path.stat().st_size != item["bytes"] or hashlib.sha256(path.read_bytes()).hexdigest() != item["sha256"]:
        raise SystemExit(f"Source verification failed: {path}")
    files[item["name"]] = path

work = Path("work")
work.mkdir()
subprocess.run(["tar", "-xzf", files["ffmpeg.wasm"], "-C", work, "--strip-components=1"], check=True)
recipe = (work / "Dockerfile").read_text(encoding="utf-8")

def unpack(name, destination):
    path = files[name]
    shutil.copyfile(path, work / path.name)
    return (f"COPY {path.name} /tmp/{path.name}\n"
            f"RUN mkdir -p {destination} && tar -xzf /tmp/{path.name} -C {destination} --strip-components=1")

for item in manifest["sources"]:
    name = item["name"]
    if name in ("ffmpeg.wasm", "emscripten", "dlg"):
        continue
    if name == "opus":
        remote = re.search(r"(?m)^ADD --checksum=.+\n +https:.+ /tmp/opus\.tar\.gz$", recipe)[0]
        shutil.copyfile(files[name], work / files[name].name)
        local = f"COPY {files[name].name} /tmp/opus.tar.gz"
    else:
        remote = f"ADD {item['upstream']} /src"
        local = unpack(name, "/src")
        if name == "freetype":
            local += "\n" + unpack("dlg", "/src/subprojects/dlg")
    if recipe.count(remote) != 1:
        raise SystemExit(f"Unexpected Dockerfile input: {name}")
    recipe = recipe.replace(remote, local)
if re.search(r"(?m)^ADD ", recipe):
    raise SystemExit("Unresolved Dockerfile input")
(work / "Dockerfile.local").write_text(recipe, encoding="utf-8")
PY

cd work
make prd EXTRA_ARGS="-f Dockerfile.local"
```

[上流の CI](https://github.com/ffmpegwasm/ffmpeg.wasm/blob/v0.13.0/.github/workflows/CI.yml)
と同じ `make prd` は `FFMPEG_ST=yes`、`-O3 -msimd128`、`-fexceptions` で通常のシングルスレッド版を作成します。
上流の Git サーバー等から依存ソースを直接取得する場合は、`work` 内で引数なしの `make prd` を実行できます。
ビルド設定は `Makefile`、`Dockerfile`、`build/`、FFmpeg への変更は `patches/ffmpeg/`、
JavaScript と C の連携処理は `src/bind/`、スレッドの実装は `src/green/` にあります。
`build/x264.sh` 等がビルド時に行うソース変更も実行されます。

生成物は `work/packages/core/dist/esm/ffmpeg-core.js` と `work/packages/core/dist/esm/ffmpeg-core.wasm` です。
差し替える際はこの 2 ファイルを同じビルドから取り、配布名に合わせます。
配布されたファイルの検証には、両方の配布ファイルと `SHA256SUMS` を同じディレクトリに置き、
そこで `sha256sum -c SHA256SUMS` を実行します。ビルド環境などによって再ビルド結果のバイト列は異なる場合があります。

JavaScript ラッパーを個別にビルドする場合は、Node.js 22 以上と上流の
`package.json` が指定する pnpm を用意し、`work` で `pnpm install --frozen-lockfile`、
`pnpm --filter @ffmpeg/ffmpeg build` の順で実行します。こちらは npm 依存パッケージを取得します。
ワーカーを含む ES モジュールの出力先は `packages/ffmpeg/dist/esm/` です。

## ライセンスと著作権表示

`@ffmpeg/core` には FFmpeg と libx264 が含まれ、`--enable-gpl` でビルドされています。
[上流の区分](https://ffmpegwasm.netlify.app/docs/faq/#what-is-the-license-of-ffmpegwasm)
に従い、コアは GNU GPL 第 2 版またはそれ以降の版（GPL-2.0-or-later）で再配布・改変できます。
本ソフトウェアは適用法令で認められる範囲で無保証です。詳細は `COPYING.GPLv2.txt` を参照してください。

下表のパスは各ソースアーカイブの最上位ディレクトリからの相対パスです。
個々のソースの著作権者と追加の条件は、各ファイルの先頭、`AUTHORS`、各サブディレクトリのライセンス表示も参照してください。

| ソース | 主なライセンスと収録箇所 |
| --- | --- |
| ffmpeg.wasm | `packages/core/package.json` にコアの GPL-2.0-or-later を明記。Jerome Wu の JavaScript ラッパー・型定義は MIT（`LICENSE`、`packages/ffmpeg/`、`packages/types/`） |
| FFmpeg 9.0.2 | この構成では GPL-2.0-or-later（`LICENSE.md`、`COPYING.GPLv2`）。Independent JPEG Group 由来の箇所は `libavcodec/jfdctfst.c`、`jfdctint_template.c`、`jrevdct.c` |
| x264 | GPL-2.0-or-later（`COPYING`、`x264.h`、`AUTHORS`） |
| x265 | GPL-2.0-or-later（`COPYING`、`source/x265.h`）。上流のビルド工程に含まれ、リンクされるのはマルチスレッド版のみ |
| libvpx、libwebp | BSD 3 条項（それぞれ `LICENSE`、`COPYING`）。両方の `PATENTS` も参照 |
| LAME | GNU Library GPL 第 2 版以降（`COPYING`、`LICENSE`、`libmp3lame/lame.c`） |
| Ogg、Theora、Opus、Vorbis | BSD 3 条項（各 `COPYING`）。Theora の `LICENSE`、Opus の `COPYING` に特許に関する記載あり |
| zlib | zlib ライセンス（`LICENSE`） |
| FreeType | GPL-2.0-or-later の選択肢を使用（`LICENSE.TXT`、`docs/GPLv2.TXT`） |
| dlg | Boost Software License 1.0（`LICENSE`）。FreeType のビルドで使う `subprojects/dlg` のソース |
| FriBidi | LGPL-2.1-or-later（`COPYING`、`lib/fribidi.h`） |
| HarfBuzz | Old MIT（`COPYING`）。`src/ms-use/COPYING` に別途 MIT 表示あり |
| libass | ISC（`COPYING`） |
| zimg | WTFPL 第 2 版（`COPYING`） |
| dav1d | BSD 2 条項（`COPYING`） |
| Emscripten | MIT または University of Illinois/NCSA（`LICENSE`）。musl は `system/lib/libc/musl/COPYRIGHT`、LLVM 系ランタイムは `system/lib/` 以下の各 `LICENSE.TXT` を参照 |

再配布時は適用される著作権表示、許諾条件、無保証の表示を保持してください。
ダウンロードでコアを配布する場合は、配布した版をビルドできるソースと手順も同じ場所から同等の条件で取得できるようにしてください。
改変した場合は変更内容・変更日を明記し、対応ソースにも反映してください。
コーデックの特許に関する扱いは著作権ライセンスと別に確認してください（[FFmpeg の説明](https://ffmpeg.org/legal.html)）。
