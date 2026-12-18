# Rebuild Alpine's patched BusyBox packages for both architectures. Do not alter
# PostgreSQL, its libc, entrypoint, user or database layout.
FROM postgres:17-alpine@sha256:84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325 AS upstream
FROM upstream AS packages
RUN apk add --no-cache alpine-sdk perl linux-headers openssl-dev utmps-dev utmps-static zip \
    && adduser -D builder && addgroup builder abuild
ADD --checksum=sha256:b8ca50e5710ec01a9fa0086fc61bce0c2893ee9b02f3466d515a29b63a5c55d9 \
    https://codeload.github.com/alpinelinux/aports/tar.gz/4d62dac8d4f41291a4424ce7bc29773a53d72336 /tmp/aports.tar.gz
RUN mkdir -p /recipe /sources /packages /out/source /out/apks /out/keys \
    && tar -xzf /tmp/aports.tar.gz -C /recipe --strip-components=2 \
       aports-4d62dac8d4f41291a4424ce7bc29773a53d72336/main/busybox \
    && cp -a /recipe/busybox /out/source/aports-busybox \
    && apk info -v > /out/source/build-packages.txt \
    && chown -R builder:builder /recipe /sources /packages /out
ENV SRCDEST=/sources REPODEST=/packages SOURCE_DATE_EPOCH=1797523615 JOBS=4
USER builder
WORKDIR /recipe/busybox
RUN abuild-keygen -a -n
USER root
RUN cp /home/builder/.config/abuild/*.rsa.pub /etc/apk/keys/
USER builder
RUN abuild fetch verify \
    && cp /sources/busybox-1.38.0.tar.bz2 /out/source/ \
    && abuild -r \
    && cp /home/builder/.config/abuild/*.rsa.pub /out/keys/ \
    && find /packages -type f \( -name 'busybox-1.38.0-r13.apk' \
       -o -name 'busybox-binsh-1.38.0-r13.apk' -o -name 'ssl_client-1.38.0-r13.apk' \) \
       -exec cp '{}' /out/apks/ \; \
    && test "$(find /out/apks -type f | wc -l)" -eq 3
COPY database/Dockerfile /out/source/Dockerfile
COPY database/test_busybox.py /out/source/test_busybox.py

FROM upstream AS runtime
COPY --from=packages /out/apks/ /tmp/statusrook-apks/
COPY --from=packages /out/keys/ /tmp/statusrook-apk-keys/
RUN apk add --no-network --no-cache --repositories-file /dev/null --keys-dir /tmp/statusrook-apk-keys /tmp/statusrook-apks/*.apk \
    && rm -rf /tmp/statusrook-apks /tmp/statusrook-apk-keys \
    && test "$(apk info -v | grep -Ec '^(busybox|busybox-binsh|ssl_client)-1[.]38[.]0-r13$')" -eq 3 \
    && test "$(id -u postgres)" -eq 70 && test "$(id -g postgres)" -eq 70 \
    && postgres --version | grep -Fx 'postgres (PostgreSQL) 17.12'
# Complete corresponding BusyBox source, patched Alpine recipe/configuration and
# build instructions accompany every image, including offline installations.
COPY --from=packages /out/source/ /usr/share/statusrook-database-source/
ARG STATUSROOK_REVISION
LABEL org.opencontainers.image.source="https://github.com/statusrook/statusrook" \
      org.opencontainers.image.revision=$STATUSROOK_REVISION \
      org.opencontainers.image.description="PostgreSQL 17.12 with Alpine BusyBox 1.38.0-r13 security fixes"

FROM runtime AS regression
RUN apk add --no-cache python3
COPY database/test_busybox.py /tmp/test_busybox.py
COPY --from=upstream /bin/busybox /tmp/upstream/busybox
USER 65532:65532
RUN --network=none python3 /tmp/test_busybox.py \
    && python3 /tmp/test_busybox.py --binary /tmp/upstream/busybox --expect-vulnerable
