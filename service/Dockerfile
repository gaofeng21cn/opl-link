FROM golang:1.26-alpine AS build

WORKDIR /src
COPY service/go.mod service/go.sum ./
RUN go mod download
COPY service/ ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o /out/opllink-service ./cmd/opllink-service

FROM alpine:3.22

RUN apk add --no-cache ca-certificates \
    && addgroup -S opl \
    && adduser -S -G opl opl \
    && mkdir -p /data \
    && chown opl:opl /data
COPY --from=build /out/opllink-service /usr/local/bin/opllink-service
USER opl
EXPOSE 8080
VOLUME ["/data"]
ENTRYPOINT ["/usr/local/bin/opllink-service"]
