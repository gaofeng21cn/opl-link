package cn.onepersonlab.opl.link

import android.content.Context
import org.json.JSONObject
import java.io.File

/**
 * Losslessly adopts OIDC sessions from pre-unification OPL Link Android (`v0.4.0-beta.*`)
 * and removes retired native thread caches, stale OTA APKs, and obsolete preferences.
 */
internal object LegacyStorageMigrator {
    internal const val CURRENT_SESSION_KEY = "gateway.session.v1"
    internal const val LEGACY_SESSION_KEY = "gateway:current"
    internal const val LEGACY_PREFS_NAME = "opl_link_prefs"
    internal const val LEGACY_THREAD_CACHE_DIR = "link-thread-cache-v1"
    private const val STALE_TEMP_MAX_AGE_MS = 3_600_000L

    fun migrateVaultAndPreferences(context: Context, vault: LinkVault) {
        adoptAndPruneVault(
            existingKeys = vault.keys(),
            readEntry = vault::getJson,
            writeEntry = vault::putJson,
            removeEntry = vault::remove,
        )
        runCatching { context.deleteSharedPreferences(LEGACY_PREFS_NAME) }
    }

    fun sweepLegacyDiskCaches(
        cacheDir: File,
        currentVersionName: String,
        nowMs: Long = System.currentTimeMillis(),
    ) {
        runCatching {
            val legacyThreadCache = File(cacheDir, LEGACY_THREAD_CACHE_DIR)
            if (legacyThreadCache.exists()) {
                legacyThreadCache.deleteRecursively()
            }
        }
        runCatching {
            val updatesDir = File(cacheDir, "updates")
            val currentApkName = "opl-link-v${currentVersionName.removePrefix("v")}.apk"
            updatesDir.listFiles()?.forEach { file ->
                if (!file.isFile) return@forEach
                val isStalePart = file.name.endsWith(".part") && nowMs - file.lastModified() > STALE_TEMP_MAX_AGE_MS
                val isInstalledOrOldApk = file.name.endsWith(".apk") && file.name != currentApkName
                if (isStalePart || isInstalledOrOldApk) {
                    file.delete()
                }
            }
        }
        runCatching {
            val sharedDir = File(cacheDir, "shared-workspace")
            sharedDir.listFiles()?.forEach { file ->
                if (file.isFile && nowMs - file.lastModified() > STALE_TEMP_MAX_AGE_MS) {
                    file.delete()
                }
            }
        }
    }

    internal fun adoptAndPruneVault(
        existingKeys: Set<String>,
        readEntry: (String) -> JSONObject?,
        writeEntry: (String, JSONObject) -> Unit,
        removeEntry: (String) -> Unit,
    ) {
        if (CURRENT_SESSION_KEY !in existingKeys && LEGACY_SESSION_KEY in existingKeys) {
            val adopted = convertLegacyOidcSession(readEntry(LEGACY_SESSION_KEY))
            if (adopted != null) {
                runCatching { writeEntry(CURRENT_SESSION_KEY, adopted.toJson()) }
            }
        }
        for (key in existingKeys) {
            if (isRetiredVaultKey(key)) {
                runCatching { removeEntry(key) }
            }
        }
    }

    internal fun convertLegacyOidcSession(legacy: JSONObject?): StoredGatewaySession? {
        if (legacy == null) return null
        val authKind = legacy.optString("authKind", "").trim()
        if (!authKind.equals("oidc", ignoreCase = true)) return null
        val actorId = legacy.optString("id", "").trim()
        val email = legacy.optString("email", "").trim()
        val access = legacy.optString("access", "").trim()
        if (actorId.isEmpty() || email.isEmpty() || access.isEmpty()) return null
        return StoredGatewaySession(
            actorId = actorId,
            email = email,
            displayName = legacy.optString("displayName", "").trim(),
            accessToken = access,
            refreshToken = legacy.optString("refresh", "").trim(),
            accessTokenExpiresAt = legacy.optLong("expiresAt", 0L),
            accountScope = legacy.optString("scope", "").trim().takeIf { it.isNotEmpty() },
        )
    }

    internal fun isRetiredVaultKey(key: String): Boolean =
        key == LEGACY_SESSION_KEY ||
            key.startsWith("host:") ||
            key.startsWith("ui:")
}
