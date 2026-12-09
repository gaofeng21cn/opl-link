package cn.onepersonlab.opl.link

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import okhttp3.Authenticator
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.URI
import java.net.URLDecoder
import java.net.URLEncoder
import java.security.MessageDigest
import java.util.Locale
import java.util.concurrent.TimeUnit

internal data class SemVer(
    val major: Int,
    val minor: Int,
    val patch: Int,
    val preTag: String?,
    val preNumber: Int?,
) : Comparable<SemVer> {
    override fun compareTo(other: SemVer): Int {
        compareValues(major, other.major).let { if (it != 0) return it }
        compareValues(minor, other.minor).let { if (it != 0) return it }
        compareValues(patch, other.patch).let { if (it != 0) return it }
        if (preTag == null && other.preTag == null) return 0
        if (preTag == null) return 1
        if (other.preTag == null) return -1
        preTag.compareTo(other.preTag).let { if (it != 0) return it }
        return compareValues(preNumber ?: 0, other.preNumber ?: 0)
    }

    companion object {
        private val PATTERN = Regex("^(?:android-)?v?(\\d+)\\.(\\d+)\\.(\\d+)(?:-([A-Za-z]+)(?:\\.(\\d+))?)?$")

        fun parse(raw: String): SemVer? {
            val match = PATTERN.matchEntire(raw.trim()) ?: return null
            return SemVer(
                major = match.groupValues[1].toIntOrNull() ?: return null,
                minor = match.groupValues[2].toIntOrNull() ?: return null,
                patch = match.groupValues[3].toIntOrNull() ?: return null,
                preTag = match.groupValues[4].takeIf { it.isNotEmpty() }?.lowercase(Locale.ROOT),
                preNumber = match.groupValues[5].toIntOrNull(),
            )
        }
    }
}

internal data class AppReleaseCandidate(
    val tag: String,
    val version: String,
    val downloadUrl: String,
    val fallbackUrl: String?,
    val expectedSha256: String?,
    val sourceLabel: String,
)

internal class AppUpdater(
    private val context: Context,
    private val currentVersionName: String,
    baseClient: OkHttpClient = OkHttpClient(),
) {
    private val appContext = context.applicationContext
    private val http = baseClient.newBuilder()
        .followRedirects(true)
        .followSslRedirects(true)
        .retryOnConnectionFailure(true)
        .authenticator(Authenticator.NONE)
        .callTimeout(10, TimeUnit.MINUTES)
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .addNetworkInterceptor { chain ->
            requireAllowlistedHttpsUrl(chain.request().url.toString())
            chain.proceed(chain.request())
        }
        .build()

    fun peekLatestUpdate(includePrereleases: Boolean = true): AppReleaseCandidate? {
        return findLatestCandidate(includePrereleases)
    }

    fun checkAndInstallLatest(includePrereleases: Boolean = true): Pair<String, String> {
        val candidate = findLatestCandidate(includePrereleases)
            ?: return "up_to_date" to "当前已是最新版本（$currentVersionName）。"
        val apkFile = downloadAndVerify(candidate)
        return if (!appContext.packageManager.canRequestPackageInstalls()) {
            val settingsIntent = Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:${appContext.packageName}"),
            ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            appContext.startActivity(settingsIntent)
            "permission_required" to "已下载 v${candidate.version}，请在系统设置中允许安装应用后重新触发检查。"
        } else {
            val apkUri = FileProvider.getUriForFile(appContext, "${appContext.packageName}.files", apkFile)
            val installIntent = Intent(Intent.ACTION_VIEW)
                .setDataAndType(apkUri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            appContext.startActivity(installIntent)
            "installing" to "已下载并验证 v${candidate.version}（${candidate.sourceLabel}），正在调起系统安装器…"
        }
    }

    internal fun findLatestCandidate(includePrereleases: Boolean = true): AppReleaseCandidate? {
        val currentSemVer = SemVer.parse(currentVersionName)
        var best: Pair<SemVer, AppReleaseCandidate>? = null
        val sources = listOf(
            FeedSource(
                repo = PRIMARY_REPO,
                atomUrl = "$MIRROR_BASE_URL/feeds/opl-link/releases.atom",
                expandedBase = "$MIRROR_BASE_URL/feeds/opl-link/expanded_assets",
                downloadBase = "$MIRROR_BASE_URL/link-releases",
                fallbackDownloadBase = "https://github.com/$PRIMARY_REPO/releases/download",
                label = SOURCE_MIRROR,
            ),
            FeedSource(
                repo = PRIMARY_REPO,
                atomUrl = "https://github.com/$PRIMARY_REPO/releases.atom",
                expandedBase = "https://github.com/$PRIMARY_REPO/releases/expanded_assets",
                downloadBase = "https://github.com/$PRIMARY_REPO/releases/download",
                fallbackDownloadBase = "$MIRROR_BASE_URL/link-releases",
                label = SOURCE_GITHUB,
            ),
        )
        for (src in sources) {
            val result = runCatching { queryFeedSource(src, includePrereleases) }.getOrNull() ?: continue
            best = result
            break
        }
        if (best == null) {
            best = runCatching { queryGitHubApi(PRIMARY_REPO, includePrereleases) }.getOrNull()
        }
        val (candidateVer, candidate) = best ?: return null
        val isNewer = if (currentSemVer == null) {
            candidate.tag.removePrefix("v") != currentVersionName
        } else {
            candidateVer > currentSemVer
        }
        return if (isNewer) candidate else null
    }

    private data class FeedSource(
        val repo: String,
        val atomUrl: String,
        val expandedBase: String,
        val downloadBase: String,
        val fallbackDownloadBase: String?,
        val label: String,
    )

    private fun queryFeedSource(source: FeedSource, includePrereleases: Boolean): Pair<SemVer, AppReleaseCandidate>? {
        val atomXml = fetchUtf8(source.atomUrl, MAX_CHECKSUMS_BYTES)
        val tags = parseAtomReleaseTags(atomXml, source.repo).take(8)
        var best: Pair<SemVer, AppReleaseCandidate>? = null
        for (tag in tags) {
            val ver = SemVer.parse(tag) ?: continue
            if (!includePrereleases && ver.preTag != null) continue
            val html = runCatching { fetchUtf8("${source.expandedBase}/$tag", MAX_CHECKSUMS_BYTES) }.getOrNull() ?: continue
            val names = parseExpandedAssetNames(html, source.repo, tag)
            if (EXPECTED_ASSET !in names) continue
            val checksum = if ("SHA256SUMS.txt" in names) {
                runCatching {
                    parseChecksumFromText(fetchUtf8("${source.downloadBase}/$tag/SHA256SUMS.txt", MAX_CHECKSUMS_BYTES), EXPECTED_ASSET)
                }.getOrNull()
            } else null
            val candidate = AppReleaseCandidate(
                tag = tag,
                version = formatVersion(ver),
                downloadUrl = "${source.downloadBase}/$tag/$EXPECTED_ASSET",
                fallbackUrl = source.fallbackDownloadBase?.let { "$it/$tag/$EXPECTED_ASSET" },
                expectedSha256 = checksum,
                sourceLabel = source.label,
            )
            if (best == null || ver > best.first) best = ver to candidate
        }
        return best
    }

    private fun queryGitHubApi(repo: String, includePrereleases: Boolean): Pair<SemVer, AppReleaseCandidate>? {
        val raw = fetchUtf8("https://api.github.com/repos/$repo/releases?per_page=15", MAX_API_BYTES, accept = "application/vnd.github+json")
        val arr = JSONArray(raw)
        var best: Pair<SemVer, AppReleaseCandidate>? = null
        for (i in 0 until arr.length()) {
            val entry = arr.optJSONObject(i) ?: continue
            if (entry.optBoolean("draft", false)) continue
            val prerelease = entry.optBoolean("prerelease", false)
            if (!includePrereleases && prerelease) continue
            val tag = entry.optString("tag_name", "").trim()
            val ver = SemVer.parse(tag) ?: continue
            val assets = entry.optJSONArray("assets") ?: continue
            for (j in 0 until assets.length()) {
                val asset = assets.optJSONObject(j) ?: continue
                if (asset.optString("name") != EXPECTED_ASSET) continue
                val url = asset.optString("browser_download_url", "")
                if (runCatching { requireAllowlistedHttpsUrl(url) }.isFailure) continue
                val digest = parseSha256Digest(asset.optString("digest"))
                val candidate = AppReleaseCandidate(
                    tag = tag,
                    version = formatVersion(ver),
                    downloadUrl = url,
                    fallbackUrl = "$MIRROR_BASE_URL/link-releases/$tag/$EXPECTED_ASSET",
                    expectedSha256 = digest,
                    sourceLabel = SOURCE_GITHUB,
                )
                if (best == null || ver > best.first) best = ver to candidate
            }
        }
        return best
    }

    private fun downloadAndVerify(candidate: AppReleaseCandidate): File {
        val dir = File(appContext.cacheDir, "updates").apply { mkdirs() }
        val target = File(dir, "opl-link-${candidate.tag}.apk")
        val urls = listOfNotNull(candidate.downloadUrl, candidate.fallbackUrl).distinct()
        var lastError: Throwable? = null
        for (url in urls) {
            val part = File(dir, "opl-link-${candidate.tag}.apk.part")
            part.delete()
            val ok = runCatching {
                requireAllowlistedHttpsUrl(url)
                val req = Request.Builder().url(url).header("User-Agent", "opl-link/$currentVersionName (android)").build()
                http.newCall(req).execute().use { res ->
                    if (!res.isSuccessful) throw IOException("下载更新包失败（HTTP ${res.code}）。")
                    val body = res.body ?: throw IOException("更新包响应为空。")
                    val md = MessageDigest.getInstance("SHA-256")
                    var total = 0L
                    body.byteStream().use { input ->
                        FileOutputStream(part).use { out ->
                            val buf = ByteArray(16 * 1024)
                            while (true) {
                                val n = input.read(buf)
                                if (n <= 0) break
                                total += n
                                if (total > MAX_APK_BYTES) throw IOException("更新包超出大小限制。")
                                md.update(buf, 0, n)
                                out.write(buf, 0, n)
                            }
                        }
                    }
                    val actualSha = md.digest().joinToString("") { "%02x".format(Locale.ROOT, it) }
                    candidate.expectedSha256?.let { expected ->
                        if (actualSha != expected.lowercase(Locale.ROOT)) {
                            throw IOException("安装包 SHA-256 校验未通过。")
                        }
                    }
                    verifyApkSigner(part)
                    target.delete()
                    if (!part.renameTo(target)) throw IOException("无法写入已校验的安装包。")
                }
            }
            if (ok.isSuccess) return target
            part.delete()
            lastError = ok.exceptionOrNull()
        }
        throw lastError ?: IOException("下载更新包失败。")
    }

    @Suppress("DEPRECATION")
    private fun verifyApkSigner(apk: File) {
        val pm = appContext.packageManager
        val flags = PackageManager.GET_SIGNING_CERTIFICATES
        val pkgInfo = pm.getPackageArchiveInfo(apk.absolutePath, flags)
            ?: throw IOException("无法解析安装包签名。")
        if (pkgInfo.packageName != appContext.packageName) {
            throw IOException("安装包应用 ID 不匹配。")
        }
        val signingInfo = pkgInfo.signingInfo ?: throw IOException("安装包缺少签名。")
        val signers = if (signingInfo.hasMultipleSigners()) {
            signingInfo.apkContentsSigners
        } else {
            signingInfo.signingCertificateHistory
        }.orEmpty().map { sig ->
            MessageDigest.getInstance("SHA-256").digest(sig.toByteArray())
                .joinToString("") { "%02x".format(Locale.ROOT, it) }
        }.toSet()
        if (PINNED_RELEASE_CERT_SHA256 !in signers) {
            throw IOException("安装包签名证书与官方发布证书不匹配。")
        }
    }

    private fun fetchUtf8(url: String, maxBytes: Int, accept: String = "*/*"): String {
        requireAllowlistedHttpsUrl(url)
        val req = Request.Builder()
            .url(url)
            .header("Accept", accept)
            .header("User-Agent", "opl-link/$currentVersionName (android)")
            .build()
        http.newCall(req).execute().use { res ->
            if (!res.isSuccessful) throw IOException("检查更新失败（HTTP ${res.code}）。")
            val source = res.body?.source() ?: throw IOException("更新响应为空。")
            if (source.request(maxBytes + 1L)) throw IOException("更新响应过大。")
            return source.readByteArray().toString(Charsets.UTF_8)
        }
    }

    companion object {
        internal const val PRIMARY_REPO = "gaofeng21cn/opl-link"
        internal const val MIRROR_BASE_URL = "https://dl.medopl.com"
        internal const val EXPECTED_ASSET = "app-base-release.apk"
        internal const val PINNED_RELEASE_CERT_SHA256 =
            "06656ff9f6f32d4e42670b3128391a8f6d5d350057ad816e049114b41923e814"
        private const val SOURCE_MIRROR = "dl.medopl.com (香港边缘加速)"
        private const val SOURCE_GITHUB = "GitHub Releases"
        private const val MAX_API_BYTES = 2 * 1024 * 1024
        private const val MAX_CHECKSUMS_BYTES = 256 * 1024
        private const val MAX_APK_BYTES = 256L * 1024 * 1024
        internal val ALLOWED_HOSTS = setOf(
            "api.github.com",
            "github.com",
            "objects.githubusercontent.com",
            "release-assets.githubusercontent.com",
            "dl.medopl.com",
        )

        private fun formatVersion(ver: SemVer): String =
            "${ver.major}.${ver.minor}.${ver.patch}" +
                (ver.preTag?.let { "-$it" + (ver.preNumber?.let { n -> ".$n" } ?: "") } ?: "")

        internal fun requireAllowlistedHttpsUrl(rawUrl: String) {
            val uri = URI(rawUrl)
            val scheme = uri.scheme?.lowercase(Locale.ROOT)
            val host = uri.host?.lowercase(Locale.ROOT)
            require(scheme == "https" && uri.rawUserInfo == null && host in ALLOWED_HOSTS) {
                "拒绝访问未授权的更新域名：$host"
            }
        }

        internal fun parseAtomReleaseTags(xml: String, repo: String): List<String> {
            val pattern = Regex("/${Regex.escape(repo)}/releases/tag/([^\"<\\s?#]+)")
            return pattern.findAll(xml).mapNotNull { match ->
                runCatching { URLDecoder.decode(match.groupValues[1], "UTF-8").trim() }.getOrNull()
                    ?.takeIf { it.isNotEmpty() }
            }.distinct().toList()
        }

        internal fun parseExpandedAssetNames(html: String, repo: String, tag: String): Set<String> {
            val encodedTag = URLEncoder.encode(tag, "UTF-8").replace("+", "%20")
            val tagPattern = "(?:${Regex.escape(tag)}|${Regex.escape(encodedTag)})"
            val pattern = Regex("/${Regex.escape(repo)}/releases/download/$tagPattern/([^\"<\\s?#]+)")
            return pattern.findAll(html).mapNotNull { match ->
                runCatching { URLDecoder.decode(match.groupValues[1], "UTF-8").trim() }.getOrNull()
                    ?.takeIf { it.isNotEmpty() }
            }.toSet()
        }

        internal fun parseSha256Digest(raw: String?): String? {
            val trimmed = raw?.trim()?.lowercase(Locale.ROOT) ?: return null
            val hex = if (trimmed.startsWith("sha256:")) trimmed.removePrefix("sha256:") else trimmed
            return hex.takeIf { it.matches(Regex("^[0-9a-f]{64}$")) }
        }

        internal fun parseChecksumFromText(text: String, assetName: String): String? {
            for (line in text.lineSequence()) {
                val trimmed = line.trim()
                if (trimmed.isEmpty() || trimmed.startsWith("#")) continue
                val parts = trimmed.split(Regex("\\s+"), limit = 2)
                if (parts.size != 2) continue
                val digest = parseSha256Digest(parts[0]) ?: continue
                val file = parts[1].removePrefix("*").substringAfterLast('/')
                if (file == assetName) return digest
            }
            return null
        }
    }
}
