package cn.onepersonlab.opl.link

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class GatewayAuthClientTest {
    @Test
    fun createsValidPkceOidcAuthorizationUrl() {
        val req = GatewayAuthClient.beginOidcAuthorization()
        assertTrue(req.authorizeUrl.startsWith("https://cloud.medopl.com/oauth2/authorize?"))
        assertEquals("opl-link-android", req.clientId)
        assertEquals("opllink://oauth/callback", req.redirectUri)
        assertTrue(req.authorizeUrl.contains("code_challenge_method=S256"))
        assertTrue(req.authorizeUrl.contains("client_id=opl-link-android"))
        assertTrue(req.state.length >= 20)
        assertTrue(req.codeVerifier.length >= 32)
    }
}
