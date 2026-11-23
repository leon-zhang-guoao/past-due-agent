ARG BASE_IMAGE=clojure:temurin-21-tools-deps-1.12.6.1673-bookworm-slim
ARG LEIN_IMAGE=clojure:temurin-21-lein-2.13.0-bookworm-slim
FROM ${LEIN_IMAGE} AS lein-toolchain

FROM ${BASE_IMAGE}

USER root
COPY deploy/opensandbox-images/common/install-engineering-tools.sh /tmp/oma-install-tools.sh
RUN sh /tmp/oma-install-tools.sh rlwrap \
  && rm /tmp/oma-install-tools.sh \
  && useradd --create-home --uid 1000 --user-group --shell /bin/bash oma \
  && install -d -o oma -g oma /sandbox /workspace \
    /home/oma/.m2 /home/oma/.clojure /home/oma/.lein

# Reuse the official packaged launcher/JAR and the final image's JDK 21.
# Do not copy the source image's OS, JDK, entrypoint or root Maven cache.
COPY --from=lein-toolchain /usr/local/bin/lein /usr/local/bin/lein
COPY --from=lein-toolchain /usr/share/java/leiningen-2.13.0-standalone.jar /usr/share/java/leiningen-2.13.0-standalone.jar

ENV HOME=/home/oma
COPY deploy/opensandbox-images/common/babashka-smoke.clj /opt/oma-babashka-smoke.clj
COPY deploy/opensandbox-images/common/install-babashka.sh /tmp/oma-install-babashka.sh
RUN sh /tmp/oma-install-babashka.sh && rm /tmp/oma-install-babashka.sh

COPY deploy/opensandbox-images/common/engineering-smoke.sh /usr/local/bin/oma-engineering-smoke
RUN chmod 755 /usr/local/bin/oma-engineering-smoke
USER oma
WORKDIR /sandbox
# -Sdescribe needs no project dependency resolution. Core Clojure artifacts
# and project libraries require Maven access on first use or a prepared cache.
RUN clojure -Sdescribe && lein version && bb /opt/oma-babashka-smoke.clj
CMD ["bash"]
