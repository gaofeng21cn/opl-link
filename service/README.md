# OPL Link Service

This service carries the existing OPL Link conversation bridge over an encrypted DSH Remote channel. Cross-repo product authority lives in [the App internet contract](https://github.com/gaofeng21cn/one-person-lab-app/blob/main/contracts/app-remote-companion-internet.json). The service stores only account-scoped transport identities, host-to-client authorizations, and short-lived enrollment grants; conversation history, model credentials, and execution authority stay on the user's desktop Host.

The pinned MIT Gateway, Store, ICE helper, crypto, and protocol files from upstream DSH Remote remain byte-identical under [`vendor/dsh-remote`](vendor/dsh-remote/source.json). Each verified OPL Gateway account receives an isolated Gateway/Store and virtual Node HTTP server. HTTP and native WebSocket clients route by `X-OPL-Account`. Browser WebSocket clients offer `opl-link.v1` first and `opl-account.<scope>` second. The upstream device-token `hello` authenticates the socket, and exact Host grants filter peer discovery and connections.

## Configuration Reference

Environment variables control hosted defaults vs. self-hosted deployments. Public builds expect HTTPS origins and persistent secrets (never store tokens, passwords, or loopback overrides in source).

| Variable | Required / Default | Purpose |
| --- | --- | --- |
| `OPL_LINK_SERVER_SECRET_FILE` | **Required** (>=32 bytes) | Persistent secret deriving stable account scopes and Store verifiers; must be preserved across restarts/upgrades |
| `OPL_LINK_DATA_DIR` | Default `/data` | Private directory writable by UID/GID 1000 holding hashed tokens and device/grant state |
| `OPL_LINK_LISTEN_HOST` | Default `127.0.0.1` | Bind address inside container (`--network host` setups must bind private/loopback behind HTTPS proxy) |
| `PORT` | Default `8788` | HTTP/WebSocket listen port terminated by the operator's TLS reverse proxy |
| `OPL_LINK_PUBLIC_ORIGIN` | Hosted default `https://link.medopl.com` | Public HTTPS origin advertised by the service (override for self-hosted deployments) |
| `OPL_LINK_ALLOWED_WEB_ORIGINS` | Default empty | Comma-separated HTTPS origins for cross-origin browser HTTP and WebSocket access, such as `https://remote.medopl.com` |
| `OPL_GATEWAY_ORIGIN` | Hosted default `https://gateway.medopl.com` | OPL Gateway identity service used to verify accounts via `/api/v1/auth/me` (override for self-hosted deployments) |
| `OPL_LINK_STUN_URLS` | Default `stun:stun.cloudflare.com:3478` | Comma-separated STUN URLs advertised to clients for direct LAN/P2P negotiation |
| `OPL_LINK_TURN_URLS` | Optional | Comma-separated TURN/TURNS URLs advertised when TURN is configured |
| `OPL_LINK_TURN_CONFIG_FILE` | Optional | Path to mounted `turnserver.conf`; enables the bundled `coturn` 4.19.0 child process |
| `OPL_LINK_TURN_SECRET_FILE` | Required with TURN (>=32 bytes) | Shared coturn REST secret used to mint short-lived HMAC credentials (`GET /api/v1/turn/credentials`) |
| `OPL_LINK_TURN_TTL_SECONDS` | Default `300` (`60`–`3600`) | Expiry window for minted ephemeral TURN credentials |

Capacity defaults: up to `256` stored accounts, `128` concurrent WebSockets globally, and `16` sockets per account; idle virtual Gateways shut down after 10 minutes without sockets. Operators configure final resource limits in single-replica, single-writer deployments (`Recreate` rollout strategy).

## Single-Container Packaging

The container image bundles the unchanged DSH Remote Relay and an exact digest-pinned `coturn` 4.19.0 binary. A single entrypoint manages both foreground processes as UID/GID 1000 with all Linux capabilities dropped (`--cap-drop ALL`).

- **With `OPL_LINK_TURN_CONFIG_FILE`**: both Relay and coturn run together; unexpected exit of either child terminates the container so orchestrators restart cleanly, and container health checks probe both services.
- **Without TURN configuration**: the exact same image runs LAN/P2P and encrypted WSS Relay only.

Example single-host run behind an existing TLS reverse proxy targeting loopback port `8788`:

```sh
docker run -d --name opl-link --restart unless-stopped \
  --network host --read-only --cap-drop ALL --security-opt no-new-privileges \
  --tmpfs /tmp:rw,nosuid,nodev,uid=1000,gid=1000,mode=700 \
  --mount "type=bind,source=$OPL_LINK_CONFIG,target=/run/link,readonly" \
  --mount "type=bind,source=$OPL_LINK_DATA,target=/data" \
  -e OPL_LINK_LISTEN_HOST=127.0.0.1 \
  -e OPL_LINK_SERVER_SECRET_FILE=/run/link/relay-secret \
  -e OPL_LINK_TURN_CONFIG_FILE=/run/link/turnserver.conf \
  -e OPL_LINK_TURN_SECRET_FILE=/run/link/rest-secret \
  -e OPL_LINK_TURN_URLS="$OPL_LINK_TURN_URLS" \
  "$OPL_LINK_IMAGE"
```

Always pin `OPL_LINK_IMAGE` by immutable `@sha256:` digest rather than a moving tag. Operators remain responsible for DNS, TLS termination, firewall rules, NAT/TURN port exposure, and persistent volumes.

## Local Build & Tests

```sh
npm ci --ignore-scripts
npm run check
npm test
npm run build
```

- `GET /healthz` and `GET /readyz` expose bounded readiness probes only.
- `/ws/v1/connect` carries unmodified upstream WSS signaling and opaque encrypted relay traffic; SDP, ICE candidates, and socket IP addresses are never written to logs.
- `GET /api/v1/turn/credentials?connection_id=<id>` requires `X-OPL-Account` + scoped device Bearer token for two online granted participants in an active connection and returns short-lived `{iceServers}` credentials only.
- Host-grant enforcement for the pinned `f214c5a` upstream Gateway is implemented fail-closed in `src/grant-control.ts`; see [Architecture Notes](../docs/architecture.md) for adapter details.

## Account, Enrollment & Device APIs

- **Same-Account Gateway Mode**:
  - `PUT /api/v1/link/account/host`: Publish or disable online desktop Host availability under the verified Gateway user (`enabled`).
  - `GET /api/v1/link/account/hosts`: Discover online desktop Hosts belonging to the same Gateway account.
  - `POST /api/v1/link/account/enroll`: Enroll a companion client directly against a same-account online Host.
  - `GET /api/v1/link/account/grants/:clientDeviceId`: Verify an active account-scoped companion grant between Host and client.
- **QR / Invitation Fallback Mode**:
  - `POST /api/v1/link/invitations`: Online Host mints one-time `{ttlSeconds:120}` enrollment tokens.
  - `POST /api/v1/link/enroll`: Client redeems a one-time invitation token (`enrollmentToken`) for an exact `hostDeviceId`.
- **Device Lifecycle**:
  - `POST /api/v1/devices/register`: Registers a Host after `/api/v1/auth/me` verification (`user` and `admin` roles receive identical companion permissions; Gateway admin authority is never forwarded).
  - `DELETE /api/v1/link/devices/:id` & `DELETE /api/v1/devices/self`: Revoke credentials (`403 DEVICE_REVOKED`) without modifying desktop sessions, billing, or Cloud state.

## Public Qualification & Image Releases

Operator deployment workflows can run `node service/scripts/qualify-public.mjs` against a live deployment (passing two distinct ordinary Gateway access tokens over stdin) to verify real WSS connectivity, pinned Noise IK encryption, cross-account isolation, and credential revocation, emitting boolean `opl_link_public_qualification.v1` receipts using `/healthz` (or `{ healthPath: '/readyz' }`).

[The image workflow](../.github/workflows/link-service.yml) builds `ghcr.io/gaofeng21cn/opl-link-service:git-<source-sha>` with BuildKit OCI SLSA provenance (`mode=max`) and publishes a `link-service-image` `receipt.json` artifact (`provenance: "buildkit_oci_v1"`). This workflow publishes the container artifact only; it does not deploy instances or ship iOS builds.
