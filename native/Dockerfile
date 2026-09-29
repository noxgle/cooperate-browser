FROM ubuntu:24.04
# ffstack: Firefox ESR + native MCP host in one Linux container.
# GUI goes to the host X server (:0); agent bridge stays on the host and
# talks over --network host (127.0.0.1:8765/8767, no port publishing).
# Build arg ESR_VER pins the browser (stability policy).
ARG ESR_VER=140.16.0
ARG DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 python3-websockets bzip2 xz-utils ca-certificates curl \
    libgtk-3-0 libdbus-glib-1-2 libxt6 libx11-xcb1 libasound2t64 \
    fonts-dejavu-core wmctrl x11-utils \
 && rm -rf /var/lib/apt/lists/* \


# ESR straight from Mozilla (tar.xz first, tar.bz2 fallback — like install-esr.sh).
RUN set -e; \
    for ext in tar.xz tar.bz2; do \
      if curl -fsSL --retry 3 -o /tmp/esr.pkg \
        "https://download-installer.cdn.mozilla.net/pub/firefox/releases/${ESR_VER}esr/linux-x86_64/en-US/firefox-${ESR_VER}esr.${ext}"; then \
        echo "ESR package: ${ext}"; break; \
      fi; \
    done; \
    test -s /tmp/esr.pkg; \
    mkdir -p /opt && tar xf /tmp/esr.pkg -C /opt && mv /opt/firefox /opt/firefox-esr \
 && rm -f /tmp/esr.pkg && /opt/firefox-esr/firefox --version

# Extension (baked; policies force-install it, no AMO, no clicks).
# Build context is native/ (see docker/docker-compose.yml).
COPY extension /opt/ffmcp/extension
COPY host.py /opt/ffmcp/host.py
COPY docker/policies.json /opt/firefox-esr/distribution/policies.json
COPY docker/entrypoint.sh /opt/ffmcp/entrypoint.sh
COPY docker/user.js /opt/ffmcp/profile-template/user.js
RUN python3 -c "import zipfile,os; z=zipfile.ZipFile('/opt/ffmcp/extension.xpi','w',zipfile.ZIP_DEFLATED); [z.write(os.path.join(r,f),os.path.relpath(os.path.join(r,f),'/opt/ffmcp/extension')) for r,_,fs in os.walk('/opt/ffmcp/extension') for f in fs]"
RUN chmod +x /opt/ffmcp/entrypoint.sh \
 && mkdir -p /home/ubuntu/esr-shared && chown -R ubuntu:ubuntu /home/ubuntu /opt/ffmcp

# Dev: bind-mount ./native over /opt/ffmcp-src? No — image is the artifact.
# For live iteration use the host-native path instead (native/README.md).
USER ubuntu
ENV HOME=/home/ubuntu MOZ_NO_REMOTE=1 \
    FF_PROFILE_DIR=/home/ubuntu/esr-shared \
    FF_NATIVE_WS_PORT=8765 FF_NATIVE_TCP_PORT=8767
VOLUME /home/ubuntu/esr-shared
ENTRYPOINT ["/opt/ffmcp/entrypoint.sh"]
