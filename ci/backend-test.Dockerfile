# Test image for the Jest suite — used only by ci/run-tests.sh, never deployed.
#
# Built from `git archive` of the committed files (see run-tests.sh), so what is tested is exactly what is
# committed: no node_modules, backups or local files from the build machine.
#
# Same base and Chromium/fonts/tzdata as the production backend image (backend/Dockerfile), so the browser
# specs render with the fonts the app's PDF export uses and dates follow Cairo time like production.
FROM node:20-alpine

RUN apk add --no-cache \
      tzdata \
      chromium \
      nss \
      freetype \
      harfbuzz \
      ca-certificates \
      ttf-dejavu \
      font-noto \
      font-noto-arabic

# The browser specs launch Puppeteer without arguments. As root inside a container Chromium refuses to start
# without --no-sandbox, and the default 64 MB /dev/shm crashes large pages — this wrapper adds both, so no spec
# needs a CI-only branch.
RUN printf '%s\n' '#!/bin/sh' \
      'for b in /usr/bin/chromium-browser /usr/bin/chromium; do' \
      '  [ -x "$b" ] && exec "$b" --no-sandbox --disable-dev-shm-usage "$@"' \
      'done' \
      'echo "chromium not found" >&2; exit 127' > /usr/local/bin/chromium-ci \
 && chmod +x /usr/local/bin/chromium-ci

# ⚠ ipv4first: 13 specs connect to «localhost:27017». Docker disables IPv6 in containers by default, so
# «localhost» → ::1 would be refused while mongod listens on 127.0.0.1.
ENV TZ=Africa/Cairo \
    CI=true \
    PUPPETEER_SKIP_DOWNLOAD=true \
    PUPPETEER_EXECUTABLE_PATH=/usr/local/bin/chromium-ci \
    NODE_OPTIONS="--dns-result-order=ipv4first --unhandled-rejections=warn"
# --unhandled-rejections=warn: all suites run in ONE process (--runInBand). Puppeteer logs browser messages that
# arrive after a browser spec has ended; the log call loads a module from a torn-down suite and rejects, and by
# default Node then kills the whole run with no report. As a warning it is printed and the run goes on — a
# failing test still fails its suite.

WORKDIR /repo/backend
COPY backend/package.json backend/package-lock.json ./
RUN npm install --legacy-peer-deps --no-audit --no-fund

# The specs also read the frontend files, the root scripts and the pipeline files (../../../ from backend/test).
COPY backend ./
COPY frontend/public ../frontend/public
# share-links.spec.ts compares the served paths in these files.
COPY frontend/scripts ../frontend/scripts
COPY frontend/nginx.conf frontend/Dockerfile ../frontend/
COPY scripts ../scripts
COPY ci ../ci
COPY Jenkinsfile Jenkins.deploy.groovy ../
RUN mkdir -p ../artifacts

CMD ["node", "scripts/ci-test.cjs"]
