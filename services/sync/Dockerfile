# syntax=docker/dockerfile:1

FROM golang:1.27.0-alpine AS build
# The runtime image is scratch: copy the CA roots so the AI proxy can verify
# HTTPS endpoints.
RUN apk add --no-cache ca-certificates
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd ./cmd
COPY internal ./internal
COPY licenses ./licenses
RUN go test ./... && go vet ./...
RUN CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build ./...
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/tempo-sync ./cmd/sync-server \
    && mkdir -p /out/data \
    && chmod 0700 /out/data

FROM scratch
LABEL org.opencontainers.image.title="Tempo Sync" \
      org.opencontainers.image.description="Single-user self-hosted sync service for Tempo" \
      org.opencontainers.image.source="https://github.com/awe0io/Tempo" \
      io.tempo.component="sync"
COPY --from=build --chown=65532:65532 /out/data /data
COPY --from=build --chown=65532:65532 /out/tempo-sync /tempo-sync
COPY --from=build /src/licenses/go-qrcode-LICENSE.txt /licenses/go-qrcode.txt
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
ENV SYNC_ADDR=:8080 \
    SYNC_DATA_FILE=/data/store.json
EXPOSE 8080
VOLUME ["/data"]
USER 65532:65532
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 CMD ["/tempo-sync", "healthcheck"]
ENTRYPOINT ["/tempo-sync"]
