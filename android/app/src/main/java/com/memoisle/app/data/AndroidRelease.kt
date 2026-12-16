package com.memoisle.app.data

import org.json.JSONObject

/** 自动检查最多每 24 小时一次。 */
const val UPDATE_AUTO_CHECK_INTERVAL_MS = 24L * 60 * 60 * 1000

private const val UPDATE_APK_PREFIX = "memoisle-"
private const val UPDATE_APK_SUFFIX = ".apk"
private val SHA256_PATTERN = Regex("^[0-9a-f]{64}$")

/**
 * 服务端 `GET /android/latest` 返回的已发布安装包信息。
 * [downloadUrl] 是相对 API 根地址的路径，客户端只用固定的下载接口，不跟随任意地址。
 */
data class AndroidRelease(
    val versionCode: Int,
    val versionName: String,
    val sha256: String,
    val size: Long,
    val releaseNotes: String,
    val downloadUrl: String,
) {
    companion object {
        /** 字段缺失或明显不合法时返回 null，按「没有可用更新」处理。 */
        fun fromJson(json: JSONObject): AndroidRelease? {
            val versionCode = json.opt("version_code") as? Number ?: return null
            val versionName = json.optStringOrNull("version_name")?.trim()?.ifEmpty { null } ?: return null
            val sha256 = json.optStringOrNull("sha256")?.trim()?.lowercase() ?: return null
            val size = json.opt("size") as? Number ?: return null
            val code = versionCode.toInt()
            if (code <= 0 || code.toDouble() != versionCode.toDouble()) return null
            if (!SHA256_PATTERN.matches(sha256)) return null
            if (size.toLong() <= 0) return null
            return AndroidRelease(
                versionCode = code,
                versionName = versionName,
                sha256 = sha256,
                size = size.toLong(),
                releaseNotes = json.optStringOrNull("release_notes")?.trim().orEmpty(),
                downloadUrl = json.optStringOrNull("download_url")?.trim()?.ifEmpty { null }
                    ?: "android/download",
            )
        }
    }
}

private fun JSONObject.optStringOrNull(name: String): String? =
    if (!has(name) || isNull(name)) null else opt(name) as? String

/** 服务端版本比本机新才算有更新。 */
fun isNewerRelease(release: AndroidRelease, currentVersionCode: Int): Boolean =
    release.versionCode > currentVersionCode

/**
 * 是否弹出更新提示。手动检查只看是否更新；
 * 自动检查还要跳过用户点过「忽略此版本」的那个 versionCode。
 */
fun shouldPromptRelease(
    release: AndroidRelease,
    currentVersionCode: Int,
    ignoredVersionCode: Int?,
    manual: Boolean,
): Boolean {
    if (!isNewerRelease(release, currentVersionCode)) return false
    return manual || release.versionCode != ignoredVersionCode
}

/** 距上次自动检查满 24 小时才再查；系统时间被往回调时也重新检查。 */
fun shouldAutoCheck(
    lastCheckedAtMs: Long,
    nowMs: Long,
    intervalMs: Long = UPDATE_AUTO_CHECK_INTERVAL_MS,
): Boolean = lastCheckedAtMs <= 0 || nowMs < lastCheckedAtMs || nowMs - lastCheckedAtMs >= intervalMs

/** 下载完成并校验通过的更新包文件名。 */
fun updateApkFileName(versionCode: Int): String = "$UPDATE_APK_PREFIX$versionCode$UPDATE_APK_SUFFIX"

/** 从更新包文件名取回 versionCode，不是更新包时返回 null。 */
fun updateApkVersionCode(fileName: String): Int? {
    if (!fileName.startsWith(UPDATE_APK_PREFIX) || !fileName.endsWith(UPDATE_APK_SUFFIX)) return null
    return fileName.removePrefix(UPDATE_APK_PREFIX).removeSuffix(UPDATE_APK_SUFFIX).toIntOrNull()
}

/** 启动清理时只保留比本机新、且已校验完成的更新包，下载到一半的临时文件和旧包都删掉。 */
fun isStaleUpdateFile(fileName: String, currentVersionCode: Int): Boolean {
    val versionCode = updateApkVersionCode(fileName) ?: return true
    return versionCode <= currentVersionCode
}

/**
 * 是否在后台自动下载。开关关闭、计费网络、不是新版本、或用户已忽略该版本时都不下载。
 */
fun shouldBackgroundDownload(
    release: AndroidRelease,
    currentVersionCode: Int,
    ignoredVersionCode: Int?,
    autoUpdateEnabled: Boolean,
    unmeteredNetwork: Boolean,
): Boolean {
    if (!autoUpdateEnabled || !unmeteredNetwork) return false
    return shouldPromptRelease(release, currentVersionCode, ignoredVersionCode, manual = false)
}

/** PackageInstaller 免确认安装要求 Android 12（API 31）。 */
const val MIN_SDK_SILENT_INSTALL = 31

/** 后台安装方式：免确认、等到退到后台、或发通知让用户确认。 */
enum class InstallMode {
    SILENT,
    DEFER_UNTIL_BACKGROUND,
    NOTIFY,
}

/**
 * 是否走免确认静默安装。
 *
 * 同时满足 sdk≥31、安装来源等于本包名、已允许安装未知应用、开关开启时才可以静默；
 * 这些条件满足但应用还在前台时，返回 [InstallMode.DEFER_UNTIL_BACKGROUND]，避免安装过程杀掉前台进程。
 */
fun decideInstallMode(
    sdkInt: Int,
    installerPackage: String?,
    ownPackage: String,
    canRequestInstalls: Boolean,
    autoUpdateEnabled: Boolean,
    appInForeground: Boolean,
): InstallMode {
    val canSilent = sdkInt >= MIN_SDK_SILENT_INSTALL &&
        !installerPackage.isNullOrEmpty() &&
        installerPackage == ownPackage &&
        canRequestInstalls &&
        autoUpdateEnabled
    if (!canSilent) return InstallMode.NOTIFY
    return if (appInForeground) InstallMode.DEFER_UNTIL_BACKGROUND else InstallMode.SILENT
}

/**
 * 后台检查是否可以推迟前台 autoCheck。
 * NOTIFY / 等退到后台再装时不能推迟：没通知权限时用户必须还能看到原来的更新弹窗。
 * 只有已经提交静默安装时才占用 24 小时额度。
 */
fun shouldSuppressForegroundAutoCheck(mode: InstallMode): Boolean =
    mode == InstallMode.SILENT

/**
 * 通知没发出去、或应用还在前台等退后台再装时，下次前台 autoCheck 应绕过 24 小时间隔。
 * 同一版本已经弹过窗则不再强制，避免冷启动 Worker 反复打断「稍后」。
 */
fun shouldRequestForegroundPrompt(
    mode: InstallMode,
    notificationPosted: Boolean,
    alreadyPromptedVersionCode: Int?,
    releaseVersionCode: Int,
): Boolean {
    if (alreadyPromptedVersionCode == releaseVersionCode) return false
    return when (mode) {
        InstallMode.SILENT -> false
        InstallMode.DEFER_UNTIL_BACKGROUND -> true
        InstallMode.NOTIFY -> !notificationPosted
    }
}

/** 有待前台提示的版本时，即使距上次检查不足 24 小时也要再跑 autoCheck。 */
fun shouldRunForegroundAutoCheck(
    lastCheckedAtMs: Long,
    nowMs: Long,
    needsForegroundPrompt: Boolean,
    intervalMs: Long = UPDATE_AUTO_CHECK_INTERVAL_MS,
): Boolean = needsForegroundPrompt || shouldAutoCheck(lastCheckedAtMs, nowMs, intervalMs)
