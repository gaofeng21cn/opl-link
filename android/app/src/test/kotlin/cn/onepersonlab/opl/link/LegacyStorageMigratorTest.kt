package cn.onepersonlab.opl.link

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.file.Files

class LegacyStorageMigratorTest {
    @Test
    fun adoptsLegacyOidcSessionAndPrunesRetiredVaultEntries() {
        val store = linkedMapOf<String, JSONObject>(
            "gateway:current" to JSONObject()
                .put("id", "108")
                .put("email", "user@medopl.com")
                .put("displayName", "Feng Gao")
                .put("access", "oidc-access-token")
                .put("refresh", "oidc-refresh-token")
                .put("expiresAt", 1_900_000_000_000L)
                .put("scope", "acct-scope-1")
                .put("authKind", "oidc"),
            "host:mac-mini" to JSONObject().put("name", "Mac mini"),
            "ui:mac-mini:pins" to JSONObject().put("count", 2),
            "custom.keep" to JSONObject().put("ok", true),
        )

        LegacyStorageMigrator.adoptAndPruneVault(
            existingKeys = store.keys.toSet(),
            readEntry = store::get,
            writeEntry = { k, v -> store[k] = v },
            removeEntry = store::remove,
        )

        val migrated = StoredGatewaySession.fromJson(store[LegacyStorageMigrator.CURRENT_SESSION_KEY])
        assertNotNull(migrated)
        assertEquals("108", migrated?.actorId)
        assertEquals("user@medopl.com", migrated?.email)
        assertEquals("Feng Gao", migrated?.displayName)
        assertEquals("oidc-access-token", migrated?.accessToken)
        assertEquals("oidc-refresh-token", migrated?.refreshToken)
        assertEquals(1_900_000_000_000L, migrated?.accessTokenExpiresAt)
        assertEquals("acct-scope-1", migrated?.accountScope)

        assertFalse(store.containsKey("gateway:current"))
        assertFalse(store.containsKey("host:mac-mini"))
        assertFalse(store.containsKey("ui:mac-mini:pins"))
        assertTrue(store.containsKey("custom.keep"))
    }

    @Test
    fun ignoresNonOidcLegacySessionAndNeverOverwritesExistingV1Session() {
        val nonOidc = JSONObject()
            .put("id", "108")
            .put("email", "user@medopl.com")
            .put("access", "legacy-pw-token")
            .put("refresh", "legacy-pw-refresh")
        assertNull(LegacyStorageMigrator.convertLegacyOidcSession(nonOidc))

        val existingV1 = StoredGatewaySession(
            actorId = "200",
            email = "current@medopl.com",
            displayName = "Current",
            accessToken = "current-access",
            refreshToken = "current-refresh",
            accessTokenExpiresAt = 2_000_000_000_000L,
            accountScope = null,
        ).toJson()
        val store = linkedMapOf<String, JSONObject>(
            LegacyStorageMigrator.CURRENT_SESSION_KEY to existingV1,
            "gateway:current" to JSONObject()
                .put("id", "108")
                .put("email", "old@medopl.com")
                .put("access", "old-access")
                .put("authKind", "oidc"),
        )
        LegacyStorageMigrator.adoptAndPruneVault(
            existingKeys = store.keys.toSet(),
            readEntry = store::get,
            writeEntry = { k, v -> store[k] = v },
            removeEntry = store::remove,
        )
        assertEquals("current@medopl.com", store[LegacyStorageMigrator.CURRENT_SESSION_KEY]?.optString("email"))
        assertFalse(store.containsKey("gateway:current"))
    }

    @Test
    fun sweepsLegacyThreadCacheAndStaleUpdateArtifacts() {
        val cacheDir = Files.createTempDirectory("opl-link-hygiene-test").toFile()
        try {
            val now = 1_800_000_000_000L
            val legacyThreads = cacheDir.resolve("link-thread-cache-v1/hostA")
            legacyThreads.mkdirs()
            legacyThreads.resolve("thread-1.bin").writeBytes(ByteArray(1024))

            val updates = cacheDir.resolve("updates").apply { mkdirs() }
            val oldApk = updates.resolve("opl-link-v0.4.0-beta.5.apk").apply { writeText("old") }
            val currentApk = updates.resolve("opl-link-v0.5.0-beta.2.apk").apply { writeText("cur") }
            val stalePart = updates.resolve("opl-link-v0.5.0-beta.2.apk.part").apply {
                writeText("part")
                setLastModified(now - 7_200_000L)
            }
            val freshPart = updates.resolve("opl-link-v0.5.0.apk.part").apply {
                writeText("part")
                setLastModified(now - 60_000L)
            }

            LegacyStorageMigrator.sweepLegacyDiskCaches(cacheDir, "0.5.0-beta.2", nowMs = now)

            assertFalse(cacheDir.resolve("link-thread-cache-v1").exists())
            assertFalse(oldApk.exists())
            assertTrue(currentApk.exists())
            assertFalse(stalePart.exists())
            assertTrue(freshPart.exists())
        } finally {
            cacheDir.deleteRecursively()
        }
    }
}
