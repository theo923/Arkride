FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# Container updates replace the image, not the source tree referenced by the build stamp.
RUN npm run build && rm dist/build.json

FROM jlesage/baseimage-gui:debian-12-v4.15.4
# webauth-user needs killall (psmisc) to reload the password database.
RUN add-pkg ca-certificates curl git openssh-client psmisc xterm fonts-dejavu-core fonts-noto-color-emoji \
    libgtk-3-0 libnss3 libasound2 libgbm1 libx11-xcb1 libxss1 libxtst6 libsecret-1-0 libnotify4 \
    && curl -fsSL https://omp.sh/install -o /tmp/install-omp \
    && PI_INSTALL_DIR=/usr/local/bin sh /tmp/install-omp --binary --ref v19.8.14 \
    && rm /tmp/install-omp
# Keep omp's signed native module beside the executable for noexec appdata mounts.
RUN HOME=/tmp/omp-build omp usage --json >/dev/null \
    && mv /tmp/omp-build/.omp/natives/*/*/pi_natives.*.node /usr/local/bin/ \
    && rm -rf /tmp/omp-build
COPY --from=build /app/node_modules/electron/dist/ /opt/arkride/
COPY --from=build /app/package.json /app/LICENSE /opt/arkride/resources/app/
COPY --from=build /app/dist/ /opt/arkride/resources/app/dist/
COPY build/icon.png /opt/arkride/resources/
# Docker blocks Chromium's namespace sandbox. Keep the app unprivileged, without SYS_ADMIN.
RUN set-cont-env APP_NAME Arkride \
    && printf '%s\n' '#!/bin/sh' 'exec /opt/arkride/electron --no-sandbox --disable-gpu' > /startapp.sh \
    && chmod 755 /startapp.sh
ENV ARKRIDE_DATA=/config/arkride SECURE_CONNECTION=1 WEB_AUTHENTICATION=1 VNC_LISTENING_PORT=-1 \
    DISPLAY_WIDTH=1440 DISPLAY_HEIGHT=900 DARK_MODE=1
