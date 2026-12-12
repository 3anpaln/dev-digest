#!/usr/bin/env bash
set -euo pipefail
case_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
run_dir="${1:-.}"
mkdir -p -- "$run_dir"
cp -- "$case_dir/files/fixtures.ts" "$run_dir/fixtures.ts"
