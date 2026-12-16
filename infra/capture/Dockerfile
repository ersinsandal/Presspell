FROM node:22.19.0-bookworm-slim@sha256:4a4884e8a44826194dff92ba316264f392056cbe243dcc9fd3551e71cea02b90
RUN apt-get update && apt-get install -y --no-install-recommends chromium libseccomp-dev gcc libc6-dev fonts-noto-core ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/capture
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY no-network.c boundary.mjs boundary-check.mjs worker.mjs smoke.mjs ./
RUN gcc -O2 -Wall -Wextra -Werror no-network.c -lseccomp -o /usr/local/bin/capture-no-network && rm no-network.c && mkdir /capture-jobs && chown node:node /capture-jobs
USER node
ENTRYPOINT ["/usr/local/bin/capture-no-network", "node"]
CMD ["/opt/capture/boundary-check.mjs"]
