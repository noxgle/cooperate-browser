FROM ubuntu:24.04
# ffstack: Firefox ESR + native MCP host in one Linux container.
# GUI goes to the host X server (:0); agent bridge stays on the host and
# talks over --network host (127.0.0.1:8765/8767, no port publishing).
# Build arg ESR_VER pins the browser (stability policy).
ARG ESR_VER=140.16.0
ARG WS_PORT=8765
ARG TCP_PORT=8767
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

# Everything (bridge included) baked: the MCP entrypoint is
#   docker exec -i <container> node /opt/ffmcp-bridge/dist/src/index.js
# Build context is the REPO ROOT (see docker/docker-compose.yml).
COPY native/extension /opt/ffmcp/extension
COPY native/host.py /opt/ffmcp/host.py
COPY native/docker/policies.json /opt/firefox-esr/distribution/policies.json
COPY native/docker/entrypoint.sh /opt/ffmcp/entrypoint.sh
COPY native/docker/user.js /opt/ffmcp/profile-template/user.js
# Per-stack ws port (parallel stacks each get their own channel; default 8765).
RUN sed -i "s/__WS_PORT__/${WS_PORT}/g" /opt/ffmcp/extension/background.js \
 && grep -q "127.0.0.1:${WS_PORT}" /opt/ffmcp/extension/background.js
RUN python3 -c "import zipfile,os; z=zipfile.ZipFile('/opt/ffmcp/extension.xpi','w',zipfile.ZIP_DEFLATED); [z.write(os.path.join(r,f),os.path.relpath(os.path.join(r,f),'/opt/ffmcp/extension')) for r,_,fs in os.walk('/opt/ffmcp/extension') for f in fs]"
# Node 20 binary (no apt-repo roundtrip) + baked MCP bridge.
RUN curl -fsSL -o /tmp/node.tar.xz https://nodejs.org/dist/v20.20.2/node-v20.20.2-linux-x64.tar.xz \
 && tar xf /tmp/node.tar.xz -C /opt && mv /opt/node-v20.20.2-linux-x64 /opt/node \
 && rm -f /tmp/node.tar.xz && /opt/node/bin/node --version
ENV PATH=/opt/node/bin:$PATH
COPY package.json package-lock.json tsconfig.json /opt/ffmcp-bridge/
COPY src /opt/ffmcp-bridge/src
RUN cd /opt/ffmcp-bridge && npm ci --no-audit --no-fund \
 && npm run build && test -f dist/src/index.js && test -f dist/src/mcp/server.js; \
    chown -R ubuntu:ubuntu /opt/ffmcp-bridge
RUN chmod +x /opt/ffmcp/entrypoint.sh \
 && mkdir -p /home/ubuntu/esr-shared && chown -R ubuntu:ubuntu /home/ubuntu /opt/ffmcp

# Dev: bind-mount ./native over /opt/ffmcp-src? No — image is the artifact.
# For live iteration use the host-native path instead (native/README.md).
USER ubuntu
ENV HOME=/home/ubuntu MOZ_NO_REMOTE=1 \
    FF_PROFILE_DIR=/home/ubuntu/esr-shared \
    FF_NATIVE_WS_PORT=${WS_PORT} FF_NATIVE_TCP_PORT=${TCP_PORT}
VOLUME /home/ubuntu/esr-shared
ENTRYPOINT ["/opt/ffmcp/entrypoint.sh"]
