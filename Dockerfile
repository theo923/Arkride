FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
# No Electron download or desktop packaging for the web build.
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY . .
RUN npm run build:web

FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git openssh-client openssl gosu tini \
    && rm -rf /var/lib/apt/lists/* \
    && curl -fsSL https://omp.sh/install -o /tmp/install-omp \
    && PI_INSTALL_DIR=/usr/local/bin sh /tmp/install-omp --binary --ref v19.8.14 \
    && rm /tmp/install-omp
# Keep omp's signed native module beside the executable for noexec appdata mounts.
RUN HOME=/tmp/omp-build omp usage --json >/dev/null \
    && mv /tmp/omp-build/.omp/natives/*/*/pi_natives.*.node /usr/local/bin/ \
    && rm -rf /tmp/omp-build
WORKDIR /opt/arkride
COPY --from=build /app/dist/ ./dist/
COPY LICENSE ./
COPY --chmod=755 scripts/container.sh /usr/local/bin/arkride-start
RUN ln -s arkride-start /usr/local/bin/arkride-login
ENV HOME=/config ARKRIDE_DATA=/config/arkride ARKRIDE_HOST=0.0.0.0 USER_ID=99 GROUP_ID=100
EXPOSE 5800
ENTRYPOINT ["/usr/bin/tini", "--", "arkride-start"]
