package cn.onepersonlab.opl.link

import android.net.Uri
import okhttp3.Authenticator
import okhttp3.FormBody
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.URLEncoder
import java.security.MessageDigest
import java.security.SecureRandom
import java.time.Instant
import java.util.Base64
import java.util.concurrent.TimeUnit

internal data class OidcRequest(
    val authorizeUrl: String,
    val state: String,
    val codeVerifier: String,
    val redirectUri: String,
    val clientId: String,
)

internal class ApiReplyException(val status: Int, val code: String) : IOException(code)

internal data class StoredGatewaySession(
    val actorId: String,
    val email: String,
    val displayName: String,
    val accessToken: String,
    val refreshToken: String,
    val accessTokenExpiresAt: Long,
    val accountScope: String?,
) {
    fun toJson(): JSONObject = JSONObject()
        .put("actorId", actorId)
        .put("email", email)
        .put("displayName", displayName)
        .put("accessToken", accessToken)
        .put("refreshToken", refreshToken)
        .put("accessTokenExpiresAt", accessTokenExpiresAt)
        .apply {
            if (!accountScope.isNullOrBlank()) put("accountScope", accountScope)
        }

    companion object {
        fun fromJson(obj: JSONObject?): StoredGatewaySession? {
            if (obj == null) return null
            val actorId = obj.optString("actorId", "").trim()
            val email = obj.optString("email", "").trim()
            val accessToken = obj.optString("accessToken", "")
            if (actorId.isEmpty() || email.isEmpty() || accessToken.isEmpty()) return null
            return StoredGatewaySession(
                actorId = actorId,
                email = email,
                displayName = obj.optString("displayName", "").trim(),
                accessToken = accessToken,
                refreshToken = obj.optString("refreshToken", ""),
                accessTokenExpiresAt = obj.optLong("accessTokenExpiresAt", 0L),
                accountScope = obj.optString("accountScope", "").takeIf { it.isNotBlank() },
            )
        }
    }
}

internal class GatewayAuthClient(
    private val vault: LinkVault,
    baseClient: OkHttpClient = OkHttpClient(),
) {
    private val http = baseClient.newBuilder()
        .followRedirects(false)
        .followSslRedirects(false)
        .retryOnConnectionFailure(false)
        .authenticator(Authenticator.NONE)
        .callTimeout(15, TimeUnit.SECONDS)
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(15, TimeUnit.SECONDS)
        .build()

    @Volatile
    private var cachedGrantToken: String? = null

    @Volatile
    private var cachedGrantExpiresAt: Long = 0L

    fun beginOidc(): OidcRequest = beginOidcAuthorization()

    @Synchronized
    fun completeOidc(callbackUri: String, authReq: OidcRequest): String {
        val parsed = Uri.parse(callbackUri)
        val err = parsed.getQueryParameter("error")?.trim()
        if (!err.isNullOrEmpty()) {
            throw ApiReplyException(400, "oidc_denied")
        }
        val code = parsed.getQueryParameter("code")?.trim().orEmpty()
        val state = parsed.getQueryParameter("state")?.trim().orEmpty()
        if (code.isEmpty() || state != authReq.state) {
            throw ApiReplyException(400, "oidc_state_invalid")
        }
        val tokenJson = postForm(
            "${OriginPolicy.CLOUD_ORIGIN}/oauth2/token",
            mapOf(
                "grant_type" to "authorization_code",
                "code" to code,
                "redirect_uri" to authReq.redirectUri,
                "client_id" to authReq.clientId,
                "code_verifier" to authReq.codeVerifier,
            ),
        )
        val access = tokenJson.optString("access_token", "")
        if (access.isBlank()) throw ApiReplyException(401, "link_auth_invalid")
        val refresh = tokenJson.optString("refresh_token", "")
        val expiresInSec = tokenJson.optLong("expires_in", 900L).coerceIn(30L, 86_400L * 30L)
        val expiresAt = System.currentTimeMillis() + expiresInSec * 1000L

        val userInfo = requestJson("${OriginPolicy.CLOUD_ORIGIN}/oauth2/userinfo", "GET", token = access)
        val actorId = userInfo.optString("sub", "").trim()
        val email = userInfo.optString("email", "").trim()
        val displayName = userInfo.optString("name", "").trim()
        if (actorId.isEmpty() || email.isEmpty()) throw ApiReplyException(401, "link_account_required")

        val next = StoredGatewaySession(
            actorId = actorId,
            email = email,
            displayName = displayName,
            accessToken = access,
            refreshToken = refresh,
            accessTokenExpiresAt = expiresAt,
            accountScope = null,
        )
        vault.putJson(SESSION_KEY, next.toJson())
        cachedGrantToken = null
        cachedGrantExpiresAt = 0L
        return email
    }

    @Synchronized
    fun handleApiRequest(path: String, method: String, body: JSONObject?): Pair<Int, JSONObject> {
        val normalizedMethod = method.uppercase()
        return when {
            normalizedMethod == "GET" && path == "/api/auth/me" -> {
                val active = currentSession() ?: return 401 to JSONObject().put("error", "session_required")
                200 to JSONObject()
                    .put("signedIn", true)
                    .put("email", active.email)
                    .put("relayOrigin", OriginPolicy.RELAY_ORIGIN)
            }
            normalizedMethod == "POST" && path == "/api/auth/logout" -> {
                revokeBestEffort(body)
                vault.remove(SESSION_KEY)
                cachedGrantToken = null
                cachedGrantExpiresAt = 0L
                200 to JSONObject().put("signedIn", false)
            }
            normalizedMethod == "POST" && path == "/api/session/revoke" -> {
                revokeBestEffort(body)
                200 to JSONObject().put("status", "disconnected")
            }
            normalizedMethod == "GET" && path == "/api/account/summary" -> {
                val active = requireFreshSession()
                200 to fetchAccountSummary(active)
            }
            normalizedMethod == "GET" && path == "/api/hosts" -> {
                val active = requireFreshSession()
                val result = callWithGrantRetry(active) { token ->
                    requestJson("${OriginPolicy.RELAY_ORIGIN}/api/v1/link/account/hosts", "GET", token = token, scope = active.accountScope)
                }
                val accountScope = result.optString("accountScope", "")
                if (accountScope.isBlank()) throw ApiReplyException(502, "invalid_relay_directory")
                if (active.accountScope == null) {
                    vault.putJson(SESSION_KEY, active.copy(accountScope = accountScope).toJson())
                }
                val items = result.optJSONArray("items") ?: JSONArray()
                val normalized = JSONArray()
                for (i in 0 until items.length()) {
                    val host = items.optJSONObject(i) ?: continue
                    val deviceId = host.optString("deviceId", "")
                    val name = host.optString("name", "")
                    val identityKey = host.optString("identityKey", "")
                    if (deviceId.isBlank() || identityKey.isBlank()) continue
                    normalized.put(
                        JSONObject()
                            .put("deviceId", deviceId)
                            .put("name", name)
                            .apply {
                                val platform = host.optString("platform", "").trim()
                                if (platform.isNotEmpty()) put("platform", platform)
                                val lastSeen = host.opt("lastSeenAt")
                                put("lastSeenAt", if (lastSeen is Number) lastSeen else JSONObject.NULL)
                            }
                            .put("online", host.optBoolean("online", false))
                            .put("identityKey", identityKey),
                    )
                }
                200 to JSONObject()
                    .put("accountScope", accountScope)
                    .put("relayOrigin", OriginPolicy.RELAY_ORIGIN)
                    .put("items", normalized)
            }
            normalizedMethod == "POST" && path == "/api/enroll" -> {
                val req = body ?: throw ApiReplyException(400, "invalid_enrollment")
                val hostDeviceId = req.optString("hostDeviceId", "").trim()
                val device = req.optJSONObject("device") ?: throw ApiReplyException(400, "invalid_enrollment")
                val clientDeviceId = device.optString("deviceId", "").trim()
                if (hostDeviceId.isEmpty() || clientDeviceId.isEmpty()) {
                    throw ApiReplyException(400, "invalid_enrollment")
                }
                val active = requireFreshSession()
                val data = callWithGrantRetry(active) { token ->
                    requestJson(
                        "${OriginPolicy.RELAY_ORIGIN}/api/v1/link/account/enroll",
                        "POST",
                        body = req,
                        token = token,
                        scope = active.accountScope,
                    )
                }
                val enrolledAccountScope = data.optString("accountScope", "")
                val accessToken = data.optString("accessToken", "")
                val refreshToken = data.optString("refreshToken", "")
                val accessExp = data.optLong("accessTokenExpiresAt", 0L)
                val refreshExp = data.optLong("refreshTokenExpiresAt", 0L)
                if (enrolledAccountScope.isBlank() || accessToken.isBlank() || refreshToken.isBlank() ||
                    accessExp <= System.currentTimeMillis() || refreshExp <= accessExp
                ) {
                    throw ApiReplyException(502, "invalid_relay_credentials")
                }
                200 to JSONObject()
                    .put("deviceId", clientDeviceId)
                    .put("hostDeviceId", data.optString("hostDeviceId", hostDeviceId))
                    .put("serverUrl", OriginPolicy.RELAY_ORIGIN)
                    .put("accountScope", enrolledAccountScope)
                    .put("accessToken", accessToken)
                    .put("refreshToken", refreshToken)
                    .put("accessTokenExpiresAt", accessExp)
                    .put("refreshTokenExpiresAt", refreshExp)
            }
            else -> 404 to JSONObject().put("error", "not_found")
        }
    }

    private fun currentSession(): StoredGatewaySession? =
        StoredGatewaySession.fromJson(vault.getJson(SESSION_KEY))

    private fun requireFreshSession(): StoredGatewaySession {
        val active = currentSession() ?: throw ApiReplyException(401, "session_required")
        if (active.accessTokenExpiresAt in 1..(System.currentTimeMillis() + 60_000L) && active.refreshToken.isNotBlank()) {
            return refreshOidcTokens(active)
        }
        return active
    }

    private fun refreshOidcTokens(session: StoredGatewaySession): StoredGatewaySession {
        if (session.refreshToken.isBlank()) {
            vault.remove(SESSION_KEY)
            throw ApiReplyException(401, "session_expired")
        }
        val tokenJson = try {
            postForm(
                "${OriginPolicy.CLOUD_ORIGIN}/oauth2/token",
                mapOf(
                    "grant_type" to "refresh_token",
                    "refresh_token" to session.refreshToken,
                    "client_id" to OIDC_CLIENT_ID,
                ),
            )
        } catch (err: ApiReplyException) {
            if (err.status == 400 || err.status == 401) {
                vault.remove(SESSION_KEY)
                throw ApiReplyException(401, "session_expired")
            }
            throw err
        }
        val access = tokenJson.optString("access_token", "")
        if (access.isBlank()) {
            vault.remove(SESSION_KEY)
            throw ApiReplyException(401, "session_expired")
        }
        val refresh = tokenJson.optString("refresh_token", "").ifBlank { session.refreshToken }
        val expiresInSec = tokenJson.optLong("expires_in", 900L).coerceIn(30L, 86_400L * 30L)
        val updated = session.copy(
            accessToken = access,
            refreshToken = refresh,
            accessTokenExpiresAt = System.currentTimeMillis() + expiresInSec * 1000L,
        )
        vault.putJson(SESSION_KEY, updated.toJson())
        return updated
    }

    private fun ensureRelayGrant(session: StoredGatewaySession, forceRefresh: Boolean = false): String {
        val existing = cachedGrantToken
        if (!forceRefresh && !existing.isNullOrBlank() && cachedGrantExpiresAt - System.currentTimeMillis() > 30_000L) {
            return existing
        }
        var current = session
        val body = JSONObject().put("service", "link_relay").put("scope", "device:enroll")
        var grantJson = try {
            requestJson("${OriginPolicy.CLOUD_ORIGIN}/api/v2/client/service-grant", "POST", body = body, token = current.accessToken)
        } catch (err: ApiReplyException) {
            if (err.status == 401 && current.refreshToken.isNotBlank()) {
                current = refreshOidcTokens(current)
                requestJson("${OriginPolicy.CLOUD_ORIGIN}/api/v2/client/service-grant", "POST", body = body, token = current.accessToken)
            } else {
                throw err
            }
        }
        val enabled = grantJson.optBoolean("enabled", false)
        val service = grantJson.optString("service", "")
        val actorId = grantJson.optString("actor_id", "")
        val origin = grantJson.optString("origin", "")
        val token = grantJson.optString("grant_token", "")
        val expMs = runCatching { Instant.parse(grantJson.optString("expires_at", "")).toEpochMilli() }.getOrNull() ?: 0L
        if (!enabled || service != "link_relay" || actorId != current.actorId || origin != OriginPolicy.RELAY_ORIGIN ||
            token.isBlank() || expMs <= System.currentTimeMillis()
        ) {
            val limits = grantJson.optJSONObject("limits")
            if (limits != null && !limits.optBoolean("relay_data_enabled", true)) {
                throw ApiReplyException(403, "link_relay_not_entitled")
            }
            throw ApiReplyException(403, "link_service_not_entitled")
        }
        cachedGrantToken = token
        cachedGrantExpiresAt = expMs
        return token
    }

    private fun callWithGrantRetry(session: StoredGatewaySession, block: (String) -> JSONObject): JSONObject {
        val token = ensureRelayGrant(session)
        return try {
            block(token)
        } catch (err: ApiReplyException) {
            if (err.status != 401) throw err
            cachedGrantToken = null
            cachedGrantExpiresAt = 0L
            val fresh = requireFreshSession()
            block(ensureRelayGrant(fresh, forceRefresh = true))
        }
    }

    private fun fetchAccountSummary(session: StoredGatewaySession): JSONObject {
        var current = session
        val summary = runCatching {
            requestJson("${OriginPolicy.CLOUD_ORIGIN}/api/v2/client/account-summary", "GET", token = current.accessToken)
        }.recoverCatching { err ->
            if (err is ApiReplyException && err.status == 401 && current.refreshToken.isNotBlank()) {
                current = refreshOidcTokens(current)
                requestJson("${OriginPolicy.CLOUD_ORIGIN}/api/v2/client/account-summary", "GET", token = current.accessToken)
            } else {
                throw err
            }
        }.getOrNull()

        val defaultOrigins = JSONObject()
            .put("cloud", OriginPolicy.CLOUD_ORIGIN)
            .put("gateway", OriginPolicy.GATEWAY_ORIGIN)
            .put("link", OriginPolicy.RELAY_ORIGIN)
            .put("status", OriginPolicy.STATUS_ORIGIN)

        if (summary == null) {
            return JSONObject()
                .put("account", JSONObject().put("actorId", current.actorId).put("email", current.email))
                .put("oplLimits", JSONObject())
                .put("origins", defaultOrigins)
                .put(
                    "entitlements",
                    JSONObject()
                        .put("linkRemote", JSONObject().put("available", false))
                        .put("linkRelay", JSONObject().put("available", false)),
                )
                .put("gateway", JSONObject().put("available", false).put("reasonCode", "upstream_unavailable"))
                .put("cloudWorkspaces", JSONObject().put("available", false).put("reasonCode", "upstream_unavailable").put("items", JSONArray()))
                .put("relayOrigin", OriginPolicy.RELAY_ORIGIN)
        }

        if (!summary.has("relayOrigin")) summary.put("relayOrigin", OriginPolicy.RELAY_ORIGIN)
        if (!summary.has("origins")) summary.put("origins", defaultOrigins)
        return summary
    }

    private fun revokeBestEffort(body: JSONObject?) {
        if (body == null) return
        val clientDeviceId = body.optString("clientDeviceId", "").trim()
        val accountScope = body.optString("accountScope", "").trim()
        val accessToken = body.optString("accessToken", "").trim()
        if (clientDeviceId.isEmpty() || accountScope.isEmpty() || accessToken.isEmpty()) return
        runCatching {
            requestJson(
                "${OriginPolicy.RELAY_ORIGIN}/api/v1/link/account/session/$clientDeviceId",
                "DELETE",
                token = accessToken,
                scope = accountScope,
            )
        }
    }

    private fun postForm(url: String, fields: Map<String, String>): JSONObject {
        OriginPolicy.requireTrustedHttps(url)
        val form = FormBody.Builder().apply {
            fields.forEach { (k, v) -> add(k, v) }
        }.build()
        val request = Request.Builder()
            .url(url)
            .post(form)
            .header("Accept", "application/json")
            .build()
        return executeJson(request)
    }

    private fun requestJson(
        url: String,
        method: String,
        body: JSONObject? = null,
        token: String? = null,
        scope: String? = null,
    ): JSONObject {
        OriginPolicy.requireTrustedHttps(url)
        val requestBody = body?.toString()?.toRequestBody("application/json; charset=utf-8".toMediaType())
        val builder = Request.Builder()
            .url(url)
            .header("Accept", "application/json")
        if (token != null) builder.header("Authorization", "Bearer $token")
        if (scope != null) builder.header("X-OPL-Account", scope)
        when (method) {
            "GET" -> builder.get()
            "DELETE" -> builder.delete(requestBody)
            "POST" -> builder.post(requestBody ?: "{}".toRequestBody("application/json".toMediaType()))
            else -> error("Unsupported method $method")
        }
        return executeJson(builder.build())
    }

    private fun executeJson(request: Request): JSONObject {
        val response = try {
            http.newCall(request).execute()
        } catch (err: IOException) {
            throw ApiReplyException(502, "upstream_unavailable")
        }
        response.use { res ->
            if (res.code in 300..399) {
                throw ApiReplyException(502, "upstream_redirect")
            }
            val raw = res.body?.bytes() ?: ByteArray(0)
            if (raw.size > MAX_RESPONSE_BYTES) throw ApiReplyException(502, "upstream_too_large")
            val json = if (raw.isEmpty()) JSONObject() else runCatching {
                JSONObject(raw.toString(Charsets.UTF_8))
            }.getOrDefault(JSONObject())
            if (!res.isSuccessful) {
                val errObj = json.opt("error")
                val code = when (errObj) {
                    is String -> errObj
                    is JSONObject -> errObj.optString("code", "request_failed")
                    else -> "request_failed"
                }.ifBlank { "request_failed" }
                throw ApiReplyException(res.code, code)
            }
            return json
        }
    }

    companion object {
        private const val SESSION_KEY = "gateway.session.v1"
        private const val MAX_RESPONSE_BYTES = 1024 * 1024
        const val OIDC_CLIENT_ID = "opl-link-android"
        const val OIDC_REDIRECT_URI = "opllink://oauth/callback"

        fun beginOidcAuthorization(
            clientId: String = OIDC_CLIENT_ID,
            redirectUri: String = OIDC_REDIRECT_URI,
            authorizeEndpoint: String = "${OriginPolicy.CLOUD_ORIGIN}/oauth2/authorize",
        ): OidcRequest {
            val random = SecureRandom()
            val stateBytes = ByteArray(24).also(random::nextBytes)
            val verifierBytes = ByteArray(32).also(random::nextBytes)
            val encoder = Base64.getUrlEncoder().withoutPadding()
            val state = encoder.encodeToString(stateBytes)
            val verifier = encoder.encodeToString(verifierBytes)
            val challenge = encoder.encodeToString(
                MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.UTF_8)),
            )
            fun enc(v: String) = URLEncoder.encode(v, "UTF-8").replace("+", "%20")
            val query = listOf(
                "response_type=code",
                "client_id=${enc(clientId)}",
                "redirect_uri=${enc(redirectUri)}",
                "scope=${enc("openid profile email offline_access")}",
                "state=${enc(state)}",
                "code_challenge=${enc(challenge)}",
                "code_challenge_method=S256",
            ).joinToString("&")
            return OidcRequest(
                authorizeUrl = "$authorizeEndpoint?$query",
                state = state,
                codeVerifier = verifier,
                redirectUri = redirectUri,
                clientId = clientId,
            )
        }
    }
}
