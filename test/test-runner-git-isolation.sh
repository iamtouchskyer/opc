#!/bin/bash
set -euo pipefail

test_dir="$(cd "$(dirname "$0")" && pwd)"
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT

git init -q "$scratch/hook-repo"
mkdir "$scratch/suites"
cp "$test_dir/run-all.sh" "$scratch/suites/run-all.sh"
cat > "$scratch/suites/test-fixture.sh" <<'SH'
#!/bin/bash
set -euo pipefail
test -z "${GIT_DIR+x}${GIT_WORK_TREE+x}${GIT_INDEX_FILE+x}"
fixture="$(cd "$(dirname "$0")" && pwd -P)/fixture"
git init -q "$fixture"
test "$(git -C "$fixture" rev-parse --absolute-git-dir)" = "$fixture/.git"
SH

GIT_DIR="$scratch/hook-repo/.git" \
GIT_WORK_TREE="$scratch/hook-repo" \
GIT_INDEX_FILE="$scratch/hook-index" \
  bash "$scratch/suites/run-all.sh"
