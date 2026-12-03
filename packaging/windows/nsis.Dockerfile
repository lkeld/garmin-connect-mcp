# NSIS for hosts whose own makensis is missing or broken (packaging/windows/build.sh uses this
# automatically when Docker is available): docker build -t garmin-connect-mcp-nsis -f nsis.Dockerfile .
FROM debian:13-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends nsis \
 && rm -rf /var/lib/apt/lists/*
ENTRYPOINT ["makensis"]
