ARG BASE_IMAGE=python:3.12-slim-bookworm
FROM ${BASE_IMAGE}

USER root
COPY deploy/opensandbox-images/common/install-engineering-tools.sh /tmp/oma-install-tools.sh
RUN sh /tmp/oma-install-tools.sh libffi-dev libssl-dev pkg-config \
  && rm /tmp/oma-install-tools.sh \
  && useradd --create-home --uid 1000 --user-group --shell /bin/bash oma \
  && install -d -o oma -g oma /sandbox /workspace

ENV HOME=/home/oma \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PATH="/home/oma/.local/bin:${PATH}"

COPY deploy/opensandbox-images/common/python-business.lock /opt/oma-python-business.lock
COPY deploy/opensandbox-images/common/python-business-smoke.py /opt/oma-python-business-smoke.py
COPY deploy/opensandbox-images/common/install-python-business.sh /tmp/oma-install-business.sh
RUN sh /tmp/oma-install-business.sh \
  && rm /tmp/oma-install-business.sh \
  && chown -R oma:oma /opt/venv

# Standard commands use the preinstalled venv without activation or a wrapper.
# The sandbox user can install additional dependencies in its own container.
ENV VIRTUAL_ENV=/opt/venv
ENV PATH="/opt/venv/bin:${PATH}"

COPY deploy/opensandbox-images/common/engineering-smoke.sh /usr/local/bin/oma-engineering-smoke
RUN chmod 755 /usr/local/bin/oma-engineering-smoke
USER oma
WORKDIR /sandbox
CMD ["bash"]
