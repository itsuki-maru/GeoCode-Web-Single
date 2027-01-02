#!/usr/bin/env bash
# Cargo のビルド直後と、.deb を導入した後で同じ実ファイル検査を行う。
set -euo pipefail

if [[ $# != 1 || ! -f "$1" || ! -x "$1" ]]; then
    echo '使い方: bash scripts/verify-ubuntu-binary.sh 実行ファイル' >&2
    exit 2
fi
GEOCODE_TEST_CLI_EXE="$(realpath -e -- "$1")"
export GEOCODE_TEST_CLI_EXE
cd "$(dirname "${BASH_SOURCE[0]}")/.."

"$GEOCODE_TEST_CLI_EXE" local-tiles build-info --json | python3 -c '
import json, sys
info = json.load(sys.stdin)
execution = info["execution"]
print(json.dumps(execution, ensure_ascii=False))
if execution["target"] != "x86_64-unknown-linux-gnu":
    sys.exit("検査する実行ファイルのターゲットが異なります")
if not all(flag is True for flag in (
    execution["verified"], execution["standard"]["verified"], execution["osm"]["verified"],
    info["standard_generation_verified"], info["osm_generation_verified"],
)):
    sys.exit("描画・取り込みの実行構成が未認定です")
'

run_cli_test() {
    local suite="$1" name="$2" output
    shift 2
    if ! output="$(cargo test --locked -j 2 --test "$suite" "$name" -- --exact "$@" --test-threads=1)"; then
        printf '%s\n' "$output" >&2
        return 1
    fi
    printf '%s\n' "$output"
    # --exact はテスト名が変わって対象0件でも成功するため、実行件数を照合する。
    if [[ "$output" != *"test result: ok. 1 passed;"* ]]; then
        echo "配布物試験が1件実行されませんでした: $name" >&2
        return 1
    fi
}

run_cli_test local_tile_cli use_only_temporary_configuration_for_binary_import_and_return_json_and_exit_codes
run_cli_test local_tile_standard_exe generate_terrain_register_backgrounds_and_resume_with_the_selected_distribution_binary --ignored
run_cli_test local_tile_standard_exe import_the_new_format_and_render_with_another_configuration_after_removing_sources --ignored
# 旧版を用意しない場合も、Windows 旧版で固定した ID・画素と再開結果を比較する。
export GEOCODE_TEST_BASELINE_EXE="${GEOCODE_TEST_BASELINE_EXE:-$GEOCODE_TEST_CLI_EXE}"
run_cli_test local_tile_standard_exe preserve_local_map_across_binary_upgrade --ignored

export GEOCODE_TILE_MANAGER_TEST_EXE="$GEOCODE_TEST_CLI_EXE"
run_cli_test tile_manager routing_worker_reconnects_and_publishes_only_complete_generations
run_cli_test tile_manager complete_independent_worker_jobs_after_dropping_the_manager_and_support_reconnect_cancel_and_resume --ignored
