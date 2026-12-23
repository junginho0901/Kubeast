ARG AWS_IAM_AUTHENTICATOR_VERSION=0.7.24

# Build stage runs on the build host and cross-compiles for the target.
FROM --platform=$BUILDPLATFORM golang:1.27-alpine AS builder
ARG TARGETARCH
ARG AWS_IAM_AUTHENTICATOR_VERSION
# Build tags of the server: empty for every image but a test one (firstrows_testhooks puts the first rows' test faults
# in, internal/ws/shared_first_rows_hooks.go), which the release never sets.
ARG GO_TAGS=

RUN apk add --no-cache git

# Build shared pkg first
WORKDIR /build/pkg
COPY pkg/go.mod pkg/go.sum* ./
COPY pkg/ ./

# Build k8s-service-go
WORKDIR /build/k8s-service-go
COPY k8s-service-go/go.mod k8s-service-go/go.sum* ./

# Fix replace directive for container build
RUN sed -i 's|=> ../pkg|=> /build/pkg|' go.mod

RUN go mod download
COPY k8s-service-go/ ./
RUN CGO_ENABLED=0 GOOS=linux GOARCH=${TARGETARCH} go build -tags "${GO_TAGS}" -ldflags="-w -s" -o /app/server ./cmd/server

# EKS IAM credential plugin (runs when a registered kubeconfig uses
# `exec: aws-iam-authenticator`), built from the pinned tag with this toolchain:
# the project's release binary is built with an older Go whose standard library
# has published CVEs, and the release image scan gate would flag them.
# (its go.mod carries replace directives, so it is built inside its own module
# checkout rather than with `go install pkg@version`.) While a release still requires
# golang.org/x/net v0.61.0 (CVE-2026-78661, CVE-2026-97044), that is raised to v0.64.0
# and go-openapi/swag/yamlutils v0.25.5 (CVE-2026-85280) to v0.27.1.
RUN git clone --quiet --depth 1 --branch "v${AWS_IAM_AUTHENTICATOR_VERSION}" \
      https://github.com/kubernetes-sigs/aws-iam-authenticator /build/aws-iam-authenticator \
    && cd /build/aws-iam-authenticator \
    && if [ "$(go list -m -f '{{.Version}}' golang.org/x/net)" = v0.61.0 ]; then go get golang.org/x/net@v0.64.0 github.com/go-openapi/swag/yamlutils@v0.27.1; fi \
    && CGO_ENABLED=0 GOOS=linux GOARCH=${TARGETARCH} go build \
         -ldflags="-w -s -X sigs.k8s.io/aws-iam-authenticator/pkg.Version=v${AWS_IAM_AUTHENTICATOR_VERSION}" \
         -o /out/aws-iam-authenticator ./cmd/aws-iam-authenticator

# Runtime — static binary, no shell/package manager, non-root uid 65532
# (ca-certificates + tzdata are included in distroless/static).
FROM gcr.io/distroless/static:nonroot
WORKDIR /app
COPY --from=builder --chown=65532:65532 /out/aws-iam-authenticator /usr/local/bin/aws-iam-authenticator
COPY --from=builder /app/server ./server
USER 65532:65532
EXPOSE 8002
ENTRYPOINT ["/app/server"]
