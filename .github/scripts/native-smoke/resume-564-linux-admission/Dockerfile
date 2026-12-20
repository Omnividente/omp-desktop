ARG NOBLE_REF
FROM ${NOBLE_REF}
# Signed Noble package indexes are the authentication boundary, not HTTP TLS.
# Use only the keyring from the independently pinned official image.
RUN set -eu; \
    k=/usr/share/keyrings/ubuntu-archive-keyring.gpg; test -s "$k"; \
    printf '%s\n' \
      "deb [arch=amd64 signed-by=$k] http://archive.ubuntu.com/ubuntu noble main universe" \
      "deb [arch=amd64 signed-by=$k] http://archive.ubuntu.com/ubuntu noble-updates main universe" \
      "deb [arch=amd64 signed-by=$k] http://security.ubuntu.com/ubuntu noble-security main universe" > /tmp/probe.sources.list; \
    apt() { apt-get -o Dir::Etc::sourcelist=/tmp/probe.sources.list -o Dir::Etc::sourceparts=- \
        -o Acquire::AllowInsecureRepositories=false -o Acquire::AllowDowngradeToInsecureRepositories=false \
        -o APT::Get::AllowUnauthenticated=false -o Acquire::Check-Valid-Until=true "$@"; }; \
    apt -o APT::Update::Error-Mode=any update; \
    DEBIAN_FRONTEND=noninteractive apt -y --no-install-recommends install \
      python3 python3-gi gir1.2-gtk-3.0 gir1.2-atspi-2.0 at-spi2-core dbus-daemon \
      xvfb xauth x11-utils openbox wmctrl iproute2 bubblewrap fonts-dejavu-core \
      webkit2gtk-driver libwebkit2gtk-4.1-0; \
    groupadd --gid 10001 proof; \
    useradd --uid 10001 --gid 10001 --no-create-home --home-dir /nonexistent proof; \
    rm -rf /var/lib/apt/lists/* /tmp/probe.sources.list
COPY --chmod=0444 probe.py inner.sh /opt/admission/
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
USER 10001:10001
ENTRYPOINT ["/bin/bash","/opt/admission/inner.sh"]
