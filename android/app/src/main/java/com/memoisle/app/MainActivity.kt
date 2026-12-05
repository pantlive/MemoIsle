package com.memoisle.app

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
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
import com.memoisle.app.ui.AuthScreen
import com.memoisle.app.ui.MemoHomeScreen
import com.memoisle.app.ui.MemoIsleTheme
import com.memoisle.app.ui.UpdateDialog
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

    /** 去系统设置授权「安装未知应用」后回来，自动继续安装。 */
    private var installAfterPermission = false

    override fun attachBaseContext(newBase: Context) {
        // Android 12 及以下按应用内语言偏好换成对应语言的 Context；13+ 由系统处理。
        super.attachBaseContext(LocaleController.wrap(newBase))
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        updateContentDefaults()
        val languagePreference = LocaleController.currentPreference(this)
        sharedText = extractSharedText(intent)
        extractAuthToken(intent)?.let(authViewModel::completeLogin)
        enableEdgeToEdge()
        setContent {
            val authState by authViewModel.uiState.collectAsState()
            val updateState by updateViewModel.uiState.collectAsState()
            val context = LocalContext.current
            val uriHandler = LocalUriHandler.current
            if (authState.status == AuthStatus.AUTHENTICATED) {
                DisposableEffect(authState.user?.id) {
                    // 传输轮询跟随 Activity，离开传输页也能收消息。
                    val observer = LifecycleEventObserver { _, event ->
                        when (event) {
                            Lifecycle.Event.ON_START -> relayViewModel.startPolling()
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
                    viewModel.refresh()
                    // 只有正式包自动检查更新；debug 包包名不同，也装不上正式包。
                    if (!BuildConfig.DEBUG) {
                        updateViewModel.autoCheck()
                    }
                } else if (authState.status == AuthStatus.ANONYMOUS) {
                    MemoSyncScheduler.cancel(context)
                    // 退出登录后内存里不留解锁后的库密钥。
                    vaultViewModel.reset()
                    ledgerViewModel.reset()
                    relayViewModel.reset()
                    forgetViewModel.reset()
                    updateViewModel.dismiss()
                }
            }
            LaunchedEffect(updateState.installRequested) {
                if (updateState.installRequested) {
                    updateViewModel.installRequestHandled()
                    updateState.downloadedFile?.let(::installUpdate)
                }
            }
            MemoIsleTheme {
                when (authState.status) {
                    AuthStatus.AUTHENTICATED -> MemoHomeScreen(
                        viewModel = viewModel,
                        vaultViewModel = vaultViewModel,
                        ledgerViewModel = ledgerViewModel,
                        relayViewModel = relayViewModel,
                        forgetViewModel = forgetViewModel,
                        sharedText = sharedText,
                        onSharedTextConsumed = { sharedText = null },
                        onLogout = authViewModel::logout,
                        updateCheckMessage = updateState.snackbarMessage,
                        isCheckingUpdate = updateState.phase == UpdatePhase.CHECKING,
                        onCheckUpdate = updateViewModel::manualCheck,
                        onUpdateMessageShown = updateViewModel::messageShown,
                        languagePreference = languagePreference,
                        onLanguageChange = { language ->
                            if (language != languagePreference) {
                                LocaleController.setPreference(this@MainActivity, language)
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
        if (installAfterPermission && appUpdater.canRequestPackageInstalls()) {
            installAfterPermission = false
            val state = updateViewModel.uiState.value
            if (state.phase == UpdatePhase.DOWNLOADED) {
                state.downloadedFile?.let(::installUpdate)
            }
        }
    }

    /** 没有安装未知应用权限时先跳到系统设置；有权限则交给系统安装器，由用户确认。 */
    private fun installUpdate(apk: File) {
        if (!apk.isFile) {
            updateViewModel.reportInstallFailure()
            return
        }
        if (!appUpdater.canRequestPackageInstalls()) {
            installAfterPermission = true
            try {
                startActivity(appUpdater.unknownSourcesSettingsIntent())
            } catch (_: ActivityNotFoundException) {
                installAfterPermission = false
                updateViewModel.reportInstallFailure()
            }
            return
        }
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
        extractAuthToken(intent)?.let(authViewModel::completeLogin)
    }

    private fun extractSharedText(intent: Intent?): String? {
        if (intent?.action != Intent.ACTION_SEND || intent.type != "text/plain") {
            return null
        }
        return intent.getStringExtra(Intent.EXTRA_TEXT)?.trim()?.ifEmpty { null }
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
