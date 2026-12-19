#!/usr/bin/env bash
set -euo pipefail
head=1d5d6f94e6bfd7080a597e6a23d92cd015c6d59b; base=a7ae5e1735ea3fa4fe1b70c7afad2b2ac3895e70; tree=bcdeb6f1c869f59a20c419c4a09756d7352abd20
proof=.github/native-554-resume; workflow=.github/workflows/native-554-resume.yml
test "$RUNNER_ENVIRONMENT/$RUNNER_ARCH/$GITHUB_ACTIONS" = github-hosted/X64/true
test "$GITHUB_REPOSITORY/$GITHUB_REF/$GITHUB_EVENT_NAME/$GITHUB_RUN_ATTEMPT" = Omnividente/omp-desktop/refs/heads/dot/proof-554-resume/push/1
test "$(git rev-parse HEAD)" = "$GITHUB_SHA" && test "$(git show -s --format=%P HEAD)" = "fc92c54ffc40d2c4cbeda3b9dc699e502d0e31b2"
test "$(git show -s --format=%P fc92c54ffc40d2c4cbeda3b9dc699e502d0e31b2)" = "$head"
test "$(git rev-parse "$head^{tree}")" = "$tree"
test "$(git ls-remote --heads origin main | cut -f1)" = "$base"
test "$(git ls-remote origin refs/pull/554/head | cut -f1)" = "$head"
test -z "$(git status --porcelain --untracked-files=all)"
test "$(git diff --name-status --no-renames "$head" HEAD | wc -l)" = 16
while IFS=$'\t' read -r status name; do
 test "$status" = A
 case "$name" in ".github/workflows/native-554-resume.yml"|".github/native-554-resume/probe.py"|".github/native-554-resume/native_common.py"|".github/native-554-resume/linux_identity.py"|".github/native-554-resume/linux-offline.sh"|".github/native-554-resume/windows_native.py"|".github/native-554-resume/win_job.py"|".github/native-554-resume/OwnedWebView.cs"|".github/native-554-resume/check-driver.ps1"|".github/native-554-resume/prepare-smoke.ps1"|".github/native-554-resume/dom.js"|".github/native-554-resume/receiver.rs"|".github/native-554-resume/scenario.py"|".github/native-554-resume/native554.py"|".github/native-554-resume/check_result.py"|".github/native-554-resume/admit-source.sh") :;; *) exit 3;; esac
done < <(git diff --name-status --no-renames "$head" HEAD)
tmp="$RUNNER_TEMP"; if [[ "$RUNNER_OS" == Windows ]]; then tmp="$(cygpath -u "$tmp")"; fi
scratch="$(mktemp -d "$tmp/omp554-source.XXXXXX")"; mkdir "$scratch/app" "$tmp/omp547-receipts"
git -c tar.umask=0002 archive --format=tar "$head" > "$scratch/source.tar"; archive="$(sha256sum "$scratch/source.tar" | cut -d' ' -f1)";tar -xf "$scratch/source.tar" -C "$scratch/app"
git ls-tree -r --name-only -z "$tree" > "$scratch/paths"; (cd "$scratch/app"; xargs -0 sha256sum < "$scratch/paths") > "$scratch/source-files.sha256"
test ! -e "$scratch/app/$proof" && test ! -e "$scratch/app/$workflow"
if [[ "$RUNNER_OS" == Windows ]]; then scratch="$(cygpath -w "$scratch")"; fi
printf 'OMP_547_SOURCE_ROOT=%s\nOMP_547_SOURCE_ARCHIVE_SHA=%s\n' "$scratch" "$archive" >> "$GITHUB_ENV"
