package cn.onepersonlab.opl.link

import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.view.HapticFeedbackConstants
import android.webkit.JavascriptInterface
import android.webkit.WebView
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import okhttp3.Authenticator
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

internal interface NativeBridgeHostActions {
    fun launchOidcCustomTab(authorizeUrl: String)
    fun openExternalBrowser(url: String)
    fun shareFile(filename: String, mimeType: String, bytes: ByteArray)
}

internal class NativeBridge(
    private val authClient: GatewayAuthClient,
    private val appUpdater: AppUpdater,
    private val hostActions: NativeBridgeHostActions,
) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val sockets = ConcurrentHashMap<String, WebSocket>()
    private val relayHttp = OkHttpClient.Builder()
        .followRedirects(false)
        .followSslRedirects(false)
        .retryOnConnectionFailure(true)
        .authenticator(Authenticator.NONE)
        .callTimeout(20, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .pingInterval(25, TimeUnit.SECONDS)
        .build()

    @Volatile
    private var webView: WebView? = null

    @Volatile
    private var pendingOidc: Pair<OidcRequest, CompletableDeferred<JSONObject>>? = null

    fun attach(view: WebView) {
        webView = view
    }

    fun onOidcCallback(uri: String) {
        val pending = pendingOidc ?: return
        pendingOidc = null
        val (authReq, deferred) = pending
        scope.launch {
            val reply = try {
                val email = authClient.completeOidc(uri, authReq)
                JSONObject().put("status", "signed_in").put("email", email)
            } catch (err: ApiReplyException) {
                JSONObject().put("status", "error").put("code", err.code)
            } catch (_: Throwable) {
                JSONObject().put("status", "error").put("code", "link_auth_invalid")
            }
            deferred.complete(reply)
        }
    }

    fun cancelPendingOidcIfUnresolved() {
        val pending = pendingOidc ?: return
        if (!pending.second.isCompleted) {
            pendingOidc = null
            pending.second.complete(JSONObject().put("status", "error").put("code", "oidc_denied"))
        }
    }

    fun emitEvent(name: String, payload: JSONObject = JSONObject()) {
        val quotedName = JSONObject.quote(name)
        val quotedPayload = JSONObject.quote(payload.toString())
        val script = "window.__OPL_LINK_NATIVE_EMIT__ && window.__OPL_LINK_NATIVE_EMIT__($quotedName, $quotedPayload);"
        mainHandler.post {
            webView?.evaluateJavascript(script, null)
        }
    }

    fun destroy() {
        for (ws in sockets.values) runCatching { ws.close(1000, "destroyed") }
        sockets.clear()
        pendingOidc?.second?.cancel()
        scope.cancel()
    }

    @JavascriptInterface
    fun postMessage(callId: String, method: String, paramsJson: String) {
        val params = runCatching {
            if (paramsJson.isBlank()) JSONObject() else JSONObject(paramsJson)
        }.getOrDefault(JSONObject())

        scope.launch {
            val (ok, result) = try {
                true to dispatch(method, params)
            } catch (err: Throwable) {
                val msg = err.message ?: "native_call_failed"
                false to JSONObject().put("error", msg)
            }
            resolveCall(callId, ok, result.toString())
        }
    }

    private suspend fun dispatch(method: String, params: JSONObject): JSONObject {
        return when (method) {
            "getInfo" -> buildInfoJson()
            "apiRequest" -> {
                val path = params.optString("path", "")
                val httpMethod = params.optString("method", "GET")
                val body = params.optJSONObject("body")
                val (status, replyBody) = try {
                    authClient.handleApiRequest(path, httpMethod, body)
                } catch (err: ApiReplyException) {
                    err.status to JSONObject().put("error", err.code)
                }
                JSONObject().put("status", status).put("body", replyBody)
            }
            "startOidcLogin" -> {
                cancelPendingOidcIfUnresolved()
                val req = authClient.beginOidc()
                val deferred = CompletableDeferred<JSONObject>()
                pendingOidc = req to deferred
                mainHandler.post { hostActions.launchOidcCustomTab(req.authorizeUrl) }
                deferred.await()
            }
            "relayFetch" -> handleRelayFetch(params)
            "wsOpen" -> handleWsOpen(params)
            "wsSend" -> handleWsSend(params)
            "wsClose" -> handleWsClose(params)
            "openExternalUrl" -> {
                val uri = OriginPolicy.requireExternalBrowserUrl(params.optString("url", ""))
                mainHandler.post { hostActions.openExternalBrowser(uri.toString()) }
                JSONObject().put("ok", true)
            }
            "haptic" -> {
                mainHandler.post {
                    webView?.performHapticFeedback(HapticFeedbackConstants.CONTEXT_CLICK)
                }
                JSONObject().put("ok", true)
            }
            "checkAppUpdate" -> {
                val install = params.optBoolean("install", true)
                if (!install) {
                    val candidate = appUpdater.peekLatestUpdate()
                    if (candidate != null) {
                        JSONObject()
                            .put("supported", true)
                            .put("status", "update_available")
                            .put("latestVersion", candidate.version)
                            .put("tag", candidate.tag)
                            .put("message", "发现新版本 v${candidate.version}（${candidate.sourceLabel}）")
                    } else {
                        JSONObject()
                            .put("supported", true)
                            .put("status", "up_to_date")
                            .put("latestVersion", BuildConfig.VERSION_NAME)
                            .put("message", "当前已是最新版本（${BuildConfig.VERSION_NAME}）。")
                    }
                } else {
                    val (status, message) = appUpdater.checkAndInstallLatest()
                    JSONObject().put("supported", true).put("status", status).put("message", message)
                }
            }
            "shareFile" -> {
                val base64 = params.optString("base64", "")
                require(base64.isNotEmpty()) { "Missing file content" }
                val bytes = Base64.decode(base64, Base64.DEFAULT)
                require(bytes.isNotEmpty() && bytes.size <= 20 * 1024 * 1024) { "File size out of range" }
                val filename = params.optString("filename", "download")
                val mimeType = params.optString("mimeType", "application/octet-stream")
                mainHandler.post { hostActions.shareFile(filename, mimeType, bytes) }
                JSONObject().put("ok", true)
            }
            else -> throw IllegalArgumentException("Unsupported bridge method: $method")
        }
    }

    private fun handleRelayFetch(params: JSONObject): JSONObject {
        val uri = OriginPolicy.requireRelayFetchUrl(params.optString("url", ""))
        val method = params.optString("method", "GET").uppercase()
        val headersObj = params.optJSONObject("headers")
        val bodyStr = if (params.has("body") && !params.isNull("body")) params.optString("body") else null
        val builder = Request.Builder().url(uri.toString())
        if (headersObj != null) {
            val keys = headersObj.keys()
            while (keys.hasNext()) {
                val name = keys.next()
                if (name.equals("origin", ignoreCase = true) || name.equals("host", ignoreCase = true)) continue
                builder.header(name, headersObj.optString(name, ""))
            }
        }
        val reqBody = bodyStr?.toRequestBody(headersObj?.optString("content-type")?.toMediaTypeOrNull())
        when (method) {
            "GET" -> builder.get()
            "POST" -> builder.post(reqBody ?: ByteArray(0).toRequestBody(null))
            "DELETE" -> builder.delete(reqBody)
            else -> throw IllegalArgumentException("Unsupported relayFetch method: $method")
        }
        relayHttp.newCall(builder.build()).execute().use { res ->
            val text = res.body?.string().orEmpty()
            return JSONObject().put("status", res.code).put("text", text)
        }
    }

    private fun handleWsOpen(params: JSONObject): JSONObject {
        val id = params.optString("id", "").trim()
        require(id.isNotEmpty()) { "Missing WebSocket id" }
        val url = params.optString("url", "")
        OriginPolicy.requireRelayWebSocketUrl(url)

        val protocols = mutableListOf<String>()
        val protoArr = params.optJSONArray("protocols") ?: JSONArray()
        for (i in 0 until protoArr.length()) {
            val proto = protoArr.optString(i, "").trim()
            if (proto.isNotEmpty()) protocols.add(proto)
        }

        val reqBuilder = Request.Builder().url(url)
        if (protocols.isNotEmpty()) {
            reqBuilder.header("Sec-WebSocket-Protocol", protocols.joinToString(", "))
        }

        val ws = relayHttp.newWebSocket(
            reqBuilder.build(),
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    emitEvent("ws:open", JSONObject().put("id", id))
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    emitEvent("ws:message", JSONObject().put("id", id).put("kind", "text").put("data", text))
                }

                override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                    val b64 = Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP)
                    emitEvent("ws:message", JSONObject().put("id", id).put("kind", "binary").put("data", b64))
                }

                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    webSocket.close(code, reason)
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    sockets.remove(id)
                    emitEvent("ws:close", JSONObject().put("id", id).put("code", code).put("reason", reason))
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    sockets.remove(id)
                    emitEvent("ws:error", JSONObject().put("id", id))
                    val code = if (response?.code == 403 || response?.code == 401) 4001 else 1006
                    emitEvent("ws:close", JSONObject().put("id", id).put("code", code).put("reason", t.message ?: "ws_failed"))
                }
            },
        )
        sockets[id]?.close(1000, "replaced")
        sockets[id] = ws
        return JSONObject().put("ok", true)
    }

    private fun handleWsSend(params: JSONObject): JSONObject {
        val id = params.optString("id", "")
        val ws = sockets[id] ?: return JSONObject().put("ok", false)
        val kind = params.optString("kind", "text")
        val data = params.optString("data", "")
        val sent = if (kind == "binary") {
            val raw = Base64.decode(data, Base64.DEFAULT)
            ws.send(raw.toByteString())
        } else {
            ws.send(data)
        }
        return JSONObject().put("ok", sent)
    }

    private fun handleWsClose(params: JSONObject): JSONObject {
        val id = params.optString("id", "")
        val code = params.optInt("code", 1000).coerceIn(1000, 4999)
        val reason = params.optString("reason", "")
        val ws = sockets.remove(id)
        ws?.close(code, reason)
        return JSONObject().put("ok", true)
    }

    private fun resolveCall(callId: String, ok: Boolean, payloadJson: String) {
        val qId = JSONObject.quote(callId)
        val qPayload = JSONObject.quote(payloadJson)
        val script = "window.__OPL_LINK_NATIVE__ && window.__OPL_LINK_NATIVE__.__resolve($qId, ${if (ok) "true" else "false"}, $qPayload);"
        mainHandler.post {
            webView?.evaluateJavascript(script, null)
        }
    }

    companion object {
        fun deviceDisplayName(): String {
            val manufacturer = Build.MANUFACTURER?.trim().orEmpty()
            val model = Build.MODEL?.trim().orEmpty()
            return when {
                model.isBlank() -> "Android 设备"
                manufacturer.isBlank() || model.startsWith(manufacturer, ignoreCase = true) -> model
                else -> "$manufacturer $model"
            }.take(80)
        }

        fun buildInfoJson(): JSONObject = JSONObject()
            .put("platform", "android")
            .put("version", BuildConfig.VERSION_NAME)
            .put("deviceName", deviceDisplayName())
            .put(
                "capabilities",
                JSONObject()
                    .put("phoneCapabilities", false)
                    .put("appUpdate", true)
                    .put("pushNotifications", false)
                    .put("haptic", true)
                    .put("shareFile", true),
            )

        fun bootstrapScript(): String {
            val infoJson = buildInfoJson().toString()
            return """
                (function() {
                  if (window.__OPL_LINK_NATIVE__) return;
                  var seq = 1;
                  var pending = Object.create(null);
                  window.__OPL_LINK_NATIVE__ = {
                    info: $infoJson,
                    invoke: function(method, paramsJson) {
                      return new Promise(function(resolve, reject) {
                        var id = "c" + (seq++);
                        pending[id] = { resolve: resolve, reject: reject };
                        try {
                          window.__OplAndroidHost.postMessage(id, String(method), paramsJson ? String(paramsJson) : "");
                        } catch (err) {
                          delete pending[id];
                          reject(err);
                        }
                      });
                    },
                    __resolve: function(id, ok, payloadJson) {
                      var slot = pending[id];
                      if (!slot) return;
                      delete pending[id];
                      if (ok) slot.resolve(payloadJson);
                      else slot.reject(new Error(payloadJson || "native_error"));
                    }
                  };
                })();
            """.trimIndent()
        }
    }
}
