# OPL Link Relay

This service carries the existing OPL Link conversation bridge through an encrypted DSH Remote channel. Product authority remains in [the App internet contract](https://github.com/gaofeng21cn/one-person-lab-app/blob/main/contracts/app-remote-companion-internet.json). The service holds device credentials, account-to-device mappings and short-lived enrollment grants; conversation history, execution and approval authority remain on the selected desktop Host.

The pinned MIT Gateway, Store, crypto and protocol sources are unchanged. `vendor/dsh-remote/source.json` records their upstream revision and hashes. Each authenticated Gateway account receives a separate Gateway/Store and virtual Node HTTP server. `X-OPL-Account` selects that server; the upstream device-token hello authenticates the socket. REST peer discovery additionally checks the exact host/client enrollment grant.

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

## Account and enrollment API

- `POST /api/v1/devices/register`: existing Gateway account Bearer plus strict upstream `{v:1,device}` with host role. The service validates active ordinary identity through Gateway `/api/v1/auth/me`. It returns the four upstream token fields plus `serverUrl` and opaque `accountScope`.
- Scoped device REST calls and WSS use `X-OPL-Account`. Device-token Bearers remain independent of the Gateway account token.
- An online Host creates `{ttlSeconds:120}` at `POST /api/v1/link/invitations`. The returned `enrollmentToken` admits one exact client descriptor at `POST /api/v1/link/enroll`. A client's identity and credentials belong to exactly one Host. Enrollment does not grant conversation access; the desktop's separate claim code travels only inside the pinned Noise channel.
- Token expiry fields are integer Unix milliseconds. Enrollment additionally returns `hostDeviceId`. Refresh accepts `{deviceId,refreshToken}` and returns only the four token fields, preserving upstream refresh recovery.
- An identical enrollment request can recover its original response within the invite lifetime in the same process. After a restart, an already-used invitation requires a fresh desktop QR; the service never persists plaintext credentials for recovery.
- `DELETE /api/v1/link/devices/:id` permits the exact granting Host or client self and revokes that client's credentials/connections. A revoked client receives `403 DEVICE_REVOKED` before a fresh invitation is consumed, allowing an explicit new QR flow to create a new client identity. Automatic reconnect must preserve identity.
- `DELETE /api/v1/devices/self` disconnects Host credentials or revokes client self; it never invokes model, billing or cloud resource operations.

## Public qualification and image

The protected Instance workflow calls `node service/scripts/qualify-public.mjs` after the service build, supplying two distinct ordinary Gateway access tokens through stdin. It verifies real WSS, pinned Noise encryption, cross-account rejection and revocation, and emits only `opl_link_public_qualification.v1` booleans. It creates only its own temporary device identities and invalidates their credentials on completion. Canonical Studio-to-native conversation qualification is a separate consumer check.

[The image workflow](../.github/workflows/link-service.yml) publishes `ghcr.io/gaofeng21cn/opl-link-service:git-<source-sha>`, BuildKit OCI SLSA provenance (`mode=max`), and the `link-service-image` artifact containing `receipt.json` with `provenance: "buildkit_oci_v1"`. Instance binds the successful exact main workflow run and artifact receipt to the source SHA/tree and OCI image digest, then checks that digest's OCI provenance. It does not require the GitHub Enterprise-only private-repository attestations API. Instance deploys only the qualified immutable `@sha256:` digest, not a moving tag. This workflow does not publish an iOS app or deploy an Instance.
