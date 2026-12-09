package cn.onepersonlab.opl.link

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class AppUpdaterTest {
    @Test
    fun parsesUnifiedRepoAtomAndChecksums() {
        val atom = """
            <feed><entry><link href="https://github.com/gaofeng21cn/opl-link/releases/tag/v0.5.0-beta.1"/></entry></feed>
        """.trimIndent()
        val tags = AppUpdater.parseAtomReleaseTags(atom, AppUpdater.PRIMARY_REPO)
        assertEquals(listOf("v0.5.0-beta.1"), tags)

        val sha = AppUpdater.parseChecksumFromText(
            "7fa94924936d064d1b0352ae56ebc4459d9de4da9884c1c976dd2672d7ab67ad  app-base-release.apk\n",
            AppUpdater.EXPECTED_ASSET,
        )
        assertEquals("7fa94924936d064d1b0352ae56ebc4459d9de4da9884c1c976dd2672d7ab67ad", sha)
        assertNull(AppUpdater.parseSha256Digest("not-a-digest"))
    }

    @Test
    fun semVerComparesStableAndBetaTagsCorrectly() {
        val legacyBeta = SemVer.parse("v0.4.0-beta.5")!!
        val beta1 = SemVer.parse("v0.5.0-beta.1")!!
        val beta2 = SemVer.parse("v0.5.0-beta.2")!!
        val stable = SemVer.parse("v0.5.0")!!
        val unified210 = SemVer.parse("v2.1.0")!!
        assertTrue(beta1 > legacyBeta)
        assertTrue(beta2 > beta1)
        assertTrue(stable > beta2)
        assertTrue(unified210 > stable)
        assertTrue(unified210 > beta2)
    }

    @Test
    fun enforcesReleaseDownloadHostAllowlist() {
        AppUpdater.requireAllowlistedHttpsUrl("https://dl.medopl.com/link-releases/v0.5.0-beta.1/app-base-release.apk")
        AppUpdater.requireAllowlistedHttpsUrl("https://github.com/gaofeng21cn/opl-link/releases/download/v0.5.0-beta.1/app-base-release.apk")
        assertThrows(IllegalArgumentException::class.java) {
            AppUpdater.requireAllowlistedHttpsUrl("https://evil.example.com/app-base-release.apk")
        }
    }
}
