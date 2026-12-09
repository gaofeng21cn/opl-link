package cn.onepersonlab.opl.link

import java.net.URI
import java.util.Locale

internal object OriginPolicy {
    const val CLOUD_ORIGIN = "https://cloud.medopl.com"
    const val GATEWAY_ORIGIN = "https://gateway.medopl.com"
    const val RELAY_ORIGIN = "https://link.medopl.com"
    const val STATUS_ORIGIN = "https://status.medopl.com"
    const val RELAY_WS_URL = "wss://link.medopl.com/ws/v1/connect"

    private val ALLOWED_API_ORIGINS = setOf(CLOUD_ORIGIN, GATEWAY_ORIGIN, RELAY_ORIGIN)

    fun requireTrustedHttps(rawUrl: String): URI {
        val uri = URI(rawUrl)
        val scheme = uri.scheme?.lowercase(Locale.ROOT)
        val host = uri.host?.lowercase(Locale.ROOT)
        require(scheme == "https" && !host.isNullOrBlank() && uri.rawUserInfo == null) {
            "需要受信任的 HTTPS 地址。"
        }
        val origin = buildString {
            append("https://").append(host)
            if (uri.port != -1 && uri.port != 443) append(':').append(uri.port)
        }
        require(origin in ALLOWED_API_ORIGINS) { "拒绝访问未授权的域名：$host" }
        return uri
    }

    fun requireRelayFetchUrl(rawUrl: String): URI {
        val uri = requireTrustedHttps(rawUrl)
        val origin = "https://${uri.host.lowercase(Locale.ROOT)}" +
            if (uri.port != -1 && uri.port != 443) ":${uri.port}" else ""
        require(origin == RELAY_ORIGIN && uri.rawPath.orEmpty().startsWith("/api/v1/")) {
            "仅允许向 OPL Link 安全中转发起 /api/v1/ 请求。"
        }
        return uri
    }

    fun requireRelayWebSocketUrl(rawUrl: String): URI {
        val uri = URI(rawUrl)
        val scheme = uri.scheme?.lowercase(Locale.ROOT)
        val host = uri.host?.lowercase(Locale.ROOT)
        require(
            scheme == "wss" &&
                host == "link.medopl.com" &&
                (uri.port == -1 || uri.port == 443) &&
                uri.rawUserInfo == null &&
                uri.rawPath == "/ws/v1/connect" &&
                uri.rawQuery == null &&
                uri.rawFragment == null,
        ) {
            "仅允许连接 wss://link.medopl.com/ws/v1/connect。"
        }
        return uri
    }

    fun requireExternalBrowserUrl(rawUrl: String): URI {
        val uri = URI(rawUrl)
        val scheme = uri.scheme?.lowercase(Locale.ROOT)
        require((scheme == "https" || scheme == "http") && !uri.host.isNullOrBlank() && uri.rawUserInfo == null) {
            "仅支持在系统浏览器中打开标准 HTTP/HTTPS 链接。"
        }
        return uri
    }
}
