# N.O.A в контейнере: режим «этот компьютер» на macOS и Windows (Docker Desktop), также работает на Linux.
FROM ubuntu:24.04
ARG NET=noa
ARG TZNAME=UTC
# бесплатная модель на этом компьютере: docker build --build-arg LOCAL_MODEL=qwen2.5:1.5b .
ARG LOCAL_MODEL=
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update -qq && apt-get install -y -qq curl ca-certificates tar gzip && rm -rf /var/lib/apt/lists/*
COPY . /opt/noa-pkg
RUN cd /opt/noa-pkg && sh install.sh "$NET" --target local --tz "$TZNAME" --no-systemd ${LOCAL_MODEL:+--local-model=$LOCAL_MODEL}
RUN test -f /opt/noa/dubbing_web/server.mjs && test -f /root/.config/noa/network.json
COPY docker/entrypoint.sh /entrypoint.sh
EXPOSE 3080
VOLUME ["/root/.config/noa", "/root/.noa", "/opt/noa/status"]
ENTRYPOINT ["sh", "/entrypoint.sh"]
