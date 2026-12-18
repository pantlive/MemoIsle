package com.memoisle.app

import android.Manifest
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.core.content.ContextCompat
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.collectAsState
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import com.memoisle.app.data.ContentDefaults
import com.memoisle.app.sync.MemoSyncScheduler
import com.memoisle.app.sync.WeeklyReviewReminderScheduler
import com.memoisle.app.ui.AuthScreen
import com.memoisle.app.ui.MemoHomeScreen
import com.memoisle.app.ui.MemoIsleTheme
import com.memoisle.app.ui.UpdateDialog
import com.memoisle.app.update.AppUpdateScheduler
import com.memoisle.app.update.AppUpdater
import java.io.File

class MainActivity : ComponentActivity() {
    private val authViewModel: AuthViewModel by viewModels {
        val application = application as MemoIsleApplication
        AuthViewModel.factory(
            application.api,
            application.tokenStore,
            application.repository,
        )
    }
    private val viewModel: MemoViewModel by viewModels {
        MemoViewModel.factory((application as MemoIsleApplication).repository)
    }
    private val vaultViewModel: VaultViewModel by viewModels {
        VaultViewModel.factory((application as MemoIsleApplication).api)
    }
    private val ledgerViewModel: LedgerViewModel by viewModels {
        LedgerViewModel.factory((application as MemoIsleApplication).api)
    }
    private val relayViewModel: RelayViewModel by viewModels {
        RelayViewModel.factory((application as MemoIsleApplication).api)
    }
    private val vehicleViewModel: VehicleViewModel by viewModels {
        VehicleViewModel.factory((application as MemoIsleApplication).api)
    }
    private val forgetViewModel: ForgetViewModel by viewModels {
        ForgetViewModel.factory((application as MemoIsleApplication).api)
    }
    private val appUpdater: AppUpdater by lazy {
        AppUpdater(applicationContext, (application as MemoIsleApplication).api)
    }
    private val updateViewModel: UpdateViewModel by viewModels {
        UpdateViewModel.factory(applicationContext, appUpdater)
    }
    private var sharedText by mutableStateOf<String?>(null)
    // 点每周回顾提醒通知进入时，首页直接打开回顾面板。
    private var openWeeklyReview by mutableStateOf(false)

    /** 主题偏好只存在本机；切换时直接改这个状态，不重建 Activity。 */
    private var themePreference by mutableStateOf(ThemePreference())

    /** 去系统设置授权「安装未知应用」后回来，自动继续安装。 */
    private var installAfterPermission = false
    private var installAfterPermissionFile: File? = null

    /** 顶栏「自动更新」开关；偏好存在本机。 */
    private var autoUpdateEnabled by mutableStateOf(true)

    /** 点「点此安装」通知进入时，在 onResume 走前台 ACTION_VIEW 安装。 */
    private var pendingNotificationInstallCode: Int? = null

    override fun attachBaseContext(newBase: Context) {
        // Android 12 及以下按应用内语言偏好换成对应语言的 Context；13+ 由系统处理。
        super.attachBaseContext(LocaleController.wrap(newBase))
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        updateContentDefaults()
        val languagePreference = LocaleController.currentPreference(this)
        themePreference = ThemeController.load(this)
        autoUpdateEnabled = UpdatePreferences(this).autoUpdateEnabled
        sharedText = extractSharedText(intent)
        openWeeklyReview = intent.wantsWeeklyReview()
        pendingNotificationInstallCode = intent.installUpdateVersionCode()
        extractAuthToken(intent)?.let(authViewModel::completeLogin)
        val systemDark = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
            Configuration.UI_MODE_NIGHT_YES
        applySystemBars(themePreference.mode.isDark(systemDark))
        setContent {
            val darkTheme = themePreference.mode.isDark(isSystemInDarkTheme())
            LaunchedEffect(darkTheme) {
                // 深浅变化时让状态栏和导航栏的图标颜色跟着变。
                applySystemBars(darkTheme)
            }
            val authState by authViewModel.uiState.collectAsState()
            val updateState by updateViewModel.uiState.collectAsState()
            val context = LocalContext.current
            val uriHandler = LocalUriHandler.current
            val notificationPermissionLauncher = rememberLauncherForActivityResult(
                ActivityResultContracts.RequestPermission(),
            ) { }
            val requestUpdateNotifications: (Boolean) -> Unit = { force ->
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                    ContextCompat.checkSelfPermission(
                        this@MainActivity,
                        Manifest.permission.POST_NOTIFICATIONS,
                    ) != PackageManager.PERMISSION_GRANTED
                ) {
                    val prefs = UpdatePreferences(this@MainActivity)
                    if (force || !prefs.updateNotificationPermissionAsked) {
                        prefs.updateNotificationPermissionAsked = true
                        notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                    }
                }
            }
            if (authState.status == AuthStatus.AUTHENTICATED) {
                DisposableEffect(authState.user?.id) {
                    // 传输轮询跟随 Activity，离开传输页也能收消息。
                    val observer = LifecycleEventObserver { _, event ->
                        when (event) {
                            Lifecycle.Event.ON_START -> {
                                relayViewModel.startPolling()
                                // 登录与回到前台时，按手机当天日期更新首页角标。
                                vehicleViewModel.load()
                            }
                            Lifecycle.Event.ON_STOP -> relayViewModel.stopPolling()
                            else -> Unit
                        }
                    }
                    lifecycle.addObserver(observer)
                    onDispose {
                        lifecycle.removeObserver(observer)
                        relayViewModel.stopPolling()
                    }
                }
            }
            LaunchedEffect(authState.status, authState.user?.id) {
                if (authState.status == AuthStatus.AUTHENTICATED) {
                    // 每次登录（包括退出后重新登录）都重新拉取当前账号的数据。
                    MemoSyncScheduler.schedule(context)
                    WeeklyReviewReminderScheduler.schedule(context)
                    viewModel.refresh()
                    // 只有正式包自动检查更新；debug 包包名不同，也装不上正式包。
                    if (!BuildConfig.DEBUG) {
                        AppUpdateScheduler.schedule(context)
                        updateViewModel.autoCheck()
                    }
                } else if (authState.status == AuthStatus.ANONYMOUS) {
                    MemoSyncScheduler.cancel(context)
                    // 退出登录后不再提醒；设置保留在本机，重新登录时按原设置恢复。
                    WeeklyReviewReminderScheduler.cancel(context)
                    // 退出登录后内存里不留解锁后的库密钥。
                    vaultViewModel.reset()
                    ledgerViewModel.reset()
                    relayViewModel.reset()
                    forgetViewModel.reset()
                    vehicleViewModel.reset()
                    updateViewModel.dismiss()
                }
            }
            LaunchedEffect(updateState.installRequested) {
                if (updateState.installRequested) {
                    updateViewModel.installRequestHandled()
                    updateState.downloadedFile?.let(::installUpdate)
                }
            }
            LaunchedEffect(updateState.showDialog) {
                if (updateState.showDialog) {
                    requestUpdateNotifications(false)
                }
            }
            MemoIsleTheme(mode = themePreference.mode, accent = themePreference.accent) {
                when (authState.status) {
                    AuthStatus.AUTHENTICATED -> MemoHomeScreen(
                        viewModel = viewModel,
                        vaultViewModel = vaultViewModel,
                        ledgerViewModel = ledgerViewModel,
                        relayViewModel = relayViewModel,
                        forgetViewModel = forgetViewModel,
                        vehicleViewModel = vehicleViewModel,
                        sharedText = sharedText,
                        onSharedTextConsumed = { sharedText = null },
                        openWeeklyReview = openWeeklyReview,
                        onWeeklyReviewOpened = { openWeeklyReview = false },
                        onLogout = authViewModel::logout,
                        updateCheckMessage = updateState.snackbarMessage,
                        isCheckingUpdate = updateState.phase == UpdatePhase.CHECKING,
                        onCheckUpdate = updateViewModel::manualCheck,
                        autoUpdateEnabled = autoUpdateEnabled,
                        onAutoUpdateChange = { enabled ->
                            autoUpdateEnabled = enabled
                            AppUpdateScheduler.setEnabled(this@MainActivity, enabled)
                            if (enabled) {
                                requestUpdateNotifications(true)
                            }
                        },
                        onUpdateMessageShown = updateViewModel::messageShown,
                        languagePreference = languagePreference,
                        onLanguageChange = { language ->
                            if (language != languagePreference) {
                                LocaleController.setPreference(this@MainActivity, language)
                            }
                        },
                        themePreference = themePreference,
                        onThemeChange = { preference ->
                            if (preference != themePreference) {
                                themePreference = preference
                                ThemeController.save(this@MainActivity, preference)
                            }
                        },
                    )
                    AuthStatus.LOADING, AuthStatus.ANONYMOUS -> AuthScreen(
                        viewModel = authViewModel,
                        onOpenProvider = { provider ->
                            uriHandler.openUri(authViewModel.authorizationUrl(provider))
                        },
                    )
                }
                if (authState.status == AuthStatus.AUTHENTICATED && updateState.showDialog) {
                    UpdateDialog(
                        state = updateState,
                        currentVersionName = BuildConfig.VERSION_NAME,
                        onUpdate = updateViewModel::startDownload,
                        onInstall = { updateState.downloadedFile?.let(::installUpdate) },
                        onLater = updateViewModel::dismiss,
                        onIgnore = updateViewModel::ignoreRelease,
                    )
                }
            }
        }
    }

    /** 系统栏透明铺满；按界面实际的深浅决定状态栏、导航栏图标用浅色还是深色。 */
    private fun applySystemBars(dark: Boolean) {
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT) { dark },
            // 三键导航时与 enableEdgeToEdge 默认的半透明遮罩一致。
            navigationBarStyle = SystemBarStyle.auto(LIGHT_NAV_SCRIM, DARK_NAV_SCRIM) { dark },
        )
    }

    /** 新建内容时写进数据的默认标题按当前界面语言填写（切换语言后 Activity 重建会再次调用）。 */
    private fun updateContentDefaults() {
        ContentDefaults.ideaTitle = getString(R.string.content_default_idea_title)
        ContentDefaults.voiceBody = getString(R.string.content_default_voice_body)
        ContentDefaults.resourceTitle = getString(R.string.content_default_resource_title)
        ContentDefaults.imageTitle = getString(R.string.content_default_image_title)
        ContentDefaults.meetingRecording = getString(R.string.content_default_meeting_recording)
        ContentDefaults.voiceRecording = getString(R.string.content_default_voice_recording)
        ContentDefaults.untitled = getString(R.string.content_default_untitled)
        ContentDefaults.otherProvider = getString(R.string.common_other)
    }

    override fun onResume() {
        super.onResume()
        pendingNotificationInstallCode?.let { versionCode ->
            pendingNotificationInstallCode = null
            appUpdater.downloadedApk(versionCode)?.let(::installUpdate)
        }
        if (installAfterPermission && appUpdater.canRequestPackageInstalls()) {
            installAfterPermission = false
            val apk = installAfterPermissionFile
                ?: updateViewModel.uiState.value.downloadedFile?.takeIf {
                    updateViewModel.uiState.value.phase == UpdatePhase.DOWNLOADED
                }
            installAfterPermissionFile = null
            apk?.let(::installUpdate)
        }
    }

    /** 没有安装未知应用权限时先跳到系统设置；有权限则交给系统安装器，由用户确认。 */
    private fun installUpdate(apk: File) {
        UpdatePreferences(this).clearPendingSilent()
        if (!apk.isFile) {
            updateViewModel.reportInstallFailure()
            return
        }
        if (!appUpdater.canRequestPackageInstalls()) {
            installAfterPermission = true
            installAfterPermissionFile = apk
            try {
                startActivity(appUpdater.unknownSourcesSettingsIntent())
            } catch (_: ActivityNotFoundException) {
                installAfterPermission = false
                installAfterPermissionFile = null
                updateViewModel.reportInstallFailure()
            }
            return
        }
        installAfterPermissionFile = null
        try {
            startActivity(appUpdater.installIntent(apk))
        } catch (_: ActivityNotFoundException) {
            updateViewModel.reportInstallFailure()
        } catch (_: IllegalArgumentException) {
            // FileProvider 未开放该目录时抛出；正常不会发生。
            updateViewModel.reportInstallFailure()
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        sharedText = extractSharedText(intent)
        openWeeklyReview = intent.wantsWeeklyReview()
        intent.installUpdateVersionCode()?.let { pendingNotificationInstallCode = it }
        extractAuthToken(intent)?.let(authViewModel::completeLogin)
    }

    private fun Intent?.wantsWeeklyReview(): Boolean =
        this?.getBooleanExtra(WeeklyReviewReminderScheduler.EXTRA_OPEN_WEEKLY_REVIEW, false) == true

    private fun Intent?.installUpdateVersionCode(): Int? {
        if (this?.getBooleanExtra(AppUpdateScheduler.EXTRA_INSTALL_UPDATE, false) != true) return null
        return getIntExtra(AppUpdateScheduler.EXTRA_UPDATE_VERSION_CODE, 0).takeIf { it > 0 }
    }

    private fun extractSharedText(intent: Intent?): String? {
        if (intent?.action != Intent.ACTION_SEND || intent.type != "text/plain") {
            return null
        }
        return intent.getStringExtra(Intent.EXTRA_TEXT)?.trim()?.ifEmpty { null }
    }

    private companion object {
        val LIGHT_NAV_SCRIM = Color.argb(0xE6, 0xFF, 0xFF, 0xFF)
        val DARK_NAV_SCRIM = Color.argb(0x80, 0x1B, 0x1B, 0x1B)
    }

    private fun extractAuthToken(intent: Intent?): String? {
        val data: Uri = intent?.data ?: return null
        if (data.scheme != "memoisle" || data.host != "auth" || data.path != "/callback") {
            return null
        }
        val fragment = data.fragment ?: return null
        return fragment.split("&")
            .firstOrNull { it.startsWith("access_token=") }
            ?.substringAfter("=")
            ?.takeIf { it.isNotBlank() }
    }
}
