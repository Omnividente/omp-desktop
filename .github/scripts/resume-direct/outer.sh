#!/bin/bash
# Called only by the separately reviewed branch-specific one-shot workflow, as the normal hosted runner.
# No production signing, secrets, caches from other jobs, or workflow dispatch.
set -euo pipefail
umask 077
export PATH="$PATH" GIT_CONFIG_NOSYSTEM=1
anchor=06d092ce2677e8c2136b13597d624edb3e5e65a7
tree=6d0705df4763e1f62eee61bde25335c4fc2d6e2a
cli_sum=9cd33b371410ebbffb362b85fe7243161371a7c3810ce663a2216bc57e8e1936
host_sum=1d25ab7debb48bc8111e5b3010aab1346c2588b21cfbc61726790db879fdf74e
entry=.github/scripts/resume-direct
test "${GITHUB_ACTIONS:-}/${RUNNER_ENVIRONMENT:-}/${RUNNER_OS:-}/${RUNNER_ARCH:-}" = true/github-hosted/Linux/X64
test "${GITHUB_REPOSITORY:-}/${GITHUB_EVENT_NAME:-}/${GITHUB_RUN_ATTEMPT:-}" = Omnividente/omp-desktop/push/1
test "$GITHUB_REF" = refs/heads/dot/proof-resume-r3-pilot1
[[ "$GITHUB_RUN_ID" =~ ^[1-9][0-9]{0,20}$ && "$GITHUB_SHA" =~ ^[0-9a-f]{40}$ ]]
# Do not install dependencies or perform privileged run actions on unsupported hosts.
test "$(. /etc/os-release && printf '%s:%s' "$ID" "$VERSION_ID")" = ubuntu:24.04
test "$(uname -m)" = x86_64
test "$(id -u)" -ne 0
test "$(pwd -P)" = "$(realpath "$GITHUB_WORKSPACE")"
test "$(git rev-parse HEAD)" = "$GITHUB_SHA"
test "$(git show -s --format=%P HEAD)" = "$anchor"
test "$(git rev-parse "$anchor^{tree}")" = "$tree"
test "$(git status --porcelain --untracked-files=normal)" = ""
# Validate push envelope too, rather than relying solely on job condition.
python3 - "$GITHUB_EVENT_PATH" "$GITHUB_SHA" "$anchor" <<'PY'
import os,json,sys
e=json.load(open(sys.argv[1])); assert e['ref']==os.environ['GITHUB_REF'] and e['before']==sys.argv[3] and e['after']==sys.argv[2] and all(e.get(k) is False for k in ('deleted','created','forced')) and e['repository']['full_name']=='Omnividente/omp-desktop'
PY
# Restrict the witness commit to these added infrastructure paths (activation tree is verified externally).
expected="$(printf 'A\t%s\n' "$entry/guards.mjs" "$entry/host-admission.mjs" "$entry/gui.sh" "$entry/journal.mjs" "$entry/journal.test.mjs" "$entry/linux-direct.mjs" "$entry/models.yml" "$entry/outer.sh" "$entry/witness.test.mjs" '.github/workflows/native-resume-r3-pilot.yml' | LC_ALL=C sort)"
actual="$(git diff --no-renames --name-status "$anchor" "$GITHUB_SHA" | LC_ALL=C sort)"; test "$actual" = "$expected"
test "$(node --version)" = v22.22.2
node --test "$entry/journal.test.mjs" "$entry/witness.test.mjs"
t="$(mktemp -d "$RUNNER_TEMP/r3-build-XXXXXXXX")"; b="$t/product"; out="$t/target"
sum() { sha256sum -- "$1" | cut -d' ' -f1; }
nodebin="$(realpath "$(command -v node)")"; node_sum="$(sum "$nodebin")"
mkdir -m700 "$RUNNER_TEMP/r3-evidence"
evidence="$RUNNER_TEMP/r3-evidence/result.json"
stage=pilot-setup
outer_pid=$BASHPID
fallback(){
  [[ $BASHPID == "$outer_pid" ]] || return 0
  trap - EXIT
  # Never manufacture a pass or overwrite the publisher. Fixed labels only.
  if [[ ! -e "$evidence" ]]; then
    case "$stage" in pilot-setup|pilot-service|product-build-or-seal|native-service) ;; *) stage=unknown ;; esac
    ( set -o noclobber; printf '{"status":"blocked-or-failed","scope":"Linux direct compatibility only","reason":"%s-incomplete"}\n' "$stage" >"$evidence" ) || :
    exit 1
  fi
}
trap fallback EXIT
fresh_seal() {
# Namespace IDs come from privileged outer; never allow the unprivileged probe to read host /proc/1/ns/net.
main_ns="$(sudo -n /usr/bin/readlink /proc/1/ns/net)"
test "$main_ns" = "$(readlink /proc/self/ns/net)"; [[ "$main_ns" =~ ^net:\[[0-9]+\]$ ]]
uid=62020
# A missing entry is the expected return code, not an arbitrary command failure.
for db in passwd group; do
  if getent "$db" "$uid" >/dev/null; then exit 1; else test "$?" -eq 2; fi
done
if pgrep -u "$uid" >/dev/null; then exit 1; else test "$?" -eq 1; fi
# Stage newly built executable and pinned dependencies in a newly-created, root-owned immutable input tree.
seal="$(sudo -n /usr/bin/mktemp -d /var/tmp/omp-r3-XXXXXXXX)"; [[ "$seal" =~ ^/var/tmp/omp-r3-[A-Za-z0-9]{8}$ ]]
sudo -n /usr/bin/chmod 0755 "$seal"
printf 'root:x:0:0:root:/root:/bin/false\nwitness:x:62020:62020:isolated runner:/tmp/private-home:/bin/false\n' >"$t/passwd"
printf 'root:x:0:\nwitness:x:62020:\n' >"$t/group"
printf 'passwd: files\ngroup: files\nhosts: files\n' >"$t/nsswitch.conf"
printf '127.0.0.1 localhost\n::1 localhost\n' >"$t/hosts"
tr -d '-' </proc/sys/kernel/random/uuid >"$t/machine-id"
for name in passwd group nsswitch.conf hosts machine-id; do sudo -n /usr/bin/install -m0444 -- "$t/$name" "$seal/$name"; done
for name in gui.sh host-admission.mjs guards.mjs journal.mjs; do sudo -n /usr/bin/install -m0444 -- "$entry/$name" "$seal/$name"; done
sudo -n /usr/bin/install -m0555 "$nodebin" "$seal/node"
test "$(sum "$seal/node")" = "$node_sum"
}
run_service() {
local mode="$1"
case "$mode" in pilot|native) ;; *) exit 1 ;; esac
unit="omp-r3-${GITHUB_RUN_ID}-$mode.service"
# A fresh case identity and dedicated cgroup. systemd kills the entire group on timeout/cancel and bwrap's PID namespace dies with its init.
test ! -e "/sys/fs/cgroup/system.slice/$unit"
on_cancel(){ sudo -n systemctl stop "$unit" >/dev/null 2>&1 || :; exit 1; }
trap on_cancel TERM INT HUP
rc=0
sudo -n systemd-run --unit="$unit" --quiet --wait --collect --pipe -p KillMode=control-group -p RuntimeMaxSec=200 -p TimeoutStopSec=7 \
  /usr/bin/env -i PATH=/usr/bin:/bin /usr/bin/bwrap --die-with-parent --new-session --unshare-net --unshare-pid --unshare-ipc --unshare-uts \
  --clearenv --cap-drop ALL --cap-add CAP_SETUID --cap-add CAP_SETGID --cap-add CAP_SETPCAP \
  --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/sbin /sbin --symlink usr/lib /lib --symlink usr/lib64 /lib64 \
  --dir /etc --ro-bind /etc/fonts /etc/fonts --ro-bind /etc/ld.so.cache /etc/ld.so.cache --ro-bind /usr/lib/os-release /etc/os-release \
  --ro-bind "$seal/passwd" /etc/passwd --ro-bind "$seal/group" /etc/group --ro-bind "$seal/hosts" /etc/hosts --ro-bind "$seal/nsswitch.conf" /etc/nsswitch.conf \
  --ro-bind "$seal/machine-id" /etc/machine-id --dir /run --dir /var --dir /var/lib --dir /var/lib/dpkg --ro-bind /var/lib/dpkg/status /var/lib/dpkg/status --symlink /run /var/run --dir /home --dir /root --proc /proc --dev /dev --perms 01777 --tmpfs /tmp \
  --ro-bind "$seal" /case --chdir /tmp --setenv PATH /usr/bin:/bin --setenv HOME /tmp/private-home --setenv XDG_RUNTIME_DIR /tmp/user-runtime \
  --setenv LANG C.UTF-8 --setenv GITHUB_SHA "$GITHUB_SHA" --setenv GITHUB_RUN_ID "$GITHUB_RUN_ID" --setenv MAIN_NETNS "$main_ns" \
  /usr/bin/setpriv --reuid=62020 --regid=62020 --clear-groups --bounding-set=-all --inh-caps=-all --ambient-caps=-all --no-new-privs \
  /bin/bash /case/gui.sh "$mode" </dev/null >"$t/$mode.out" 2>"$t/$mode.errors" || rc=$?
trap - TERM INT HUP
# Never publish inner success if service/cgroup cleanup, return status, receipts, or contained runtime failed.
clean=true
for _ in {1..20}; do
  listed="$(sudo -n systemctl list-units --all --no-legend --plain "$unit")" || { clean=false; break; }
  test -n "$listed" || break
  sleep .25
done
if test -n "${listed:-}"; then clean=false; sudo -n systemctl stop "$unit" >/dev/null 2>&1 || :; fi
if test -e "/sys/fs/cgroup/system.slice/$unit/cgroup.events" && ! grep -Fxq 'populated 0' "/sys/fs/cgroup/system.slice/$unit/cgroup.events"; then clean=false; fi
if pgrep -u "$uid" >/dev/null; then clean=false; else test "$?" -eq 1 || clean=false; fi
# Do not upload or pass diagnostics. Convert only a consecutive prefix of three
# fixed markers in the first 8 KiB of private stderr to a number.
phase="$(dd if="$t/$mode.errors" bs=8192 count=1 status=none |
  LC_ALL=C awk '$0=="OMP588_PHASE_GUI" && p==0{p=1} $0=="OMP588_PHASE_X_READY" && p==1{p=2} $0=="OMP588_PHASE_BUS_READY" && p==2{p=3} END{print p+0}')"
}

# Same unit recipe and UID; pilot has no app, CLI, product checkout or build receipt.
fresh_seal
printf '{"kind":"facility-pilot","run":"%s","witness":"%s"}\n' "$GITHUB_RUN_ID" "$GITHUB_SHA" >"$t/pilot.json"
sudo -n /usr/bin/install -m0444 "$t/pilot.json" "$seal/pilot.json"
stage=pilot-service
run_service pilot
# This verifier returns nonzero and writes only a bounded failure if anything was
# missing. A good pilot writes no user-facing result and can never accept product.
node "$entry/guards.mjs" --pilot-verify "$t/pilot.out" "$rc" "$clean" "$phase" "$evidence"
stage=product-build-or-seal
test ! -e "$b"; test ! -e "$out"
git worktree add --quiet --detach "$b" "$anchor"
test "$(git -C "$b" rev-parse 'HEAD^{tree}')" = "$tree"
test "$(git -C "$b" ls-files --others --exclude-standard)" = ""
test "$(git -C "$b" ls-files --others --ignored --exclude-standard)" = ""
test ! -e "$b/node_modules"; test ! -e "$b/dist"; test ! -e "$b/src-tauri/target"
# No old native target (including ignored files); build exclusively into a new private directory.
mkdir -m700 "$out"
(
  cd "$b"
  export CARGO_TARGET_DIR="$out" CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0
  npm ci --no-fund --no-audit
  npm run build
  cargo +stable build --locked --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol
)
test "$(git -C "$b" rev-parse HEAD)" = "$anchor"; test "$(git -C "$b" status --porcelain --untracked-files=normal)" = ""
test -f "$out/debug/omp-desktop"; test ! -L "$out/debug/omp-desktop"
desktop_sum="$(sum "$out/debug/omp-desktop")"
test "$(sum "$b/.github/scripts/native-smoke/host.mjs")" = "$host_sum"
# The pinned actual digest was independently verified against upstream's signed v19.8.11 release manifest.
curl --proto '=https' --proto-redir '=https' -fLsS --max-time 240 --max-filesize 388119056 -o "$t/omp" \
  https://github.com/can1357/oh-my-pi/releases/download/v19.8.11/omp-linux-x64
test "$(stat -c %s "$t/omp")" = 388119056; test "$(sum "$t/omp")" = "$cli_sum"
python3 - "$t/build.json" "$anchor" "$tree" "$desktop_sum" "$cli_sum" "$host_sum" "$node_sum" <<'PY'
import sys,json,os
p,sha,tree,desktop,cli,host,node=sys.argv[1:]
with open(p,'x') as f: json.dump(dict(version=2,sha=sha,tree=tree,desktop=desktop,cli=cli,host=host,node=node,run=os.environ['GITHUB_RUN_ID'],witness=os.environ['GITHUB_SHA']),f)
PY
# New seal, empty namespaces, fresh machine ID, fresh unit and unused UID; no pilot
# profile, marker or credentials cross the boundary. All original native checks rerun.
fresh_seal
sudo -n /usr/bin/install -m0444 -- "$t/build.json" "$seal/build.json"
for name in linux-direct.mjs models.yml; do sudo -n /usr/bin/install -m0444 -- "$entry/$name" "$seal/$name"; done
sudo -n /usr/bin/install -m0555 "$out/debug/omp-desktop" "$seal/desktop"
sudo -n /usr/bin/install -m0555 "$t/omp" "$seal/official-omp-v19.8.11"
sudo -n /usr/bin/install -m0444 "$b/.github/scripts/native-smoke/host.mjs" "$seal/host.mjs"
test "$(sum "$seal/desktop")" = "$desktop_sum"; test "$(sum "$seal/node")" = "$node_sum"
test "$(sum "$seal/official-omp-v19.8.11")" = "$cli_sum"; test "$(sum "$seal/host.mjs")" = "$host_sum"
cmp "$t/build.json" "$seal/build.json"
stage=native-service
run_service native
node "$entry/guards.mjs" --publish "$t/native.out" "$seal/build.json" "$rc" "$clean" "$RUNNER_TEMP/r3-evidence/result.json" "$phase"
