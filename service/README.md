# OPL Link Service

This service carries the existing OPL Link conversation bridge through an encrypted DSH Remote channel. Product authority remains in [the App internet contract](https://github.com/gaofeng21cn/one-person-lab-app/blob/main/contracts/app-remote-companion-internet.json). The service holds device credentials, account-to-device mappings and short-lived enrollment grants; conversation history, execution and approval authority remain on the selected desktop Host.

The pinned MIT Gateway, Store, ICE helper, crypto and protocol sources are unchanged. `vendor/dsh-remote/source.json` records their upstream revision and hashes. Each authenticated Gateway account receives a separate Gateway/Store and virtual Node HTTP server. `X-OPL-Account` selects that server; the upstream device-token hello authenticates the socket. REST peer discovery and new control connections additionally check the exact host/client enrollment grant.

## Single-container packaging

The service image contains the unchanged DSH Remote Relay and the official coturn 4.19.0 runtime pinned by digest in `Dockerfile`. One entrypoint manages both foreground processes as UID/GID 1000 with all capabilities dropped. The coturn executable is copied during the build to remove upstream file capabilities; runtime needs no privileged init container.

Set `OPL_LINK_TURN_CONFIG_FILE` to the mounted coturn configuration together with the existing TURN URLs and REST-secret file. Without TURN configuration the same image runs LAN/P2P and Relay only. With configured TURN, either child exiting unexpectedly fails the container and stops the sibling. SIGTERM/SIGINT stop both, with a bounded grace period. The container health command checks Relay readiness and the configured TURN listener. Store, Relay key and TURN REST key survive updates in their existing private volumes.

TURN ports and the selected public/private address remain operator configuration. Instance uses its existing node/NAT route and host networking, so HTTP binding must remain on the node private address; Kubernetes NetworkPolicy is not treated as a host-network firewall. The single-container packaging accepts a shared restart boundary and does not reduce relayed byte costs. Production adoption requires a new exact-image deployment and public qualification; prior split-container evidence does not qualify it.

For an existing Linux host with HTTPS terminated by its reverse proxy, mount a private configuration directory containing `relay-secret`, `rest-secret` and `turnserver.conf`, and a persistent UID-1000-writable data directory. Run one immutable image:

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

`OPL_LINK_IMAGE` must use the published `@sha256:` digest. The HTTP proxy targets loopback port 8788; TURN uses the address/ports declared in the mounted configuration. Set the public origins explicitly when using a different installation. This command does not create DNS, TLS, firewall or NAT resources.

## Run and verify

```sh
npm ci --ignore-scripts
npm run check
npm test
npm run build
```

The runtime requires `OPL_LINK_SERVER_SECRET_FILE` containing at least 32 persistent bytes and a private writable `OPL_LINK_DATA_DIR` (default `/data`). It listens on `PORT` (default `8788`) as UID/GID 1000. Public defaults are `https://link.medopl.com` and the existing identity service `https://gateway.medopl.com`; environment configuration is operator-owned. The executable requires HTTPS origins and never enables the programmatic loopback test option.

`GET /healthz` and `GET /readyz` return only bounded readiness. `/ws/v1/connect` is the unmodified upstream WSS control and opaque relay route. No endpoint proxies arbitrary loopback targets or returns OPL conversation contents. Tokens appear only in authenticated request/response material, not logs or stored JSON; disk stores hashes. The persistent server secret must be reused on update because it derives stable account scopes and upstream Store verifiers.

The current single-writer deployment uses one replica, `Recreate`, and an existing dedicated persistent volume. Defaults allow 256 stored accounts, 128 concurrent sockets globally and 16 per account. The upstream Gateway bounds frames, heartbeat timeouts and slow consumers; Instance admission owns the final resource/capacity settings. Idle virtual Gateways close after ten minutes without sockets.

## Direct transport and ICE

The unchanged upstream Gateway coordinates `signal.offer`, `signal.answer`, `signal.ice` and `transport.selected` over authenticated WSS. LAN/P2P/TURN selection and the negotiated 12-second fallback deadline remain upstream behavior; peers establish a fresh connection and Noise session when falling back. This service neither implements ICE/NAT traversal nor replays business mutations.

`GET /api/v1/turn/credentials?connection_id=<id>` returns the upstream `{iceServers}` shape. It requires the scope header and a device Bearer, both online participants in an accepted/handshake connection, and their exact enrollment grant. Missing, extra or duplicate query fields are rejected. Pending, ready, unrelated, revoked or disconnected connections cannot obtain ICE configuration.

`OPL_LINK_STUN_URLS` is a comma-separated list, defaulting to `stun:stun.cloudflare.com:3478`. Instance may configure `OPL_LINK_TURN_URLS`, `OPL_LINK_TURN_SECRET_FILE` and `OPL_LINK_TURN_TTL_SECONDS` (60–3600 seconds, default 300). The secret file supplies at least 32 bytes of shared secret to the unchanged coturn REST credential issuer; responses contain only a device-bound expiring username and HMAC credential. Static permanent username/password pairs are rejected. TURN is advertised only with a complete configured provider; the default STUN/P2P and Relay path works without TURN. Provider deployment and public TURN reachability remain Instance acceptance, separate from this source implementation.

The pinned `f214c5a` Gateway has no Host-grant authorization callback. `src/grant-control.ts` therefore composes its public peer Map registration point and public WebSocket EventEmitter message listener: it adds only OPL authorization before `connect.request` and delegates protocol and connection state to the original listener. Registration-order drift fails closed. The adapter must be replaced by an upstream authorization callback when one is available. Socket replacements, late frames, listener failures and revocation are covered by executable tests. Gateway logging suppresses socket addresses; SDP and ICE contents are never logged.

## Account and enrollment API

- **Same-Account Gateway Mode**:
  - `PUT /api/v1/link/account/host`: Online Host publishes or disables its availability under the verified Gateway user (`enabled`).
  - `GET /api/v1/link/account/hosts`: Authenticated Gateway client discovers online hosts owned by the same user.
  - `POST /api/v1/link/account/enroll`: Authenticated Gateway client enrolls directly against an authorized same-account Host.
  - `GET /api/v1/link/account/grants/:clientDeviceId`: Verifies an active account-scoped companion grant between Host and client.
- **QR / Invitation Fallback Mode**:
  - `POST /api/v1/link/invitations`: Online Host issues short-lived `{ttlSeconds:120}` enrollment tokens.
  - `POST /api/v1/link/enroll`: Client redeems a one-time invitation token (`enrollmentToken`) against an exact Host (`hostDeviceId` + claim code arrives inside Noise).
- **Device Registration & Revocation**:
  - `POST /api/v1/devices/register`: Registers Host with Gateway `/api/v1/auth/me` verification (`user` or `admin` grants identical companion access without forwarding Gateway admin authority).
  - Scoped device REST & WSS calls require `X-OPL-Account` + scoped device token; `refresh` rotates scoped tokens within policy.
  - `DELETE /api/v1/link/devices/:id` & `DELETE /api/v1/devices/self`: Revoke client/Host credentials (`403 DEVICE_REVOKED`) without touching model, billing or Cloud state.

## Public qualification and image

The protected Instance workflow calls `node service/scripts/qualify-public.mjs` after the service build, supplying two distinct ordinary Gateway access tokens through stdin. It verifies real WSS, pinned Noise encryption, cross-account rejection and revocation, and emits only `opl_link_public_qualification.v1` booleans. It creates only its own temporary device identities and invalidates their credentials on completion. Canonical Studio-to-native conversation qualification is a separate consumer check.

Public qualification probes `/healthz` by default. Integrations behind an edge that reserves `/healthz` can call `qualifyPublic(input, origin, { healthPath: '/readyz' })`. The probe path accepts only `/healthz` and `/readyz`.

[The image workflow](../.github/workflows/link-service.yml) publishes `ghcr.io/gaofeng21cn/opl-link-service:git-<source-sha>`, BuildKit OCI SLSA provenance (`mode=max`), and the `link-service-image` artifact containing `receipt.json` with `provenance: "buildkit_oci_v1"`. Instance binds the successful exact main workflow run and artifact receipt to the source SHA/tree and OCI image digest, then checks that digest's OCI provenance. It does not require the GitHub Enterprise-only private-repository attestations API. Instance deploys only the qualified immutable `@sha256:` digest, not a moving tag. This workflow does not publish an iOS app or deploy an Instance.
