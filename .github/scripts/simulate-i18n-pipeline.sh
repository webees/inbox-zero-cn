#!/usr/bin/env bash
# 汉化流水线的离线仿真：在临时仓库里反复跑「上游更新 → 同步合并 → 机械扫描 →
# 账本排队 → 翻译 → 记账 → 收尾压缩」，逐轮断言下面这些不变量：
#
#   1. 未被上游改动过的文件，合并后仍是中文（上游更新不会把已有翻译整体冲掉）
#   2. 入队文件只包含上游这一轮改过的文件（不会重复翻译已完成的文件）
#   3. 翻译后机械扫描不再命中英文（该轮确实翻干净了）
#   4. 压缩后快照恰好领先上游 1 个提交、落后 0 个（单提交不变量）
#   5. 每 9 轮注入一次「pre-commit 失败 → stash 跳过本批」，被跳过的文件必须在
#      下一轮重新入队（改动不会因为提交失败而永久丢失）
#   6. 批次推送被拒时，`merge-remote.sh` 合并远端后能推上去且双方改动都在
#   7. 远端在压缩前已被别人推进时，守卫判定放弃压缩（不强推覆盖）
#   8. fetch 之后远端又被推进时，`--force-with-lease` 拒绝推送（远端内容不被覆盖）
#   9. 上游更新/删除 gitlink、删除普通路径时都能正常收敛
#  10. 上游对普通文件的结构性改动完整落地，工作流文件仍保持本仓库受保护版本
#  11. 未检出的 gitlink 不会阻断普通文件暂存
#
# 覆盖范围说明：本脚本复刻的是「同步/扫描/记账/压缩」这段数据与 Git 逻辑，
# 不含 Codex 调用、测试步骤与 GHCR 触发；那些靠工作流自身的步骤条件与 CI 结果验证。
#
# 用法：
#   bash .github/scripts/simulate-i18n-pipeline.sh [仓库路径] [轮数]
# 默认仓库路径为当前目录、轮数 100。

set -uo pipefail

SRC="${1:-$(pwd)}"
SRC="$(cd "$SRC" && pwd)"
ROUNDS="${2:-100}"
WORK="$(mktemp -d)"
UP="$WORK/upstream"
FORK="$WORK/fork"

# AST 结构比对必须固定使用同一份 TypeScript；离线仿真直接从工作树里取依赖。
TS_PATH="${I18N_TYPESCRIPT_PATH:-$SRC/apps/web/node_modules/typescript}"
if [ ! -d "$TS_PATH" ]; then
  TS_PATH="$SRC/node_modules/typescript"
fi
if [ -d "$TS_PATH" ]; then
  export I18N_TYPESCRIPT_PATH="$TS_PATH"
fi

fail=0
declare -a problems=()
# 上一轮「pre-commit 失败被 stash 掉」的文件，下一轮必须重新入队（不能永久丢失）
declare -a stash_pending=()

problem() {
  problems+=("$1")
  fail=$((fail + 1))
  printf '  !! %s\n' "$1"
}

install_sync_tools() {
  local target="$1"
  mkdir -p "$target/.github/scripts/lib"
  cp "$SRC/.github/scripts/sync-upstream-tree.mjs" \
    "$SRC/.github/scripts/sync-test-translations.mjs" \
    "$target/.github/scripts/"
  cp "$SRC/.github/scripts/lib/i18n-ast.mjs" "$target/.github/scripts/lib/"
}

assert_merge_remote_resolution() {
  local root="$WORK/merge-remote"
  local remote="$root/remote.git"
  local work="$root/work"
  local other="$root/other"
  local gitlink="marketing"
  local base_sha="1111111111111111111111111111111111111111"
  local local_sha="2222222222222222222222222222222222222222"
  local remote_sha="3333333333333333333333333333333333333333"
  local base_commit remote_workflow head_before ff_tip actual_entry

  mkdir -p "$root"
  git init -q --bare "$remote"
  git --git-dir="$remote" symbolic-ref HEAD refs/heads/main
  git init -q "$work"
  git -C "$work" symbolic-ref HEAD refs/heads/main
  git -C "$work" remote add origin "$remote"
  git -C "$work" config user.email local@example.com
  git -C "$work" config user.name local
  mkdir -p "$work/.github/scripts" "$work/.github/workflows"
  cp "$SRC/.github/scripts/merge-remote.sh" "$work/.github/scripts/"
  cp "$SRC/.github/scripts/protect-workflows.sh" "$work/.github/scripts/"
  cp "$SRC/.github/scripts/stage-worktree.sh" "$work/.github/scripts/"
  printf 'base\r\n' > "$work/conflict.txt"
  printf 'local workflow\r\n' > "$work/.github/workflows/ci.yml"
  git -C "$work" add -A
  git -C "$work" update-index --add --cacheinfo "160000,${base_sha},${gitlink}"
  git -C "$work" commit -qm base
  base_commit="$(git -C "$work" rev-parse HEAD)"
  git -C "$work" push -q -u origin main

  git clone -q "$remote" "$other" 2>/dev/null || true
  git -C "$other" config user.email remote@example.com
  git -C "$other" config user.name remote

  # 本地批次：修改同一文本文件并推进本地 gitlink。
  printf 'local\r\n' > "$work/conflict.txt"
  git -C "$work" add conflict.txt
  git -C "$work" update-index --add --cacheinfo "160000,${local_sha},${gitlink}"
  git -C "$work" commit -qm local-batch

  # 远端并发：同文件冲突、更新 gitlink、修改/新增工作流，并带入无冲突文件。
  printf 'remote\r\n' > "$other/conflict.txt"
  printf 'remote workflow\r\n' > "$other/.github/workflows/ci.yml"
  printf 'remote workflow added\r\n' > "$other/.github/workflows/new.yml"
  printf 'remote only\r\n' > "$other/remote-only.txt"
  git -C "$other" add -A
  git -C "$other" update-index --add --cacheinfo "160000,${remote_sha},${gitlink}"
  git -C "$other" commit -qm remote-batch
  remote_workflow="$(git -C "$other" show HEAD:.github/workflows/ci.yml)"
  git -C "$other" push -q origin main

  if git -C "$work" push -q origin main 2>/dev/null; then
    problem "远端合并验证：第一次推送竟然成功了，说明用例没有真的制造分叉"
    return 1
  fi
  if ! (cd "$work" && RUNNER_TEMP="$root" bash "$SRC/.github/scripts/merge-remote.sh" main >/dev/null); then
    problem "远端合并验证：merge-remote.sh 执行失败"
    return 1
  fi

  if [ "$(git -C "$work" show HEAD:conflict.txt | tr -d '\r')" != "local" ]; then
    problem "远端合并验证：文本冲突没有保留本地批次改动"
    return 1
  fi
  actual_entry="$(git -C "$work" ls-files --stage -- "$gitlink")"
  if [[ "$actual_entry" != "160000 ${remote_sha} 0"$'\t'"${gitlink}" ]]; then
    problem "远端合并验证：gitlink 冲突没有采用远端指针（实际：${actual_entry:-<缺失>}）"
    return 1
  fi
  if [ "$(git -C "$work" show HEAD:.github/workflows/ci.yml)" != "$remote_workflow" ] ||
    ! git -C "$work" cat-file -e HEAD:.github/workflows/new.yml 2>/dev/null; then
    problem "远端合并验证：没有保留远端合并进来的受保护工作流"
    return 1
  fi
  git -C "$work" cat-file -e HEAD:remote-only.txt 2>/dev/null ||
    problem "远端合并验证：无冲突的远端文件没有合并进来"
  if [ -n "$(git -C "$work" status --porcelain)" ]; then
    problem "远端合并验证：合并后工作树不干净"
    return 1
  fi
  git -C "$work" push -q origin main || problem "远端合并验证：合并后仍无法推送"

  printf 'stale workflow edit\n' >> "$work/.github/workflows/ci.yml"
  if ! (cd "$work" && WORKFLOW_PROTECT_REF="$base_commit" bash .github/scripts/protect-workflows.sh "$base_commit" >/dev/null); then
    problem "远端合并验证：旧快照保护调用执行失败"
    return 1
  fi
  if [ "$(git -C "$work" show HEAD:.github/workflows/ci.yml)" != "$remote_workflow" ] ||
    [ -n "$(git -C "$work" status --porcelain -- .github/workflows)" ]; then
    problem "远端合并验证：旧快照把已合并的新工作流回退了"
    return 1
  fi

  head_before="$(git -C "$work" rev-parse HEAD)"
  if ! (cd "$work" && RUNNER_TEMP="$root" bash "$SRC/.github/scripts/merge-remote.sh" main >/dev/null); then
    problem "远端合并验证：已包含远端时执行失败"
    return 1
  fi
  [ "$(git -C "$work" rev-parse HEAD)" = "$head_before" ] ||
    problem "远端合并验证：已包含远端时仍创建了多余提交"

  git -C "$other" pull -q --ff-only origin main
  printf 'fast forward\r\n' > "$other/ff.txt"
  git -C "$other" add ff.txt
  git -C "$other" commit -qm fast-forward
  git -C "$other" push -q origin main
  ff_tip="$(git -C "$other" rev-parse HEAD)"
  if ! (cd "$work" && RUNNER_TEMP="$root" bash "$SRC/.github/scripts/merge-remote.sh" main >/dev/null); then
    problem "远端合并验证：快进合并执行失败"
    return 1
  fi
  [ "$(git -C "$work" rev-parse HEAD)" = "$ff_tip" ] ||
    problem "远端合并验证：快进后 HEAD 没有指向远端提交"
  printf '  ✓ merge-remote 覆盖文本/gitlink 冲突、工作流保护、已包含与快进\n'
}

assert_sync_conflict_resolution() {
  local repo="$WORK/sync-conflicts"
  local gitlink="marketing"
  local deleted="removed.tsx"
  local local_sha="1111111111111111111111111111111111111111"
  local upstream_sha="2222222222222222222222222222222222222222"
  local upstream_commit upstream_delete_commit actual_entry
  local local_workflow staged

  mkdir -p "$repo/$gitlink"
  mkdir -p "$repo/.github/scripts" "$repo/.github/workflows" "$repo/src"
  cd "$repo" || return 1
  git init -q .
  git symbolic-ref HEAD refs/heads/main
  git config user.email sync@example.com
  git config user.name sync
  cp "$SRC/.github/scripts/protect-workflows.sh" .github/scripts/
  cp "$SRC/.github/scripts/stage-worktree.sh" .github/scripts/
  install_sync_tools "$repo"
  printf 'base\n' > "$gitlink/page.tsx"
  printf 'base\n' > "$deleted"
  printf 'export function Structure() {\n  return <div>旧结构</div>;\n}\n' > src/structure.tsx
  printf 'export const untouched = "保留中文";\n' > src/unmodified.tsx
  printf 'local workflow\n' > .github/workflows/ci.yml
  git add -A
  git commit -qm base
  local_workflow="$(git show HEAD:.github/workflows/ci.yml)"
  git branch upstream

  # 本地：gitlink 指向一个父仓库没有的提交；删除路径被本地修改。
  printf 'local change\n' > "$deleted"
  printf 'export function Structure() {\n  return <div>本地结构</div>;\n}\n' > src/structure.tsx
  git add -A
  # git add -A 会清除未检出子模块的索引项，因此必须先暂存普通文件，最后写入 gitlink。
  git rm -r -q -f -- "$gitlink"
  git update-index --add --cacheinfo "160000,${local_sha},${gitlink}"
  git commit -qm local-changes

  # 上游：更新 gitlink 指针、替换普通文件结构、修改工作流，同时真正删除一条路径。
  git switch -q upstream
  git rm -q -- "$deleted"
  printf 'import { useTeamNav } from "./team";\n\nexport const TEAM_HREF = "/team";\n\nexport function Structure() {\n  const team = useTeamNav();\n  return <div>上游结构 {team}</div>;\n}\n' > src/structure.tsx
  printf 'upstream workflow\n' > .github/workflows/ci.yml
  git add -A
  git rm -r -q -f -- "$gitlink"
  git update-index --add --cacheinfo "160000,${upstream_sha},${gitlink}"
  git commit -qm upstream-changes
  upstream_commit="$(git rev-parse HEAD)"
  git switch -q main

  if ! RUNNER_TEMP="$WORK" bash "$SRC/.github/scripts/merge-upstream.sh" "$upstream_commit" >/dev/null; then
    problem "同步冲突验证：合并脚本执行失败"
    return 1
  fi

  actual_entry="$(git ls-files --stage -- "$gitlink")"
  if [[ "$actual_entry" != "160000 ${upstream_sha} 0"$'\t'"${gitlink}" ]]; then
    problem "同步冲突验证：gitlink 没有采用上游指针（实际：${actual_entry:-<缺失>}）"
    return 1
  fi
  if [ -e "$deleted" ] || [ -n "$(git ls-files -- "$deleted")" ]; then
    problem "同步冲突验证：上游删除的路径仍残留"
    return 1
  fi
  if [ -n "$(git status --porcelain)" ]; then
    problem "同步冲突验证：合并后工作树不干净"
    return 1
  fi
  if ! git diff --quiet "$upstream_commit" -- src/structure.tsx; then
    problem "同步冲突验证：普通文件没有完整采用上游结构"
    return 1
  fi
  if ! grep -q '保留中文' src/unmodified.tsx; then
    problem "同步冲突验证：上游未改动的中文文件被覆盖"
    return 1
  fi
  if [ "$(git show HEAD:.github/workflows/ci.yml)" != "$local_workflow" ]; then
    problem "同步冲突验证：工作流文件没有恢复为本地受保护版本"
    return 1
  fi

  # 未检出的 gitlink 不能被 `git add -A` 扫到；已跟踪的普通文件改动仍应正常暂存。
  printf 'stage me\n' >> src/unmodified.tsx
  if ! bash "$SRC/.github/scripts/stage-worktree.sh"; then
    problem "同步冲突验证：stage-worktree.sh 在未检出的 gitlink 上执行失败"
    return 1
  fi
  staged="$(git diff --cached --name-only)"
  if [ "$staged" != "src/unmodified.tsx" ]; then
    problem "同步冲突验证：stage-worktree.sh 暂存了非预期路径（${staged:-<空>}）"
    return 1
  fi
  git commit -qm stage-check

  # 上游删除 gitlink 时，索引必须收敛，不能留下旧指针。
  git switch -q upstream
  git rm -r -q -f -- "$gitlink"
  git commit -qm upstream-removes-gitlink
  upstream_delete_commit="$(git rev-parse HEAD)"
  git switch -q main
  if ! RUNNER_TEMP="$WORK" bash "$SRC/.github/scripts/merge-upstream.sh" "$upstream_delete_commit" >/dev/null; then
    problem "同步冲突验证：删除 gitlink 的同步脚本执行失败"
    return 1
  fi
  if git ls-files --error-unmatch "$gitlink" >/dev/null 2>&1; then
    problem "同步冲突验证：上游删除的 gitlink 仍残留在索引"
    return 1
  fi
  printf '  ✓ gitlink 更新/删除、普通文件结构、工作流保护与暂存排除都能收敛\n'
}

assert_sync_tree_convergence() {
  local repo="$WORK/sync-tree"
  local base_commit upstream_u2 upstream_u3 local_workflow local_script
  local tracked_mode actual_entry staged_paths

  mkdir -p "$repo/src" "$repo/.github/scripts" "$repo/.github/workflows"
  cd "$repo" || return 1
  git init -q .
  git symbolic-ref HEAD refs/heads/main
  git config user.email sync@example.com
  git config user.name sync
  git config core.fileMode true
  cp "$SRC/.github/scripts/protect-workflows.sh" .github/scripts/
  cp "$SRC/.github/scripts/stage-worktree.sh" .github/scripts/
  install_sync_tools "$repo"

  printf 'export function Old() {\n  return <p>Legacy copy</p>;\n}\n' > src/old.tsx
  printf 'export function Keep() {\n  return <button>Save</button>;\n}\n' > src/keep.tsx
  printf 'export function Drift() {\n  return <div>Stable</div>;\n}\n' > src/drift.tsx
  printf 'export function Keys(props) {\n  const labels = { "title": "Save" };\n  return <div data-title={labels.title}>{labels["title"]}{props.title}</div>;\n}\n' > src/keys.tsx
  printf 'export const kept = "Keep";\nexport const removed = "Removed";\n' > src/exports.tsx
  printf 'export const live = "live";\n' > src/live.tsx
  printf 'export const mode = 1;\n' > src/mode.tsx
  printf 'regular before\n' > src/link-target
  printf 'regular before\n' > src/type-switch
  printf 'export const removedEarly = true;\n' > src/removed-early.tsx
  printf '# Guide\n\nBase docs.\n' > docs.md
  printf '# 依赖锁\nlockfileVersion: v1\n' > pnpm-lock.yaml
  printf 'workflow base\n' > .github/workflows/ci.yml
  printf 'script base\n' > .github/scripts/local.sh
  git add -A
  git update-index --add --cacheinfo "160000,4444444444444444444444444444444444444444,src/cache.orig"
  mkdir -p src/cache.orig
  git commit -qm base
  base_commit="$(git rev-parse HEAD)"
  git branch upstream

  # 上游 U1 早已完成旧文件改写、删除、类型转换；之后只改 live.tsx。
  git switch -q upstream
  printf 'export function Old() {\n  return <p>New upstream copy</p>;\n}\n' > src/old.tsx
  git rm -q -- src/removed-early.tsx
  rm -f src/link-target
  ln -s old.tsx src/link-target
  git rm -q -- src/type-switch
  git update-index --add --cacheinfo "160000,3333333333333333333333333333333333333333,src/type-switch"
  chmod +x src/mode.tsx
  printf 'export const added = true;\n' > src/added.tsx
  printf '# 依赖锁\nlockfileVersion: v2\n' > pnpm-lock.yaml
  printf 'workflow upstream\n' > .github/workflows/ci.yml
  printf 'script upstream\n' > .github/scripts/local.sh
  git add -A
  git rm -q --cached -- src/type-switch 2>/dev/null || true
  git update-index --add --cacheinfo "160000,3333333333333333333333333333333333333333,src/type-switch"
  git update-index --add --cacheinfo "160000,4444444444444444444444444444444444444444,src/cache.orig"
  mkdir -p src/cache.orig
  git commit -qm upstream-u1

  # 本地快照以上游 U1 为父提交，却保留了旧版本残留、译文、结构漂移和临时文件。
  git switch -q main
  git merge -q --ff-only upstream
  git show "$base_commit:src/old.tsx" > src/old.tsx
  git show "$base_commit:src/removed-early.tsx" > src/removed-early.tsx
  rm -f src/added.tsx
  printf 'export function Keep() {\n  return <button>保存</button>;\n}\n' > src/keep.tsx
  printf 'export function Drift() {\n  const label = "漂移";\n  return <section>{label}</section>;\n}\n' > src/drift.tsx
  printf 'export function Keys(props) {\n  const labels = { "标题": "保存" };\n  return <div data-title={labels.标题}>{labels["标题"]}{props.标题}</div>;\n}\n' > src/keys.tsx
  printf 'export const kept = "保留";\n' > src/exports.tsx
  printf '# 指南\n\n本地译文。\n' > docs.md
  git show "$base_commit:pnpm-lock.yaml" > pnpm-lock.yaml
  chmod 644 src/mode.tsx
  rm -f src/link-target
  printf 'regular stale\n' > src/link-target
  rmdir src/type-switch 2>/dev/null || rm -rf src/type-switch
  printf 'regular stale\n' > src/type-switch
  printf 'workflow local\n' > .github/workflows/ci.yml
  printf 'script local\n' > .github/scripts/local.sh
  printf 'tracked diag\n' > src/.diag.ts
  printf 'tracked orig\n' > src/old.tsx.orig
  git add -A
  git update-index --add --cacheinfo "160000,4444444444444444444444444444444444444444,src/cache.orig"
  mkdir -p src/cache.orig
  git commit -qm stale-localized-snapshot
  local_workflow="$(git show HEAD:.github/workflows/ci.yml)"
  local_script="$(git show HEAD:.github/scripts/local.sh)"

  git switch -q upstream
  printf 'export const live = "live-v2";\n' > src/live.tsx
  git add -A
  git update-index --add --cacheinfo "160000,4444444444444444444444444444444444444444,src/cache.orig"
  mkdir -p src/cache.orig
  git commit -qm upstream-u2
  upstream_u2="$(git rev-parse HEAD)"
  git switch -q main

  if ! RUNNER_TEMP="$WORK" bash "$SRC/.github/scripts/merge-upstream.sh" "$upstream_u2" >/dev/null; then
    problem "完整树同步验证：merge-upstream.sh 执行失败"
    return 1
  fi

  if [ -n "$(git status --porcelain)" ]; then
    problem "完整树同步验证：合并后工作树不干净"
    return 1
  fi
  if ! git diff --quiet "$upstream_u2" -- src/old.tsx src/added.tsx src/live.tsx; then
    problem "完整树同步验证：旧漂移、上游新增或本轮改动没有收敛到上游版本"
    return 1
  fi
  if [ -e src/removed-early.tsx ] || [ -n "$(git ls-files -- src/removed-early.tsx)" ]; then
    problem "完整树同步验证：上游早已删除的旧文件仍然残留"
    return 1
  fi
  if [ -e src/.diag.ts ] || [ -e src/old.tsx.orig ] || [ -n "$(git ls-files -- src/.diag.ts src/old.tsx.orig)" ]; then
    problem "完整树同步验证：历史临时文件仍然残留"
    return 1
  fi
  if ! grep -q '保存' src/keep.tsx; then
    problem "完整树同步验证：结构一致的本地译文被覆盖"
    return 1
  fi
  if ! grep -q '本地译文' docs.md; then
    problem "完整树同步验证：非代码文件的合法译文被覆盖"
    return 1
  fi
  if grep -q '漂移' src/drift.tsx || ! grep -q 'Stable' src/drift.tsx; then
    problem "完整树同步验证：结构漂移的本地代码没有恢复上游版本"
    return 1
  fi
  if grep -q '标题' src/keys.tsx || ! grep -q '"title"' src/keys.tsx || ! grep -q 'labels.title' src/keys.tsx; then
    problem "完整树同步验证：被翻译的对象键或属性访问没有恢复成上游英文"
    return 1
  fi
  if ! grep -q 'export const removed' src/exports.tsx; then
    problem "完整树同步验证：本地缺失的导出没有随上游完整恢复"
    return 1
  fi
  if ! grep -q 'lockfileVersion: v2' pnpm-lock.yaml; then
    problem "完整树同步验证：旧锁文件没有被上游版本修复"
    return 1
  fi
  tracked_mode="$(git ls-files --stage -- src/mode.tsx | awk '{print $1}')"
  if [ "$tracked_mode" != "100755" ] || [ ! -x src/mode.tsx ]; then
    problem "完整树同步验证：可执行权限没有采用上游版本（${tracked_mode:-空}）"
    return 1
  fi
  if [ ! -L src/link-target ] || [ "$(readlink src/link-target)" != "old.tsx" ]; then
    problem "完整树同步验证：符号链接类型没有采用上游版本"
    return 1
  fi
  actual_entry="$(git ls-files --stage -- src/cache.orig)"
  if [[ "$actual_entry" != "160000 4444444444444444444444444444444444444444 0"$'\t'"src/cache.orig" ]]; then
    problem "完整树同步验证：名称匹配临时后缀的 gitlink 被破坏（实际：${actual_entry:-<缺失>}）"
    return 1
  fi
  actual_entry="$(git ls-files --stage -- src/type-switch)"
  if [[ "$actual_entry" != "160000 3333333333333333333333333333333333333333 0"$'\t'"src/type-switch" ]]; then
    problem "完整树同步验证：gitlink 类型转换没有采用上游版本（实际：${actual_entry:-<缺失>}）"
    return 1
  fi
  if [ "$(git show HEAD:.github/workflows/ci.yml)" != "$local_workflow" ]; then
    problem "完整树同步验证：受保护工作流被上游覆盖"
    return 1
  fi
  if [ "$(git show HEAD:.github/scripts/local.sh)" != "$local_script" ]; then
    problem "完整树同步验证：受保护脚本被上游覆盖"
    return 1
  fi

  # stage-worktree 必须同时清理未跟踪和已跟踪的临时残留，且不能吞掉正常改动。
  printf 'tracked diag\n' > src/.diag.ts
  printf 'tracked diffchk\n' > src/.diffchk-tmp.ts
  printf 'tracked orig\n' > src/old.tsx.orig
  git add -f src/.diag.ts src/.diffchk-tmp.ts src/old.tsx.orig
  git commit -qm tracked-residue
  printf 'untracked rej\n' > src/old.tsx.rej
  printf 'untracked backup\n' > src/old.tsx.bak
  printf 'unexpected untracked file\n' > src/unrelated-debug.ts
  mkdir -p .github/i18n-metrics
  printf '{"run":"stage-test"}\n' > .github/i18n-metrics/stage-test.jsonl
  printf 'src/live.tsx\n' > .github/i18n-pending.txt
  printf 'changed\n' >> src/live.tsx
  if ! bash "$SRC/.github/scripts/stage-worktree.sh"; then
    problem "暂存清理验证：stage-worktree.sh 执行失败"
    return 1
  fi
  if git ls-files --stage | awk '$1 != "160000" { sub(/^[^\t]*\t/, ""); print }' \
    | grep -Eq '(^|/)(\.diag\.|\.diffchk-|.*\.(orig|rej|bak|swp|swo|~$))'; then
    problem "暂存清理验证：临时残留仍留在索引"
    return 1
  fi
  if [ -e src/.diag.ts ] || [ -e src/.diffchk-tmp.ts ] || [ -e src/old.tsx.orig ] || [ -e src/old.tsx.rej ] || [ -e src/old.tsx.bak ]; then
    problem "暂存清理验证：临时残留仍留在工作树"
    return 1
  fi
  staged_paths="$(git diff --cached --name-only | sort)"
  if ! printf '%s\n' "$staged_paths" | grep -qx 'src/live.tsx'; then
    problem "暂存清理验证：正常源码改动没有被暂存"
    return 1
  fi
  if git ls-files --error-unmatch src/unrelated-debug.ts >/dev/null 2>&1; then
    problem "暂存清理验证：未识别的未跟踪文件被静默带入提交"
    return 1
  fi
  if ! git ls-files --error-unmatch .github/i18n-metrics/stage-test.jsonl >/dev/null 2>&1; then
    problem "暂存清理验证：按运行生成的指标文件没有被暂存"
    return 1
  fi
  if ! git ls-files --error-unmatch .github/i18n-pending.txt >/dev/null 2>&1; then
    problem "暂存清理验证：增量队列的 pending 清单没有被暂存，跨轮 backlog 会丢失"
    return 1
  fi
  actual_entry="$(git ls-files --stage -- src/cache.orig)"
  if [[ "$actual_entry" != "160000 4444444444444444444444444444444444444444 0"$'\t'"src/cache.orig" ]]; then
    problem "暂存清理验证：名称匹配临时后缀的 gitlink 被临时清理误删"
    return 1
  fi
  for step in src/.diag.ts src/.diffchk-tmp.ts src/old.tsx.orig; do
    if ! git diff --cached --name-status -- "$step" | grep -q '^D'; then
      problem "暂存清理验证：${step} 的删除没有被暂存，提交后仍会留在快照"
      return 1
    fi
  done
  git commit -qm cleanup-residue
  git switch -q upstream
  printf 'export const live = "live-v3";\n' > src/live.tsx
  git add -A
  git commit -qm upstream-u3
  upstream_u3="$(git rev-parse HEAD)"
  git switch -q main
  printf 'untracked user note\n' > user-note.txt
  if ! RUNNER_TEMP="$WORK" bash "$SRC/.github/scripts/merge-upstream.sh" "$upstream_u3" >/dev/null; then
    problem "完整树同步验证：带未跟踪用户文件时同步执行失败"
    return 1
  fi
  if [ ! -f user-note.txt ] || git ls-tree -r --name-only HEAD | grep -qx 'user-note.txt'; then
    problem "完整树同步验证：未跟踪用户文件被删除或带入提交"
    return 1
  fi
  rm -f user-note.txt
  printf 'local user lock edit\n' >> pnpm-lock.yaml
  if RUNNER_TEMP="$WORK" bash "$SRC/.github/scripts/merge-upstream.sh" "$upstream_u3" >/dev/null 2>&1; then
    problem "完整树同步验证：存在已跟踪的用户改动时仍然继续同步"
    return 1
  fi
  if ! grep -q 'local user lock edit' pnpm-lock.yaml; then
    problem "完整树同步验证：已跟踪的用户锁文件改动被覆盖"
    return 1
  fi
  git restore -- pnpm-lock.yaml
  printf '  ✓ 完整上游树、配置/锁文件、AST/键漂移、导出恢复、权限/链接/gitlink 与残留清理都能收敛\n'
}

assert_incremental_translation() {
  local repo="$WORK/incremental"
  local base_commit upstream_tip

  mkdir -p "$repo/src" "$repo/.github/scripts" "$repo/.github/workflows"
  cd "$repo" || return 1
  git init -q .
  git symbolic-ref HEAD refs/heads/main
  git config user.email incremental@example.com
  git config user.name incremental
  cp "$SRC/.github/scripts/protect-workflows.sh" .github/scripts/
  cp "$SRC/.github/scripts/stage-worktree.sh" .github/scripts/
  install_sync_tools "$repo"

  printf 'export function Page() {\n  return (\n    <section>\n      <h1>Save changes</h1>\n      <p>Delete item</p>\n    </section>\n  );\n}\n' > src/sample.tsx
  printf 'export function Keys(props) {\n  const labels = { title: "Settings" };\n  return <div>{labels.title}{labels["title"]}Save changes</div>;\n}\n' > src/keys.tsx
  git add -A
  git commit -qm base
  base_commit="$(git rev-parse HEAD)"
  git branch upstream

  # 本地已经翻译了两个文案，同时错误翻译了对象键以验证结构字段会回退。
  printf 'export function Page() {\n  return (\n    <section>\n      <h1>保存更改</h1>\n      <p>删除项目</p>\n    </section>\n  );\n}\n' > src/sample.tsx
  printf 'export function Keys(props) {\n  const labels = { 标题: "设置" };\n  return <div>{labels.标题}{labels["标题"]}保存更改</div>;\n}\n' > src/keys.tsx
  git add -A
  git commit -qm translated

  # 上游只改其中一条文案，另一条未改动译文必须原样保留，不能整文件重新翻译。
  git switch -q upstream
  git show "$base_commit:src/sample.tsx" \
    | sed 's/Delete item/Move to trash/' > src/sample.tsx
  git show "$base_commit:src/keys.tsx" \
    | sed 's/"Settings"/"Preferences"/' > src/keys.tsx
  git add -A
  git commit -qm upstream-change
  upstream_tip="$(git rev-parse HEAD)"
  git switch -q main

  if ! RUNNER_TEMP="$WORK" bash "$SRC/.github/scripts/merge-upstream.sh" "$upstream_tip" >/dev/null; then
    problem "增量译文验证：只改一条上游文案时三方迁移执行失败"
    return 1
  fi
  if ! grep -qF '保存更改' src/sample.tsx || grep -qF '删除项目' src/sample.tsx || ! grep -qF 'Move to trash' src/sample.tsx; then
    problem "增量译文验证：未改动译文没有保留，或上游新文案没有采用英文"
    return 1
  fi
  if ! grep -qF '保存更改' src/keys.tsx || grep -qF '标题' src/keys.tsx || ! grep -qF 'labels.title' src/keys.tsx || ! grep -qF 'labels["title"]' src/keys.tsx; then
    problem "增量译文验证：上游局部改动时对象键/属性访问没有采用上游结构"
    return 1
  fi
  if [ -n "$(git status --porcelain)" ]; then
    problem "增量译文验证：三方迁移后工作树没有提交干净"
    return 1
  fi

  # 候选扫描必须支持只扫描明确路径，避免每轮重新扫描全仓库。
  printf 'export const copy = { title: "Save changes" };\n' > src/listed.tsx
  printf 'export const other = { title: "Delete item" };\n' > src/unlisted.tsx
  printf 'src/listed.tsx\n' > "$WORK/incremental-paths.txt"
  if [ "$(bash "$SRC/.github/scripts/i18n-candidates.sh" --paths-from "$WORK/incremental-paths.txt" | tr -d '\n')" != 'src/listed.tsx' ]; then
    problem "增量译文验证：--paths-from 扫描了范围外文件或漏掉指定文件"
    return 1
  fi
  if [ "$(bash "$SRC/.github/scripts/i18n-candidates.sh" --lines --paths-from "$WORK/incremental-paths.txt" | cut -d: -f1 | sort -u | tr -d '\n')" != 'src/listed.tsx' ]; then
    problem "增量译文验证：--lines --paths-from 没有把命中行限制到指定文件"
    return 1
  fi

  # 账本 residual 只按内容与候选位置变化重排，避免内容没变却无限消耗模型预算。
  printf 'export const a = "Save changes";\n' > src/ledger-a.tsx
  printf 'export const b = "Delete item";\n' > src/ledger-b.tsx
  printf 'src/ledger-a.tsx\nsrc/ledger-b.tsx\n' > "$WORK/inc-candidates.txt"
  printf 'src/ledger-a.tsx:1\nsrc/ledger-b.tsx:1\n' > "$WORK/inc-hits-a.txt"
  node "$SRC/.github/scripts/i18n-ledger.mjs" queue \
    --ledger "$WORK/inc-ledger.jsonl" --candidates "$WORK/inc-candidates.txt" \
    --hits "$WORK/inc-hits-a.txt" --out "$WORK/inc-queue.txt" >/dev/null
  printf 'src/ledger-a.tsx\n' > "$WORK/inc-record-a.txt"
  node "$SRC/.github/scripts/i18n-ledger.mjs" record \
    --ledger "$WORK/inc-ledger.jsonl" --status residual \
    --files "$WORK/inc-record-a.txt" --hits "$WORK/inc-hits-a.txt" >/dev/null
  node "$SRC/.github/scripts/i18n-ledger.mjs" queue \
    --ledger "$WORK/inc-ledger.jsonl" --candidates "$WORK/inc-candidates.txt" \
    --hits "$WORK/inc-hits-a.txt" --out "$WORK/inc-queue.txt" >/dev/null
  if grep -qF 'src/ledger-a.tsx' "$WORK/inc-queue.txt"; then
    problem "增量译文验证：residual 内容和候选位置都没变时仍被重复入队"
    return 1
  fi
  printf 'src/ledger-a.tsx:2\nsrc/ledger-b.tsx:1\n' > "$WORK/inc-hits-b.txt"
  node "$SRC/.github/scripts/i18n-ledger.mjs" queue \
    --ledger "$WORK/inc-ledger.jsonl" --candidates "$WORK/inc-candidates.txt" \
    --hits "$WORK/inc-hits-b.txt" --out "$WORK/inc-queue.txt" >/dev/null
  if grep -qxF 'src/ledger-a.tsx' "$WORK/inc-queue.txt"; then
    :
  else
    problem "增量译文验证：候选位置变化后 residual 没有重新入队"
    return 1
  fi
  printf 'src/ledger-b.tsx\n' > "$WORK/inc-record-b.txt"
  node "$SRC/.github/scripts/i18n-ledger.mjs" record \
    --ledger "$WORK/inc-ledger.jsonl" --status clean \
    --files "$WORK/inc-record-b.txt" --hits "$WORK/inc-hits-b.txt" >/dev/null
  node "$SRC/.github/scripts/i18n-ledger.mjs" queue \
    --ledger "$WORK/inc-ledger.jsonl" --candidates "$WORK/inc-candidates.txt" \
    --hits "$WORK/inc-hits-b.txt" --out "$WORK/inc-queue.txt" --limit 1 >/dev/null
  if [ "$(wc -l < "$WORK/inc-queue.txt" | tr -d ' ')" -ne 1 ] || ! grep -qxF 'src/ledger-a.tsx' "$WORK/inc-queue.txt"; then
    problem "增量译文验证：--limit 没有在增量候选上保持原单轮容量"
    return 1
  fi

  printf '  ✓ 上游局部改动保留未变译文；候选路径、residual 指纹与队列上限均为增量语义\n'
}

assert_failure_extractors() {
  local root="$WORK/extractors/root"
  local logs="$WORK/extractors/logs"
  local out="$WORK/extractors/failing.txt"
  local details="$WORK/extractors/details.json"
  local expected="$WORK/extractors/expected.txt"
  local batch_files="$WORK/extractors/batch-files.txt"
  local fair_files="$WORK/extractors/fair-files.txt"
  local batch_dir="$WORK/extractors/build-batches"
  local build_log="$WORK/extractors/build.log"
  local batch_count batch_file saw_module saw_ts saw_lint saw_summary
  local example_snippets budget_headers long_tail

  mkdir -p \
    "$root/apps/web/__tests__/unit" \
    "$root/apps/web/__tests__/integration" \
    "$root/apps/web/__tests__/playwright" \
    "$root/apps/desktop/src" \
    "$root/packages/foo/src" \
    "$logs"
  printf '{}\n' > "$root/apps/web/package.json"
  printf '{}\n' > "$root/apps/desktop/package.json"
  printf '{}\n' > "$root/packages/foo/package.json"
  : > "$root/apps/web/__tests__/unit/example.test.ts"
  : > "$root/apps/web/__tests__/unit/abs.test.ts"
  : > "$root/apps/web/__tests__/unit/budget-a.test.ts"
  : > "$root/apps/web/__tests__/unit/budget-b.test.ts"
  : > "$root/apps/web/__tests__/unit/budget-c.test.ts"
  : > "$root/apps/web/__tests__/unit/passing.test.ts"
  : > "$root/apps/web/__tests__/integration/integration.test.ts"
  : > "$root/apps/web/__tests__/playwright/e2e.test.ts"
  : > "$root/apps/desktop/src/sidebar.test.ts"
  : > "$root/apps/desktop/src/stack.test.ts"
  : > "$root/packages/foo/src/foo.test.ts"

  {
    printf '\033[31m2026-12-17T01:02:03Z FAIL  apps/web/__tests__/unit/example.test.ts > 保存失败\033[0m\n'
    printf 'dbus-daemon[123]: [system] Failed to activate service\n'
    printf 'stderr | noisy test output\n'
    printf 'Warning: An update inside a test was not wrapped in act(...).\n'
    printf '  Expected: "保存"\n  Received: "Save"\n'
    printf '2026-12-17T01:02:03Z FAIL  apps/web/__tests__/unit/example.test.ts > 保存失败\n'
    printf '  Expected: "保存"\n  Received: "Save"\n'
    printf '2026-12-17T01:02:04Z FAIL  apps/web/__tests__/unit/example.test.ts > 重复文件\n'
    printf '  Expected: "另一处"\n'
    printf '2026-12-17T01:02:05Z FAIL  apps/web/__tests__/integration/integration.test.ts > 集成\n'
    printf '\033[31m2026-12-17T01:02:06Z\033[0m ::error file=apps/desktop/src/sidebar.test.ts,line=12,col=3::expected sidebar copy\n'
    printf '  ❯ apps/desktop/src/stack.test.ts:18:7\n'
    printf '2026-12-17T01:02:07Z packages/foo test: FAIL packages/foo/src/foo.test.ts > 包测试\n'
    printf '\033[31m2026-12-17T01:02:08Z FAIL  %s/apps/web/__tests__/unit/abs.test.ts\033[0m\n' "$root"
    printf '2026-12-17T01:02:09Z FAIL  apps/web/__tests__/playwright/e2e.test.ts > 浏览器测试\n'
    printf '2026-12-17T01:02:10Z FAIL  apps/web/__tests__/unit/missing.test.ts > 不存在\n'
    printf '2026-12-17T01:02:11Z ✓ apps/web/__tests__/unit/passing.test.ts (2 tests)\n'
  } > "$logs/tests.log"

  if ! node "$SRC/.github/scripts/extract-failing-tests.mjs" extract \
    --root "$root" --out "$out" --details-out "$details" --log "$logs/tests.log" >/dev/null; then
    problem "失败测试提取：合法日志执行失败"
    return 1
  fi
  printf '%s\n' \
    'apps/desktop/src/sidebar.test.ts' \
    'apps/desktop/src/stack.test.ts' \
    'apps/web/__tests__/integration/integration.test.ts' \
    'apps/web/__tests__/unit/abs.test.ts' \
    'apps/web/__tests__/unit/example.test.ts' \
    'packages/foo/src/foo.test.ts' > "$expected"
  if ! diff -u "$expected" "$out" >/dev/null; then
    problem "失败测试提取：FAIL、annotation、堆栈、绝对路径、包前缀或去重/过滤结果不正确"
    return 1
  fi
  if ! grep -q '"apps/desktop/src/sidebar.test.ts"' "$details" || ! grep -q 'expected sidebar copy' "$details"; then
    problem "失败测试提取：GitHub annotation 上下文没有保留"
    return 1
  fi
  if grep -qE 'dbus-daemon|not wrapped in act|stderr \|' "$details"; then
    problem "失败测试提取：DBus、stderr 或 React 环境噪声进入了错误摘要"
    return 1
  fi
  example_snippets="$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))["apps/web/__tests__/unit/example.test.ts"].snippets.length' "$details")"
  if [ "$example_snippets" -ne 2 ]; then
    problem "失败测试提取：相同错误指纹没有去重（snippets=${example_snippets}）"
    return 1
  fi

  head -2 "$expected" > "$batch_files"
  if ! node "$SRC/.github/scripts/extract-failing-tests.mjs" batch \
    --details "$details" --files "$batch_files" --max-chars 12000 > "$WORK/extractors/batch.txt"; then
    problem "失败测试批次：batch 模式执行失败"
    return 1
  fi
  if ! grep -qF '只允许修改列表中明确列出的文件' "$WORK/extractors/batch.txt" || ! grep -qF 'apps/desktop/src/stack.test.ts' "$WORK/extractors/batch.txt"; then
    problem "失败测试批次：没有输出允许文件清单或定位上下文"
    return 1
  fi

  long_tail="$(printf '%0390s' '')"
  long_tail="${long_tail// /x}"
  {
    for key in a b c; do
      printf '2026-12-17T01:03:00Z FAIL  apps/web/__tests__/unit/budget-%s.test.ts > 均分预算\n' "$key"
      for _ in $(seq 1 6); do
        printf '  Expected: budget %s %s\n' "$key" "$long_tail"
      done
    done
  } > "$logs/budget.log"
  if ! node "$SRC/.github/scripts/extract-failing-tests.mjs" extract \
    --root "$root" --out "$WORK/extractors/budget-files.txt" \
    --details-out "$WORK/extractors/budget-details.json" --log "$logs/budget.log" >/dev/null; then
    problem "失败测试批次：长摘要提取失败"
    return 1
  fi
  printf '%s\n' \
    'apps/web/__tests__/unit/budget-a.test.ts' \
    'apps/web/__tests__/unit/budget-b.test.ts' \
    'apps/web/__tests__/unit/budget-c.test.ts' > "$fair_files"
  if ! node "$SRC/.github/scripts/extract-failing-tests.mjs" batch \
    --details "$WORK/extractors/budget-details.json" --files "$fair_files" \
    --max-chars 4000 > "$WORK/extractors/fair-batch.txt"; then
    problem "失败测试批次：均分预算模式执行失败"
    return 1
  fi
  budget_headers="$(grep -cE '^--- apps/web/__tests__/unit/budget-[abc]\.test\.ts ---$' "$WORK/extractors/fair-batch.txt" || true)"
  if [ "$budget_headers" -ne 3 ]; then
    problem "失败测试批次：前一个长摘要挤占了后续文件的预算（保留文件数 ${budget_headers}）"
    return 1
  fi

  {
    printf '2026-12-17T02:00:00Z Module not found: Can'\''t resolve "@/missing"\n'
    printf '  at src/page.tsx:4:10\n'
    for _ in $(seq 1 16); do printf 'context line\n'; done
    printf '\033[31m2026-12-17T02:00:01Z src/broken.ts(9,2): error TS2322: Type string is not assignable.\033[0m\n'
    for _ in $(seq 1 16); do printf 'context line\n'; done
    printf '2026-12-17T02:00:02Z src/biome.ts:5:1 lint/suspicious/noExplicitAny FIXABLE\n'
    printf '2026-12-17T02:00:03Z × Found 3 errors.\n'
    printf '2026-12-17T02:00:04Z Command failed with exit code 1.\n'
  } > "$build_log"
  if ! node "$SRC/.github/scripts/extract-build-errors.mjs" \
    --log "$build_log" --out-dir "$batch_dir" --batch-size 2 --max-blocks 6 >/dev/null; then
    problem "构建错误提取：执行失败"
    return 1
  fi
  batch_count=$(find "$batch_dir" -maxdepth 1 -type f -name 'batch-*.txt' | wc -l | tr -d ' ')
  if [ "$batch_count" -lt 2 ]; then
    problem "构建错误提取：错误没有按 batch-size 拆分为多批（实际 ${batch_count}）"
    return 1
  fi
  saw_module=0
  saw_ts=0
  saw_lint=0
  saw_summary=0
  while IFS= read -r batch_file; do
    grep -qF 'Module not found' "$batch_file" && saw_module=1
    grep -qF 'TS2322' "$batch_file" && saw_ts=1
    grep -qF 'lint/suspicious/noExplicitAny' "$batch_file" && saw_lint=1
    grep -qF 'Found 3 errors' "$batch_file" && saw_summary=1
  done < <(find "$batch_dir" -maxdepth 1 -type f -name 'batch-*.txt' | sort)
  if [ "$saw_module" -ne 1 ] || [ "$saw_ts" -ne 1 ] || [ "$saw_lint" -ne 1 ] || [ "$saw_summary" -ne 1 ]; then
    problem "构建错误提取：Next/TypeScript/Biome/错误汇总上下文有遗漏"
    return 1
  fi
  printf '  ✓ 测试失败提取、去重过滤与构建错误分批均符合预期\n'
}

assert_test_translation_sync() {
  local repo="$WORK/test-translation-sync"
  local base check_out

  mkdir -p "$repo/apps/web/components" \
    "$repo/apps/web/__tests__/unit/__snapshots__" \
    "$repo/apps/web/__tests__/fixtures" \
    "$repo/apps/web/__tests__/playwright"
  cd "$repo" || return 1
  git init -q .
  git config user.email sync@example.com
  git config user.name sync
  install_sync_tools "$repo"

  printf '%s\n' \
    'export function Copy({ name }: { name: string }) {' \
    '  const label = `Save changes ${name}`;' \
    '  return (' \
    '    <div>' \
    '      <button title="Save changes" aria-label="Save changes">Save changes</button>' \
    '      <span>{label}</span>' \
    '      <p data-kind="Save">Save</p>' \
    '    </div>' \
    '  );' \
    '}' > apps/web/components/copy.tsx
  printf '%s\n' \
    'export const driftSource = "Stable copy";' > apps/web/components/drift-source.tsx
  printf '%s\n' \
    'import { expect, it } from "vitest";' \
    'import { Copy } from "./copy";' \
    '' \
    'it("shows Save changes", () => {' \
    '  const labels = { title: "Save changes" };' \
    '  const node = screen.getByRole("button", { name: "Save changes" });' \
    '  expect(node).toHaveTextContent("Save changes");' \
    '  expect(node).toHaveAttribute("title", "Save changes");' \
    '  expect(node).toHaveAttribute("aria-label", "Save changes");' \
    '  expect(node).toHaveBeenNthCalledWith(1, "Save changes");' \
    '  expect(label).toBe(`Save changes ${name}`);' \
    '  expect(meta).toEqual("Save");' \
    '  expect(screen.getByText("Save changes")).toBeVisible();' \
    '  expect(screen.queryByLabelText("Save changes")).toBeVisible();' \
    '  expect(labels.title).toBeDefined();' \
    '});' > apps/web/components/copy.test.ts
  printf '%s\n' \
    'import { expect, it } from "vitest";' \
    'it("drifted source", () => { expect(value).toBe("Stable copy"); });' \
    > apps/web/__tests__/unit/drift-source.test.ts
  printf '%s\n' \
    'import { expect, it } from "vitest";' \
    'it("drifted test", () => {' \
    '  expect(value).toBe("Original copy");' \
    '});' > apps/web/__tests__/unit/drift-test.test.ts
  printf '%s\n' \
    'import { expect, it } from "vitest";' \
    'import { Copy } from "../../components/copy";' \
    'it("sample", () => {' \
    '  expect(node).toHaveTextContent("Save changes");' \
    '});' > apps/web/__tests__/unit/stable.test.ts
  printf '%s\n' \
    'import { expect, it } from "vitest";' \
    'it("fixture", () => { expect(node).toHaveTextContent("Save changes"); });' \
    > apps/web/__tests__/fixtures/fixture.test.ts
  printf '%s\n' \
    'import { expect, it } from "vitest";' \
    'it("snapshot", () => { expect(node).toHaveTextContent("Save changes"); });' \
    > apps/web/__tests__/unit/__snapshots__/snapshot.test.ts
  printf '%s\n' \
    'import { expect, it } from "vitest";' \
    'it("playwright", () => { expect(node).toHaveTextContent("Save changes"); });' \
    > apps/web/__tests__/playwright/e2e.test.ts
  git add -A
  git commit -qm upstream
  base="$(git rev-parse HEAD)"

  printf '%s\n' \
    'export function Copy({ name }: { name: string }) {' \
    '  const label = `保存更改 ${name}`;' \
    '  return (' \
    '    <div>' \
    '      <button title="保存更改" aria-label="保存更改">保存更改</button>' \
    '      <span>{label}</span>' \
    '      <p data-kind="保存">保存</p>' \
    '    </div>' \
    '  );' \
    '}' > apps/web/components/copy.tsx
  printf '%s\n' \
    'export const renamedSource = "稳定文案";' > apps/web/components/drift-source.tsx
  printf '%s\n' \
    'import { expect, it } from "vitest";' \
    'it("drifted source", () => { expect(value).toBe("Stable copy"); });' \
    > apps/web/__tests__/unit/drift-source.test.ts
  printf '%s\n' \
    'import { expect, it } from "vitest";' \
    'it("drifted test", () => {' \
    '  const extra = 1;' \
    '  expect(value).toBe("原文文案");' \
    '});' > apps/web/__tests__/unit/drift-test.test.ts

  if ! check_out="$(node .github/scripts/sync-test-translations.mjs --upstream "$base" --check 2>&1)"; then
    problem "测试译文同步验证：--check 执行失败（${check_out}）"
    return 1
  fi
  if ! printf '%s\n' "$check_out" | grep -qF '待同步测试译文：2 个文件 / 11 处断言' ; then
    problem "测试译文同步验证：预检统计不符合预期（${check_out}）"
    return 1
  fi
  if ! node .github/scripts/sync-test-translations.mjs --upstream "$base" --stage >/dev/null; then
    problem "测试译文同步验证：同步执行失败"
    return 1
  fi

  if ! grep -qF 'name: "保存更改"' apps/web/components/copy.test.ts ||
    ! grep -qF 'toHaveTextContent("保存更改")' apps/web/components/copy.test.ts ||
    ! grep -qF 'toHaveAttribute("title", "保存更改")' apps/web/components/copy.test.ts ||
    ! grep -qF 'toHaveAttribute("aria-label", "保存更改")' apps/web/components/copy.test.ts ||
    ! grep -qF 'toHaveBeenNthCalledWith(1, "保存更改")' apps/web/components/copy.test.ts ||
    ! grep -qF 'toBe(`保存更改 ${name}`)' apps/web/components/copy.test.ts ||
    ! grep -qF 'toEqual("保存")' apps/web/components/copy.test.ts ||
    ! grep -qF 'getByText("保存更改")' apps/web/components/copy.test.ts ||
    ! grep -qF 'queryByLabelText("保存更改")' apps/web/components/copy.test.ts; then
    problem "测试译文同步验证：断言、模板、ARIA 属性或查询文案没有同步为中文"
    return 1
  fi
  if ! grep -qF 'it("shows Save changes"' apps/web/components/copy.test.ts ||
    ! grep -qF 'const labels = { title: "保存更改" };' apps/web/components/copy.test.ts ||
    ! grep -qF 'toHaveAttribute("title", "保存更改")' apps/web/components/copy.test.ts; then
    problem "测试译文同步验证：用例名称、对象键或非文案参数被误改"
    return 1
  fi
  if ! git diff --cached --name-only | grep -qx 'apps/web/components/copy.test.ts'; then
    problem "测试译文同步验证：--stage 没有暂存同步结果"
    return 1
  fi
  if grep -q '稳定文案' apps/web/__tests__/unit/drift-source.test.ts; then
    problem "测试译文同步验证：源码结构漂移时仍然改写了测试"
    return 1
  fi
  if ! grep -qF '原文文案' apps/web/__tests__/unit/drift-test.test.ts; then
    problem "测试译文同步验证：结构不同的测试被误改"
    return 1
  fi
  if grep -q '保存' apps/web/__tests__/fixtures/fixture.test.ts ||
    grep -q '保存' apps/web/__tests__/unit/__snapshots__/snapshot.test.ts ||
    grep -q '保存' apps/web/__tests__/playwright/e2e.test.ts; then
    problem "测试译文同步验证：fixture、snapshot 或 Playwright 测试被误改"
    return 1
  fi
  if ! grep -qF 'toHaveTextContent("保存更改")' apps/web/__tests__/unit/stable.test.ts; then
    problem "测试译文同步验证：普通测试断言没有同步"
    return 1
  fi

  git restore --source="$base" -- apps/web/components/copy.tsx
  if ! node .github/scripts/sync-test-translations.mjs --upstream "$base" >/dev/null; then
    problem "测试译文同步验证：英文回退执行失败"
    return 1
  fi
  if ! cmp -s apps/web/components/copy.test.ts <(git show "$base:apps/web/components/copy.test.ts"); then
    problem "测试译文同步验证：源码回退英文后中文断言没有恢复"
    return 1
  fi
  printf '  ✓ 测试断言按 AST 同步，结构漂移与受限目录不误改，源码回退可恢复英文\n'
}

assert_fixup_scope_guard() {
  local repo="$WORK/fixup-scope"
  local allowed="$WORK/fixup-scope-allowed.txt"
  local state="$WORK/fixup-scope-state"
  local status=0

  mkdir -p "$repo/apps/web/__tests__/playwright" "$repo/src" "$repo/.github/workflows"
  cd "$repo" || return 1
  git init -q .
  git config user.email scope@example.com
  git config user.name scope
  printf 'original test\n' > apps/web/example.test.ts
  printf 'original playwright\n' > apps/web/__tests__/playwright/e2e.test.ts
  printf 'original source\n' > src/app.ts
  printf 'original workflow\n' > .github/workflows/ci.yml
  printf 'lockfileVersion: 9\n' > pnpm-lock.yaml
  git add -A
  git commit -qm base

  printf 'apps/web/example.test.ts\n' > "$allowed"
  bash "$SRC/.github/scripts/fixup-scope.sh" snapshot "$state"
  printf 'changed test\n' >> apps/web/example.test.ts
  printf 'changed source\n' >> src/app.ts
  printf 'changed workflow\n' >> .github/workflows/ci.yml
  printf 'changed lock\n' >> pnpm-lock.yaml
  printf 'new stray\n' > stray.tmp
  status=0
  bash "$SRC/.github/scripts/fixup-scope.sh" enforce "$state" test-list "$allowed" || status=$?
  if [ "$status" -eq 0 ]; then
    problem "修复范围守卫：测试批次越权修改没有被拒绝"
    return 1
  fi
  if ! grep -q 'changed test' apps/web/example.test.ts || grep -q 'changed source' src/app.ts || grep -q 'changed workflow' .github/workflows/ci.yml || grep -q 'changed lock' pnpm-lock.yaml || [ -e stray.tmp ]; then
    problem "修复范围守卫：测试批次没有只保留允许文件并清理其他改动"
    return 1
  fi
  bash "$SRC/.github/scripts/fixup-scope.sh" restore "$state"
  if [ -n "$(git status --porcelain)" ]; then
    problem "修复范围守卫：restore 没有恢复失败批次的全部改动"
    return 1
  fi

  rm -rf "$state"
  bash "$SRC/.github/scripts/fixup-scope.sh" snapshot "$state"
  printf 'changed source\n' >> src/app.ts
  printf 'changed workflow\n' >> .github/workflows/ci.yml
  printf 'changed playwright\n' >> apps/web/__tests__/playwright/e2e.test.ts
  printf 'new stray\n' > stray-build.tmp
  status=0
  bash "$SRC/.github/scripts/fixup-scope.sh" enforce "$state" build || status=$?
  if [ "$status" -eq 0 ] || ! grep -q 'changed source' src/app.ts || grep -q 'changed workflow' .github/workflows/ci.yml || grep -q 'changed playwright' apps/web/__tests__/playwright/e2e.test.ts || [ -e stray-build.tmp ]; then
    problem "修复范围守卫：构建批次没有保护自动化文件、Playwright 与新文件"
    return 1
  fi
  bash "$SRC/.github/scripts/fixup-scope.sh" restore "$state"
  if [ -n "$(git status --porcelain)" ]; then
    problem "修复范围守卫：构建批次 restore 失败"
    return 1
  fi

  rm -rf "$state"
  bash "$SRC/.github/scripts/fixup-scope.sh" snapshot "$state"
  printf 'changed test\n' >> apps/web/example.test.ts
  printf 'changed source\n' >> src/app.ts
  status=0
  bash "$SRC/.github/scripts/fixup-scope.sh" enforce "$state" test-any || status=$?
  if [ "$status" -eq 0 ] || ! grep -q 'changed test' apps/web/example.test.ts || grep -q 'changed source' src/app.ts; then
    problem "修复范围守卫：兜底测试模式没有限制在测试文件"
    return 1
  fi
  bash "$SRC/.github/scripts/fixup-scope.sh" restore "$state"
  if [ -n "$(git status --porcelain)" ]; then
    problem "修复范围守卫：兜底测试模式 restore 失败"
    return 1
  fi
  printf '  ✓ Codex 每批改动都有机械范围限制，失败时可完整回滚\n'
}

assert_workflow_guards() {
  local workflow="$SRC/.github/workflows/localize-zh.yml"
  local setup_line sync_line step block init_block quality_conditions
  local fixup_line reverify_line commit_line fixup_block reverify_block
  local codex_calls required

  if [ ! -f "$workflow" ]; then
    problem "工作流静态验证：找不到 $workflow"
    return 1
  fi
  setup_line="$(grep -nF '      - name: Setup Node' "$workflow" | cut -d: -f1 | head -1)"
  sync_line="$(grep -nF '      - name: 同步上游代码' "$workflow" | cut -d: -f1 | head -1)"
  if [ -z "$setup_line" ] || [ -z "$sync_line" ] || [ "$setup_line" -ge "$sync_line" ]; then
    problem "工作流静态验证：Setup Node 必须在同步上游代码之前"
    return 1
  fi
  if ! grep -qF 'I18N_TYPESCRIPT_PATH=' "$workflow" || ! grep -qF 'typescript@${ts_version}' "$workflow"; then
    problem "工作流静态验证：同步步骤没有准备与上游一致的 TypeScript"
    return 1
  fi
  for step in '安装 Codex CLI' '安装 pnpm' '安装依赖' '生成 Prisma Client'; do
    block="$(grep -A3 -F "      - name: ${step}" "$workflow" || true)"
    if printf '%s\n' "$block" | grep -q 'has_candidates'; then
      problem "工作流静态验证：${step} 仍错误依赖队列非空，队列为空时 fixup 会缺 pnpm/Codex"
      return 1
    fi
  done
  if ! grep -qF 'bash scripts/pnpm-install-without-desktop.sh --frozen-lockfile' "$workflow"; then
    problem "工作流静态验证：依赖安装没有使用最新的无桌面安装脚本"
    return 1
  fi
  if ! grep -qF 'pending_file=".github/i18n-pending.txt"' "$workflow" ||
     ! grep -qF 'git diff --name-only --diff-filter=ACMR "$SYNC_BEFORE" HEAD' "$workflow" ||
     ! grep -qF 'i18n-ledger.mjs paths --status residual' "$workflow" ||
     ! grep -qF -- '--paths-from "$scan_scope"' "$workflow"; then
    problem "工作流静态验证：增量队列没有同时覆盖 pending backlog、上游变更与账本 residual"
    return 1
  fi
  if ! grep -qF -- '--paths-from "$RUNNER_TEMP/i18n-scan-scope.txt"' "$workflow"; then
    problem "工作流静态验证：收尾复扫没有限制在本轮扫描范围"
    return 1
  fi
  if grep -qF 'cp "$RUNNER_TEMP/i18n-pending.txt" "$scan_scope"' "$workflow"; then
    problem "工作流静态验证：不得用当前单轮队列覆盖本轮扫描范围，否则超容量的 backlog 会丢失"
    return 1
  fi
  init_block="$(grep -A5 -F 'echo "首次建立增量队列' "$workflow" || true)"
  if ! printf '%s\n' "$init_block" | grep -qF 'cp "$RUNNER_TEMP/i18n-candidates.txt" "$scan_scope"'; then
    problem "工作流静态验证：首次全仓初始化没有把候选清单保存为本轮扫描范围"
    return 1
  fi
  if [ "$(grep -cF 'bash .github/scripts/i18n-candidates.sh . ' "$workflow" || true)" -ne 1 ] ||
     [ "$(grep -cF 'bash .github/scripts/i18n-candidates.sh --lines . ' "$workflow" || true)" -ne 1 ]; then
    problem "工作流静态验证：全仓扫描只能用于首次建立增量基线，后续运行不得重复全仓扫描"
    return 1
  fi
  block="$(grep -A4 -F '      - name: 提交并推送（收尾）' "$workflow" || true)"
  if printf '%s\n' "$block" | grep -qF 'steps.queue.outputs.has_candidates'; then
    problem "工作流静态验证：队列为空时也必须提交 pending 基线，后续才能保持增量扫描"
    return 1
  fi
  if ! grep -qF '      - name: 质量门禁' "$workflow" || ! grep -qF 'id: quality' "$workflow"; then
    problem "工作流静态验证：缺少最终质量门禁"
    return 1
  fi
  quality_conditions="$(grep -cF "steps.quality.outputs.passed == 'true'" "$workflow" || true)"
  if [ "$quality_conditions" -lt 2 ]; then
    problem "工作流静态验证：压缩提交或后续调度没有依赖质量门禁输出"
    return 1
  fi
  block="$(grep -A8 -F '      - name: 压缩为单个提交并强推' "$workflow" || true)"
  if ! printf '%s\n' "$block" | grep -qF 'steps.quality.outcome == '\''success'\'''; then
    problem "工作流静态验证：压缩提交没有要求质量门禁成功"
    return 1
  fi
  block="$(grep -A8 -F '      - name: 继续排队或收尾' "$workflow" || true)"
  if ! printf '%s\n' "$block" | grep -qF 'steps.quality.outcome == '\''success'\'''; then
    problem "工作流静态验证：后续排队或触发镜像没有要求质量门禁成功"
    return 1
  fi

  fixup_line="$(grep -nF '      - name: 用 Codex 同步失效的测试断言' "$workflow" | cut -d: -f1 | head -1)"
  reverify_line="$(grep -nF '      - name: 复验单元测试与集成测试' "$workflow" | cut -d: -f1 | head -1)"
  commit_line="$(grep -nF '      - name: 提交并推送断言修复' "$workflow" | cut -d: -f1 | head -1)"
  if [ -z "$fixup_line" ] || [ -z "$reverify_line" ] || [ -z "$commit_line" ] || [ "$fixup_line" -ge "$reverify_line" ] || [ "$reverify_line" -ge "$commit_line" ]; then
    problem "工作流静态验证：断言修复必须在复验通过后再提交推送"
    return 1
  fi
  fixup_block="$(sed -n "${fixup_line},$((reverify_line - 1))p" "$workflow")"
  if printf '%s\n' "$fixup_block" | grep -qF 'git push '; then
    problem "工作流静态验证：断言修复步骤在复验前就推送了未经验证的改动"
    return 1
  fi
  block="$(sed -n "${commit_line},$((commit_line + 5))p" "$workflow")"
  if ! printf '%s\n' "$block" | grep -qF "steps.reverify.outputs.passed == 'true'" || ! printf '%s\n' "$block" | grep -qF 'inputs.dry_run != true'; then
    problem "工作流静态验证：断言修复提交没有同时要求复验通过且非 dry-run"
    return 1
  fi

  if ! grep -qF 'node .github/scripts/extract-failing-tests.mjs extract' "$workflow"; then
    problem "工作流静态验证：测试失败日志没有使用多路径 extract-failing-tests 提取器"
    return 1
  fi
  if ! grep -qF 'node .github/scripts/extract-build-errors.mjs' "$workflow"; then
    problem "工作流静态验证：静态检查与构建失败没有使用分批错误提取器"
    return 1
  fi
  if [ ! -f "$SRC/.github/scripts/fixup-scope.sh" ]; then
    problem "工作流静态验证：缺少机械修复范围守卫"
    return 1
  fi
  if ! printf '%s\n' "$fixup_block" | grep -qF 'fixup-scope.sh snapshot' || ! printf '%s\n' "$fixup_block" | grep -qF 'fixup-scope.sh enforce' || ! printf '%s\n' "$fixup_block" | grep -qF 'fixup-scope.sh restore'; then
    problem "工作流静态验证：修复批次没有执行快照、范围校验和失败回滚"
    return 1
  fi
  codex_calls="$(printf '%s\n' "$fixup_block" | grep -cF 'codex exec --json' || true)"
  if [ "$codex_calls" -ne 1 ]; then
    problem "工作流静态验证：修复步骤应通过单一批次函数调用 codex exec（实际 ${codex_calls}）"
    return 1
  fi
  if ! printf '%s\n' "$fixup_block" | grep -qF '</dev/null' || ! printf '%s\n' "$fixup_block" | grep -qF 'timeout --signal=TERM --kill-after=60 "$CODEX_FIXUP_SECONDS"'; then
    problem "工作流静态验证：每个 Codex 批次必须关闭 stdin 并有独立超时与强制终止兜底"
    return 1
  fi
  codex_stdin_closed="$(grep -cF '</dev/null' "$workflow" || true)"
  if [ "$codex_stdin_closed" -lt 2 ]; then
    problem "工作流静态验证：汉化与修复步骤的 Codex 调用都必须关闭 stdin"
    return 1
  fi
  if grep -qF 're_db_start_log' "$workflow"; then
    problem "工作流静态验证：复验日志引用了未定义变量"
    return 1
  fi
  if ! printf '%s\n' "$fixup_block" | grep -qF 'fix-literal-keys.sh "${format_files[@]}"'; then
    problem "工作流静态验证：修复后的格式化没有限定到本次改动文件"
    return 1
  fi
  if grep -qF 'pnpm exec biome format --write >/dev/null' "$workflow" || grep -qF 'fix-literal-keys.sh$' "$workflow"; then
    problem "工作流静态验证：格式化与字面量键修复不得扫描整个仓库"
    return 1
  fi
  if ! printf '%s\n' "$fixup_block" | grep -qF 'split -l "$files_per_batch"' || ! printf '%s\n' "$fixup_block" | grep -qF 'for batch_file in "$build_error_dir"'; then
    problem "工作流静态验证：测试断言与构建错误没有分别按批遍历"
    return 1
  fi
  if ! printf '%s\n' "$fixup_block" | grep -qF 'run_batch_or_continue' || ! printf '%s\n' "$fixup_block" | grep -qF 'stop_fixup=true' || printf '%s\n' "$fixup_block" | grep -qF 'run_batch_or_abort'; then
    problem "工作流静态验证：超时批次没有保留已完成修复并停止后续批次"
    return 1
  fi
  if ! printf '%s\n' "$fixup_block" | grep -qF '[ "$stop_fixup" != "true" ] || break' || ! printf '%s\n' "$fixup_block" | grep -qF '已停止后续修复批次，改为复验前面完成的改动'; then
    problem "工作流静态验证：超时后没有跳过剩余批次并转入复验"
    return 1
  fi
  if ! printf '%s\n' "$fixup_block" | grep -qF 'run_batch_or_continue "$batch_label" test-list' || ! printf '%s\n' "$fixup_block" | grep -qF 'run_batch_or_continue "$batch_label" build'; then
    problem "工作流静态验证：测试与构建批次没有统一走可保留进度的批次控制"
    return 1
  fi
  if ! grep -qF 'CODEX_FIXUP_SECONDS: ${{ vars.CODEX_FIXUP_SECONDS || '\''600'\'' }}' "$workflow" || ! grep -qF 'FIXUP_TEST_FILES_PER_BATCH: ${{ vars.FIXUP_TEST_FILES_PER_BATCH || '\''4'\'' }}' "$workflow"; then
    problem "工作流静态验证：断言修复批次默认超时或文件数仍使用容易整批超时的旧值"
    return 1
  fi
  if [ ! -s "$SRC/.github/codex/fix-i18n-regressions.prompt.md" ] || ! grep -qF '机械校验改动范围' "$SRC/.github/codex/fix-i18n-regressions.prompt.md"; then
    problem "工作流静态验证：缺少针对汉化回归的独立修复提示词"
    return 1
  fi

  reverify_block="$(sed -n "${reverify_line},$((commit_line - 1))p" "$workflow")"
  for required in \
    'test-db' \
    'test --run' \
    'test-integration' \
    'xvfb-run -a pnpm -F @inboxzero/desktop test' \
    'pnpm check' \
    'pnpm typecheck:packages' \
    'pnpm konsistent' \
    'check-enums' \
    'check-server-actions' \
    'check-client-redirects' \
    'check-test-fixtures' \
    'pnpm -F inbox-zero-ai build:ci'; do
    if ! printf '%s\n' "$reverify_block" | grep -qF "$required"; then
      problem "工作流静态验证：复验步骤遗漏 ${required}，质量门禁可能放行回归"
      return 1
    fi
  done

  if ! grep -qF 'project_doc_max_bytes = 0' "$workflow"; then
    problem "工作流静态验证：Codex 未关闭 AGENTS.md 自动注入，会重复消耗 token 并引入无关指令"
    return 1
  fi
  if ! grep -qF 'localize-zh.batch.prompt.md' "$workflow" || [ ! -s "$SRC/.github/codex/localize-zh.batch.prompt.md" ]; then
    problem "工作流静态验证：批量汉化没有使用精简版提示词"
    return 1
  fi
  if ! grep -qF 'node .github/scripts/build-batch-context.mjs' "$workflow" || ! grep -qF 'batch_context_tmp' "$workflow"; then
    problem "工作流静态验证：批量汉化没有内联命中行片段，模型仍会逐文件读取放大 token"
    return 1
  fi
  if grep -qF 'file_list="${file_list}' "$workflow"; then
    problem "工作流静态验证：旧的逐文件读取提示仍残留在批量步骤中"
    return 1
  fi
}

assert_batch_context_builder() {
  local dir="$WORK/batch-context-check"
  mkdir -p "$dir/src"
  cd "$dir" || return 1
  {
    i=1
    while [ "$i" -le 200 ]; do
      printf '%s\n' "const value$i = \"Save changes item $i\";"
      i=$((i + 1))
    done
  } > src/long.ts
  printf '%s\n' 'export const title = "Save changes";' > src/small.ts
  printf '%s\n' 'src/long.ts' 'src/small.ts' > files.txt
  printf '%s\n' 'src/long.ts:100' > hits.txt

  node "$SRC/.github/scripts/build-batch-context.mjs" \
    --files files.txt --hits hits.txt --out out-ok.txt \
    --context 5 --max-lines 4 --max-chars 8000 >/dev/null 2>&1 || {
    problem "批量上下文内联：脚本执行失败"
    return 1
  }
  if ! grep -qF '### src/long.ts（命中行：100）' out-ok.txt ||
    ! grep -qF '行 95–98：' out-ok.txt ||
    ! grep -qF '片段已截断' out-ok.txt ||
    ! grep -qF '### src/small.ts（未提供命中行）' out-ok.txt; then
    problem "批量上下文内联：缺少行范围、截断提示或无命中文件标注"
    return 1
  fi

  node "$SRC/.github/scripts/build-batch-context.mjs" \
    --files files.txt --hits hits.txt --out out-defer.txt \
    --context 5 --max-lines 4 --max-chars 60 >/dev/null 2>&1 || {
    problem "批量上下文内联：字符预算模式执行失败"
    return 1
  }
  if ! grep -qF '片段超出本轮字符预算，未内联' out-defer.txt; then
    problem "批量上下文内联：超出字符预算时没有降级为按需 sed 读取"
    return 1
  fi
  cd "$WORK" || return 1
  echo "  ✓ 批量上下文内联：行范围、截断、预算降级符合预期"
}

assert_merge_remote_resolution
assert_sync_conflict_resolution
assert_sync_tree_convergence
assert_incremental_translation
assert_failure_extractors
assert_test_translation_sync
assert_fixup_scope_guard
assert_workflow_guards
assert_batch_context_builder

# ---------- 造一个「上游」仓库：40 个带英文 JSX 文案的文件 ----------
mkdir -p "$UP/src"
cd "$UP" || exit 1
git init -q .
git config user.email upstream@example.com
git config user.name upstream
git symbolic-ref HEAD refs/heads/main
for i in $(seq 1 40); do
  printf 'export function C%s() {\n  return <div>Save changes item %s</div>;\n}\n' "$i" "$i" > "src/f$i.tsx"
done
git add -A
git commit -qm init

# ---------- fork：已全部汉化，并使用仓库里真实的扫描器与账本 ----------
cd "$WORK" || exit 1
git clone -q "$UP" "$FORK"
cd "$FORK" || exit 1
git config user.email fork@example.com
git config user.name fork
mkdir -p .github/scripts
cp "$SRC/.github/scripts/i18n-candidates.sh" "$SRC/.github/scripts/i18n-ledger.mjs" .github/scripts/
  install_sync_tools "$FORK"
for f in src/*.tsx; do
  perl -pi -e 's/>Save changes item ([^<]*)</>保存更改条目 $1</' "$f"
done
git add -A
git commit -qm "translate all"

candidates() { bash .github/scripts/i18n-candidates.sh .; }
candidate_lines() { bash .github/scripts/i18n-candidates.sh --lines .; }
queue_ledger() {
  node .github/scripts/i18n-ledger.mjs queue \
    --candidates "$WORK/cand.txt" --hits "$WORK/lines.txt" --out "$WORK/queue.txt"
}

# 初始记账：全部 clean，模拟「已经翻完并记账」的现状
candidates > "$WORK/cand.txt"
candidate_lines > "$WORK/lines.txt"
cp "$WORK/cand.txt" "$WORK/queue.txt"
if [ -s "$WORK/queue.txt" ]; then
  node .github/scripts/i18n-ledger.mjs record --status clean \
    --files "$WORK/queue.txt" --hits "$WORK/lines.txt" >/dev/null || true
fi
git add -A
git commit -qm "record ledger"

printf '=== 初始：%s 个文件全部汉化并记账 ===\n\n' "$(wc -l < "$WORK/cand.txt" | tr -d ' ')"

for r in $(seq 1 "$ROUNDS"); do
  # ---------- 上游改动：改 2 个文件，每 5 轮加一个新文件，每 7 轮删一个 ----------
  cd "$UP" || exit 1
  changed=()
  for _ in 1 2; do
    n=$(( (RANDOM % 40) + 1 ))
    printf 'export function C%s() {\n  return <div>Save changes item %s rev %s</div>;\n}\n' "$n" "$n" "$r" > "src/f$n.tsx"
    changed+=("src/f$n.tsx")
  done
  if [ $(( r % 5 )) -eq 0 ]; then
    printf 'export function New%s() {\n  return <div>Save changes brand new %s</div>;\n}\n' "$r" "$r" > "src/new$r.tsx"
    changed+=("src/new$r.tsx")
  fi
  if [ $(( r % 7 )) -eq 0 ]; then
    d=$(( (RANDOM % 40) + 1 ))
    git rm -q -f --ignore-unmatch "src/f$d.tsx"
    changed+=("src/f$d.tsx")
  fi
  git add -A
  git commit -qm "upstream round $r"

  # 允许「本轮上游改动」+「上一轮被 stash 掉、本来就要重译」这两类文件暂时是英文
  allowed=("${changed[@]}" ${stash_pending[@]+"${stash_pending[@]}"})

  # ---------- fork 同步：与 localize-zh.yml 共用 merge-upstream.sh ----------
  cd "$FORK" || exit 1
  git remote remove upstream >/dev/null 2>&1 || true
  git remote add upstream "$UP"
  git fetch --no-tags upstream main >/dev/null 2>&1
  RUNNER_TEMP="$WORK" bash "$SRC/.github/scripts/merge-upstream.sh" FETCH_HEAD >/dev/null

  # 不变量 1：未被上游碰过的文件必须还是中文
  lost=0
  for f in src/*.tsx; do
    case " ${allowed[*]} " in
      *" $f "*) continue ;;
    esac
    if grep -q "Save changes" "$f" 2>/dev/null; then
      lost=$((lost + 1))
    fi
  done
  [ "$lost" -eq 0 ] || problem "第 $r 轮：合并后 $lost 个未被上游改动过的文件退回了英文"

  # ---------- 扫描 + 账本排队 ----------
  candidates > "$WORK/cand.txt"
  candidate_lines > "$WORK/lines.txt"
  queue_ledger > "$WORK/stats.json" 2>/dev/null
  queued=$(wc -l < "$WORK/queue.txt" | tr -d ' ')

  # 不变量 2：队列里不应出现未被上游改动的文件
  extra=0
  while IFS= read -r q; do
    [ -n "$q" ] || continue
    case " ${allowed[*]} " in
      *" $q "*) ;;
      *) extra=$((extra + 1)) ;;
    esac
  done < "$WORK/queue.txt"
  [ "$extra" -eq 0 ] || problem "第 $r 轮：队列里有 $extra 个未被上游改动的文件（重复翻译）"

  # 不变量 2b：上一轮因 pre-commit 失败被 stash 掉的文件，这一轮必须重新入队
  for pending in ${stash_pending[@]+"${stash_pending[@]}"}; do
    grep -qxF "$pending" "$WORK/queue.txt" ||
      problem "第 $r 轮：上一轮未提交的 $pending 没有重新入队（改动被永久丢弃）"
  done
  stash_pending=()

  # ---------- 翻译并记账 ----------
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    perl -pi -e 's/>Save changes ([^<]*)</>保存更改 $1</' "$f" 2>/dev/null || true
  done < "$WORK/queue.txt"
  if [ -s "$WORK/queue.txt" ]; then
    node .github/scripts/i18n-ledger.mjs record --status clean \
      --files "$WORK/queue.txt" --hits "$WORK/lines.txt" >/dev/null || true
  fi
  if [ $(( r % 9 )) -eq 0 ]; then
    # 注入扰动：模拟 pre-commit 校验失败。工作流的做法是 stash 掉本批改动后跳过，
    # 这里照做，并记录下这批文件，下一轮断言它们会重新入队。
    while IFS= read -r f; do
      [ -n "$f" ] || continue
      stash_pending+=("$f")
    done < "$WORK/queue.txt"
    git stash push --include-untracked -m "bad-batch-r$r" >/dev/null 2>&1 || true
    printf '轮 %3s: 注入 pre-commit 失败 → stash 跳过（待下一轮重新入队 %s 个）\n' \
      "$r" "${#stash_pending[@]}"
  else
    git add -A
    git diff --cached --quiet || git commit -qm "translate round $r"
  fi

  # 不变量 3：翻译后不应再有英文候选（对应工作流的 remaining=0 → 收尾打镜像）。
  # 注入了 pre-commit 失败的那一轮除外：改动被 stash 掉，本来就该还留在队列里。
  if [ "${#stash_pending[@]}" -eq 0 ]; then
    left=$(candidates | wc -l | tr -d ' ')
    [ "$left" -eq 0 ] || problem "第 $r 轮：翻译后仍有 $left 个文件命中英文扫描"
  fi

  # ---------- 收尾压缩：与「压缩为单个提交并强推」同一套逻辑 ----------
  git fetch --no-tags upstream main >/dev/null 2>&1
  tip="$(git rev-parse FETCH_HEAD)"
  git add -A
  tree="$(git write-tree)"
  sq="$(git commit-tree "$tree" -p "$tip" -m "snapshot round $r")"
  git update-ref refs/heads/main "$sq"

  # 不变量 4：快照恰好领先上游 1 个提交、落后 0 个
  ahead=$(git rev-list --count "$tip"..main)
  behind=$(git rev-list --count main.."$tip")
  [ "$ahead" = "1" ] || problem "第 $r 轮：快照不是领先上游 1 个提交（ahead=$ahead）"
  [ "$behind" = "0" ] || problem "第 $r 轮：落后上游 $behind 个提交"

  total=$(find src -name '*.tsx' | wc -l | tr -d ' ')
  printf '轮 %3s: 上游改动 %s | 入队 %s | 译文丢失 %s | 文件 %s | ahead=%s behind=%s\n' \
    "$r" "${#changed[@]}" "$queued" "$lost" "$total" "$ahead" "$behind"
done

# ---------- 附加验证：推送冲突与强推保护（与工作流里那几段逻辑一一对应） ----------
printf '\n--- 推送/强推保护验证 ---\n'
SAFE="$WORK/safety"
git init -q --bare "$SAFE/remote.git"
git clone -q "$SAFE/remote.git" "$SAFE/work" 2>/dev/null || true
cd "$SAFE/work" || exit 1
git config user.email a@example.com
git config user.name a
printf 'base\n' > base.txt
git add -A
git commit -qm base
git push -q origin HEAD:main
git clone -q "$SAFE/remote.git" "$SAFE/other" 2>/dev/null || true
cd "$SAFE/other" || exit 1
git config user.email b@example.com
git config user.name b

# A) 批次推送被拒 → merge-remote → 重试（localize-zh.yml）
mkdir -p "$SAFE/work/.github/scripts"
cp "$SRC/.github/scripts/merge-remote.sh" "$SRC/.github/scripts/protect-workflows.sh" \
  "$SRC/.github/scripts/stage-worktree.sh" "$SAFE/work/.github/scripts/"
git -C "$SAFE/work" add .github/scripts
git -C "$SAFE/work" commit -qm helpers
git -C "$SAFE/work" push -q origin main
git -C "$SAFE/other" pull -q --ff-only origin main
printf 'ours\n' > ours.txt
git add -A
git commit -qm ours
cd "$SAFE/work" || exit 1
printf 'theirs\n' > theirs.txt
git add -A
git commit -qm theirs
cd "$SAFE/other" || exit 1
git push -q origin HEAD:main
cd "$SAFE/work" || exit 1
if git push -q origin HEAD:main 2>/dev/null; then
  problem "推送冲突验证：第一次推送竟然成功了，说明用例没有真的制造冲突"
fi
if ! (cd "$SAFE/work" && RUNNER_TEMP="$SAFE" bash "$SRC/.github/scripts/merge-remote.sh" main >/dev/null); then
  problem "推送冲突验证：merge-remote 执行失败"
fi
git push -q origin HEAD:main >/dev/null 2>&1 ||
  problem "推送冲突验证：merge-remote 之后仍然推不上去"
for f in ours.txt theirs.txt; do
  git cat-file -e "HEAD:$f" 2>/dev/null ||
    problem "推送冲突验证：merge-remote 之后 $f 丢了"
done
printf '  ✓ 推送被拒 → merge-remote → 重试成功，双方文件都在\n'

# B) 远端在压缩前已被别人推进 → 守卫必须放弃压缩（localize-zh.yml:870-876）
cd "$SAFE/other" || exit 1
git pull -q --rebase origin main >/dev/null 2>&1
printf 'foreign\n' > foreign.txt
git add -A
git commit -qm foreign
git push -q origin HEAD:main || problem "强推保护验证：B 的并发提交没能推上去（用例自身有问题）"
cd "$SAFE/work" || exit 1
git fetch -q origin main
remote_tip="$(git rev-parse FETCH_HEAD)"
head_sha="$(git rev-parse HEAD)"
if [ "$remote_tip" != "$head_sha" ] && ! git merge-base --is-ancestor "$remote_tip" HEAD; then
  printf '  ✓ 远端已变化 → 守卫判定放弃压缩（不强推覆盖）\n'
else
  problem "强推保护验证：远端已被别人推进，守卫却没有判定放弃（remote_tip=${remote_tip:0:7} HEAD=${head_sha:0:7}）"
fi

# C) fetch 之后远端又被推进 → force-with-lease 必须拒绝（localize-zh.yml:878-888）
cd "$SAFE/other" || exit 1
git pull -q --rebase origin main >/dev/null 2>&1
printf 'race\n' > race.txt
git add -A
git commit -qm race
git push -q origin HEAD:main || problem "强推保护验证：C 的并发提交没能推上去（用例自身有问题）"
cd "$SAFE/work" || exit 1
lease_out="$(git push --force-with-lease origin HEAD:main 2>&1 || true)"
if printf '%s' "$lease_out" | grep -q "rejected\|stale info"; then
  printf '  ✓ fetch 之后的并发推送被 force-with-lease 拒绝\n'
else
  problem "强推保护验证：fetch 之后的并发推送没有被租约挡住（输出：$(printf '%s' "$lease_out" | head -1)）"
fi
remote_intact=1
for f in foreign.txt race.txt; do
  git -C "$SAFE/remote.git" cat-file -e "main:$f" 2>/dev/null ||
    { problem "强推保护验证：远端上的 $f 被覆盖掉了"; remote_intact=0; }
done
[ "$remote_intact" = "1" ] && printf '  ✓ 远端内容未被覆盖\n'

printf '\n==============================================\n'
printf '轮数：%s    问题数：%s\n' "$ROUNDS" "$fail"
if [ "$fail" -gt 0 ]; then
  printf ' - %s\n' "${problems[@]}" | head -20
  exit 1
fi
printf '全部检查通过：无翻译丢失、无重复翻译、无残留英文、单提交快照稳定，\n'
printf '提交失败会重新入队，推送冲突与强推保护行为符合预期。\n'
