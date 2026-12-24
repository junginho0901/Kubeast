## Build stage — runs on the build host and cross-compiles for the target.
FROM --platform=$BUILDPLATFORM golang:1.27-alpine AS builder
ARG TARGETARCH

RUN apk add --no-cache git

# Copy shared pkg first (for layer caching)
WORKDIR /build/pkg
COPY pkg/go.mod pkg/go.sum* ./
COPY pkg/ ./

# Copy dashboards-service-go
WORKDIR /build/dashboards-service-go
COPY dashboards-service-go/go.mod dashboards-service-go/go.sum* ./

# Fix replace directive for Docker build context
RUN sed -i 's|=> ../pkg|=> /build/pkg|' go.mod

RUN go mod download

COPY dashboards-service-go/ ./

RUN CGO_ENABLED=0 GOOS=linux GOARCH=${TARGETARCH} go build -ldflags="-w -s" -o /app/server ./cmd/server

## Runtime stage — static binary, no shell/package manager, non-root uid 65532
## (ca-certificates + tzdata are included in distroless/static).
FROM gcr.io/distroless/static:nonroot

WORKDIR /app
COPY --from=builder /app/server ./server
USER 65532:65532

EXPOSE 8010

ENTRYPOINT ["/app/server"]
