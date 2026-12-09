package cn.onepersonlab.opl.link

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class OriginPolicyTest {
    @Test
    fun permitsAllowlistedHttpsAndWssEndpoints() {
        assertEquals("https://cloud.medopl.com", OriginPolicy.requireTrustedHttps("https://cloud.medopl.com/oauth2/token").let { "https://${it.host}" })
        assertEquals("https://link.medopl.com", OriginPolicy.requireRelayFetchUrl("https://link.medopl.com/api/v1/turn/credentials").let { "https://${it.host}" })
        assertEquals("/ws/v1/connect", OriginPolicy.requireRelayWebSocketUrl("wss://link.medopl.com/ws/v1/connect").rawPath)
        assertEquals("https://cloud.medopl.com", OriginPolicy.requireExternalBrowserUrl("https://cloud.medopl.com/pricing").let { "https://${it.host}" })
    }

    @Test
    fun rejectsUntrustedOrCleartextEndpoints() {
        assertThrows(IllegalArgumentException::class.java) {
            OriginPolicy.requireTrustedHttps("http://cloud.medopl.com/oauth2/token")
        }
        assertThrows(IllegalArgumentException::class.java) {
            OriginPolicy.requireTrustedHttps("https://evil.example.com/api")
        }
        assertThrows(IllegalArgumentException::class.java) {
            OriginPolicy.requireRelayFetchUrl("https://link.medopl.com/api/auth/me")
        }
        assertThrows(IllegalArgumentException::class.java) {
            OriginPolicy.requireRelayWebSocketUrl("wss://link.medopl.com/ws/v1/other")
        }
    }
}
