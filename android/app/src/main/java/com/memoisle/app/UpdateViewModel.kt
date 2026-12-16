package com.memoisle.app

import android.content.Context
import androidx.core.content.edit
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.memoisle.app.data.AndroidRelease
import com.memoisle.app.data.shouldPromptRelease
import com.memoisle.app.data.shouldRunForegroundAutoCheck
import com.memoisle.app.ui.UiText
import com.memoisle.app.update.AppUpdater
import com.memoisle.app.update.UpdateVerificationException
import java.io.File
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

enum class UpdatePhase {
    IDLE,
    CHECKING,
    AVAILABLE,
    DOWNLOADING,
    DOWNLOADED,
    FAILED,
    UP_TO_DATE,
}

data class UpdateUiState(
    val phase: UpdatePhase = UpdatePhase.IDLE,
    val release: AndroidRelease? = null,
    /** 下载进度 0..1；总大小未知时为 null。 */
    val progress: Float? = null,
    val downloadedFile: File? = null,
    /** 失败原因或「已是最新」提示。 */
    val message: UiText? = null,
    /** 下载刚完成，界面应自动打开一次系统安装器；打开后调用 [UpdateViewModel.installRequestHandled]。 */
    val installRequested: Boolean = false,
) {
    /** 更新对话框：有更新、下载中、已下载，或下载阶段失败。 */
    val showDialog: Boolean
        get() = release != null && when (phase) {
            UpdatePhase.AVAILABLE, UpdatePhase.DOWNLOADING, UpdatePhase.DOWNLOADED, UpdatePhase.FAILED -> true
            else -> false
        }

    /** 手动检查的结果用 Snackbar 提示：已是最新，或检查本身失败。 */
    val snackbarMessage: UiText?
        get() = message?.takeIf {
            phase == UpdatePhase.UP_TO_DATE || (phase == UpdatePhase.FAILED && release == null)
        }
}

/**
 * 检查与下载安卓端新版本。自动检查每 24 小时最多一次，静默失败；
 * 手动检查总会给出结果。已后台下载的包会直接进入已下载状态。
 * 前台安装仍由界面调用 [AppUpdater.installIntent] 打开系统安装器。
 */
class UpdateViewModel(
    private val updater: AppUpdater,
    private val preferences: UpdatePreferences,
) : ViewModel() {
    private val _uiState = MutableStateFlow(UpdateUiState())
    val uiState: StateFlow<UpdateUiState> = _uiState.asStateFlow()
    private var checkJob: Job? = null
    private var downloadJob: Job? = null

    init {
        viewModelScope.launch { runCatching { updater.cleanup() } }
    }

    val currentVersionName: String get() = updater.currentVersionName

    /** 登录后调用；距上次检查不足 24 小时、或正在处理更新时什么都不做。 */
    fun autoCheck(nowMs: Long = System.currentTimeMillis()) {
        if (_uiState.value.phase != UpdatePhase.IDLE) return
        if (!shouldRunForegroundAutoCheck(
                lastCheckedAtMs = preferences.lastCheckedAtMs,
                nowMs = nowMs,
                needsForegroundPrompt = preferences.needsForegroundPrompt,
            )
        ) {
            return
        }
        check(manual = false, checkedAtMs = nowMs)
    }

    /** 菜单「检查更新」：忽略过的版本也会提示，结果总会告诉用户。 */
    fun manualCheck() {
        // 对话框打开期间菜单点不到；这里只挡住重复点击。
        if (_uiState.value.phase == UpdatePhase.CHECKING || _uiState.value.showDialog) return
        check(manual = true, checkedAtMs = System.currentTimeMillis())
    }

    private fun check(manual: Boolean, checkedAtMs: Long) {
        checkJob?.cancel()
        _uiState.value = UpdateUiState(phase = UpdatePhase.CHECKING)
        checkJob = viewModelScope.launch {
            val release = try {
                updater.fetchLatest()
            } catch (error: CancellationException) {
                throw error
            } catch (_: Exception) {
                _uiState.value = if (manual) {
                    UpdateUiState(phase = UpdatePhase.FAILED, message = UiText.res(R.string.update_error_check_failed))
                } else {
                    // 自动检查静默失败，不记时间，下次启动或登录再试。
                    UpdateUiState()
                }
                return@launch
            }
            // 请求成功（包括服务端还没发布）才算检查过，手动检查也会推迟下一次自动检查。
            preferences.lastCheckedAtMs = checkedAtMs
            if (release != null && shouldPromptRelease(
                    release = release,
                    currentVersionCode = updater.currentVersionCode,
                    ignoredVersionCode = preferences.ignoredVersionCode,
                    manual = manual,
                )
            ) {
                preferences.markForegroundPromptShown(release.versionCode)
                val existing = updater.downloadedApk(release)
                _uiState.value = if (existing != null) {
                    UpdateUiState(
                        phase = UpdatePhase.DOWNLOADED,
                        release = release,
                        progress = 1f,
                        downloadedFile = existing,
                        installRequested = false,
                    )
                } else {
                    UpdateUiState(phase = UpdatePhase.AVAILABLE, release = release)
                }
            } else {
                preferences.clearForegroundPrompt()
                _uiState.value = if (manual) {
                    UpdateUiState(
                        phase = UpdatePhase.UP_TO_DATE,
                        message = UiText.res(R.string.update_msg_up_to_date, updater.currentVersionName),
                    )
                } else {
                    UpdateUiState()
                }
            }
        }
    }

    fun startDownload() {
        val release = _uiState.value.release ?: return
        if (_uiState.value.phase == UpdatePhase.DOWNLOADING) return
        downloadJob?.cancel()
        _uiState.update { it.copy(phase = UpdatePhase.DOWNLOADING, progress = 0f, message = null) }
        downloadJob = viewModelScope.launch {
            try {
                val file = updater.download(release) { downloaded, total ->
                    val progress = if (total > 0) (downloaded.toFloat() / total).coerceIn(0f, 1f) else null
                    // 每 1% 刷新一次，避免下载线程频繁触发重组。
                    _uiState.update { state ->
                        val previous = state.progress
                        if (state.phase != UpdatePhase.DOWNLOADING) {
                            state
                        } else if (progress == null || previous == null || progress - previous >= 0.01f || progress >= 1f) {
                            state.copy(progress = progress)
                        } else {
                            state
                        }
                    }
                }
                _uiState.update {
                    it.copy(
                        phase = UpdatePhase.DOWNLOADED,
                        progress = 1f,
                        downloadedFile = file,
                        installRequested = true,
                    )
                }
            } catch (error: CancellationException) {
                throw error
            } catch (error: UpdateVerificationException) {
                fail(error.text)
            } catch (_: Exception) {
                fail(UiText.res(R.string.update_error_download_failed))
            }
        }
    }

    private fun fail(message: UiText) {
        _uiState.update {
            it.copy(
                phase = UpdatePhase.FAILED,
                progress = null,
                downloadedFile = null,
                message = message,
                installRequested = false,
            )
        }
    }

    fun installRequestHandled() {
        _uiState.update { it.copy(installRequested = false) }
    }

    /** 系统没有能处理安装包的界面等情况；重试会复用已校验的文件。 */
    fun reportInstallFailure() {
        fail(UiText.res(R.string.update_error_installer_failed))
    }

    /** 「稍后」：关闭对话框，正在下载就取消（临时文件随之删除）。 */
    fun dismiss() {
        _uiState.value.release?.versionCode?.let { preferences.markForegroundPromptShown(it) }
        downloadJob?.cancel()
        _uiState.value = UpdateUiState()
    }

    /** 「忽略此版本」：之后自动检查不再提示这个 versionCode，手动检查仍会提示。 */
    fun ignoreRelease() {
        _uiState.value.release?.let { release ->
            preferences.ignoredVersionCode = release.versionCode
            preferences.markForegroundPromptShown(release.versionCode)
            if (preferences.pendingSilentVersionCode == release.versionCode) {
                preferences.clearPendingSilent()
            }
        }
        dismiss()
    }

    /** Snackbar 已经展示过手动检查的结果。 */
    fun messageShown() {
        if (_uiState.value.snackbarMessage != null) {
            _uiState.value = UpdateUiState()
        }
    }

    companion object {
        fun factory(context: Context, updater: AppUpdater): ViewModelProvider.Factory =
            object : ViewModelProvider.Factory {
                @Suppress("UNCHECKED_CAST")
                override fun <T : ViewModel> create(modelClass: Class<T>): T =
                    UpdateViewModel(updater, UpdatePreferences(context.applicationContext)) as T
            }
    }
}

/** 自动检查时间、忽略版本和自动更新开关只存本机，退出登录也保留。 */
class UpdatePreferences(context: Context) {
    private val preferences = context.applicationContext.getSharedPreferences(PREFERENCES_NAME, Context.MODE_PRIVATE)

    var lastCheckedAtMs: Long
        get() = preferences.getLong(KEY_LAST_CHECKED_AT, 0L)
        set(value) = preferences.edit { putLong(KEY_LAST_CHECKED_AT, value) }

    var ignoredVersionCode: Int?
        get() = preferences.getInt(KEY_IGNORED_VERSION_CODE, 0).takeIf { it > 0 }
        set(value) = preferences.edit {
            if (value == null) remove(KEY_IGNORED_VERSION_CODE) else putInt(KEY_IGNORED_VERSION_CODE, value)
        }

    /** 「自动更新」：同时控制后台下载和静默安装，默认开启。 */
    var autoUpdateEnabled: Boolean
        get() = preferences.getBoolean(KEY_AUTO_UPDATE, true)
        set(value) = preferences.edit { putBoolean(KEY_AUTO_UPDATE, value) }

    var pendingSilentVersionCode: Int?
        get() = preferences.getInt(KEY_PENDING_SILENT_VERSION, 0).takeIf { it > 0 }
        set(value) = preferences.edit {
            if (value == null) remove(KEY_PENDING_SILENT_VERSION) else putInt(KEY_PENDING_SILENT_VERSION, value)
        }

    var pendingSilentVersionName: String?
        get() = preferences.getString(KEY_PENDING_SILENT_NAME, null)
        set(value) = preferences.edit {
            if (value.isNullOrBlank()) remove(KEY_PENDING_SILENT_NAME) else putString(KEY_PENDING_SILENT_NAME, value)
        }

    var failedSilentVersionCode: Int?
        get() = preferences.getInt(KEY_FAILED_SILENT_VERSION, 0).takeIf { it > 0 }
        set(value) = preferences.edit {
            if (value == null) remove(KEY_FAILED_SILENT_VERSION) else putInt(KEY_FAILED_SILENT_VERSION, value)
        }

    var failedSilentReason: String?
        get() = preferences.getString(KEY_FAILED_SILENT_REASON, null)
        set(value) = preferences.edit {
            if (value.isNullOrBlank()) remove(KEY_FAILED_SILENT_REASON) else putString(KEY_FAILED_SILENT_REASON, value)
        }

    var needsForegroundPrompt: Boolean
        get() = preferences.getBoolean(KEY_NEEDS_FOREGROUND_PROMPT, false)
        set(value) = preferences.edit { putBoolean(KEY_NEEDS_FOREGROUND_PROMPT, value) }

    var foregroundPromptedVersionCode: Int?
        get() = preferences.getInt(KEY_FOREGROUND_PROMPTED_VERSION, 0).takeIf { it > 0 }
        set(value) = preferences.edit {
            if (value == null) remove(KEY_FOREGROUND_PROMPTED_VERSION) else putInt(KEY_FOREGROUND_PROMPTED_VERSION, value)
        }

    var updateNotificationPermissionAsked: Boolean
        get() = preferences.getBoolean(KEY_NOTIFICATION_PERMISSION_ASKED, false)
        set(value) = preferences.edit { putBoolean(KEY_NOTIFICATION_PERMISSION_ASKED, value) }

    /** 通知没发出去时记下，让下次前台 autoCheck 绕过 24 小时间隔。同一版本已弹过窗则不再记。 */
    fun markForegroundPromptNeeded(versionCode: Int) {
        if (versionCode <= 0 || foregroundPromptedVersionCode == versionCode) return
        preferences.edit {
            putBoolean(KEY_NEEDS_FOREGROUND_PROMPT, true)
            putInt(KEY_FOREGROUND_PROMPT_VERSION, versionCode)
        }
    }

    fun markForegroundPromptShown(versionCode: Int) {
        if (versionCode <= 0) {
            clearForegroundPrompt()
            return
        }
        preferences.edit {
            putBoolean(KEY_NEEDS_FOREGROUND_PROMPT, false)
            putInt(KEY_FOREGROUND_PROMPTED_VERSION, versionCode)
            remove(KEY_FOREGROUND_PROMPT_VERSION)
        }
    }

    fun clearForegroundPrompt() {
        preferences.edit {
            putBoolean(KEY_NEEDS_FOREGROUND_PROMPT, false)
            remove(KEY_FOREGROUND_PROMPT_VERSION)
        }
    }

    fun recordSilentInstallFailure(versionCode: Int, reason: String) {
        preferences.edit {
            putInt(KEY_FAILED_SILENT_VERSION, versionCode)
            putString(KEY_FAILED_SILENT_REASON, reason)
            remove(KEY_PENDING_SILENT_VERSION)
            remove(KEY_PENDING_SILENT_NAME)
        }
    }

    fun clearPendingSilent() {
        preferences.edit {
            remove(KEY_PENDING_SILENT_VERSION)
            remove(KEY_PENDING_SILENT_NAME)
        }
    }

    fun onPackageReplaced() {
        preferences.edit {
            remove(KEY_PENDING_SILENT_VERSION)
            remove(KEY_PENDING_SILENT_NAME)
            remove(KEY_FAILED_SILENT_VERSION)
            remove(KEY_FAILED_SILENT_REASON)
            putBoolean(KEY_NEEDS_FOREGROUND_PROMPT, false)
            remove(KEY_FOREGROUND_PROMPT_VERSION)
            remove(KEY_FOREGROUND_PROMPTED_VERSION)
        }
    }

    private companion object {
        const val PREFERENCES_NAME = "memoisle_updates"
        const val KEY_LAST_CHECKED_AT = "last_checked_at"
        const val KEY_IGNORED_VERSION_CODE = "ignored_version_code"
        const val KEY_AUTO_UPDATE = "auto_update_enabled"
        const val KEY_PENDING_SILENT_VERSION = "pending_silent_version"
        const val KEY_PENDING_SILENT_NAME = "pending_silent_name"
        const val KEY_FAILED_SILENT_VERSION = "failed_silent_version"
        const val KEY_FAILED_SILENT_REASON = "failed_silent_reason"
        const val KEY_NEEDS_FOREGROUND_PROMPT = "needs_foreground_prompt"
        const val KEY_FOREGROUND_PROMPT_VERSION = "foreground_prompt_version"
        const val KEY_FOREGROUND_PROMPTED_VERSION = "foreground_prompted_version"
        const val KEY_NOTIFICATION_PERMISSION_ASKED = "notification_permission_asked"
    }
}
