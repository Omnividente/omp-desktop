# Private admission probe, not #564 acceptance

Local checks: `/usr/bin/python3 -B -m unittest -v`; passive only:
`/usr/bin/python3 -I -B probe.py` (exit 78; no browser, GTK, or sockets started).

A later separately reviewed launcher may invoke `--inert-check --outer-netns
'<observed outer net namespace>' --display-root /tmp/<private-root>
--xvfb-pid <owned PID> --bus-pid <owned PID>` in an Ubuntu 24.04 x64 container.
The launcher must verify the pinned signed-package image and actual hosted
runner/outer `docker inspect` facts: `--network=none --ipc=private
--cap-drop=ALL --security-opt=no-new-privileges --read-only --user 10001:10001`,
only fresh private tmpfs for writable state, no host mounts/ports/sockets or
credentials. The supplied outer namespace is a read-back, not an attestation.
Provide matching official WebKitGTK/driver, MiniBrowser, GTK3 and Atspi GIR,
at-spi2-core, xprop, wmctrl, Xvfb, dbus-daemon, iproute2 and private Openbox.
Set matching DISPLAY/XAUTHORITY/DBUS_SESSION_BUS_ADDRESS; use private 0700 root,
0600 Xauth, owned `unix:path=<root>/bus`, and Xvfb `-nolisten tcp -auth <xauth>`.
No shared profile, no dependency installation initiated by this probe.
If packaged MiniBrowser cannot start with only the stock `--automation`
flag and outer policy unchanged, stop. The probe does not attest a nested
WebKit process sandbox, nor force-enable or disable it.

The only application observer is stock MiniBrowser on a local marker page.
The only GTK action is one AT-SPI click on the revalidated real OK button of
the synthetic positive-control dialog; no key, coordinates or active-window
clicks. Negative controls require the same title/text on foreign PID plus
wrong-text target to remain alive without a response. Driver and synthetic
processes are torn down inside the probe; the launcher owns and must verify final
shutdown of private Xvfb, D-Bus, Openbox, sockets, and the container.

The result never confers guest attestation or authorizes #564. It records
default WebKit policy (not independently proved sandbox internals), namespace
inside the container (not host isolation), and no product or CLI execution.
## Private candidate for one hosted admission run

This reviewed-candidate workflow has the exact Noble amd64 registry manifest
and config pins in source and the outer helper. The checked raw registry chain
and Docker Official Images repository metadata corroborate the *child* and
config digests only; neither aggregate index is pinned. These are registry
TLS/provenance and content-address checks, not publisher signatures. Official
Noble APT package metadata is separately authenticated by signed indexes and
the pinned image's Ubuntu archive keyring; versions are observed, not pre-pinned.

Do not push unless a separate coordinator has independently verified the
activation commit, full tree, workflow blob, and old ref and authorized this
one admission receipt. The reserved branch is `dot/proof-564-linux-admission`
anchored at `f2da400bb7b0353009ac4d70776d575d163f18fe`. Only a single push of
the reviewed sole child and attempt 1 qualify. There is no dispatch or PR entry.

The online stock hosted runner stages only the three necessary build files;
there is no persisted CI cache, image upload or external provider. Inspect
before and after the network-none container, use only private bounded tmpfs
and no user/host bind mounts, ports or forwarded credentials. Before starting
any inert child the direct entrypoint must itself be PID 1. The runtime
receipt is positive only for outer-container synthetic admission, never an
offline VM, nested WebKit sandbox attestation, guest attestation, Desktop or
OMP execution, or #564 native acceptance. Only bounded JSON is uploaded.
