package com.memoisle.app

import android.app.Application
import android.content.Context
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.ProcessLifecycleOwner
import com.memoisle.app.data.AuthTokenStore
import com.memoisle.app.data.MemoDatabaseHelper
import com.memoisle.app.data.MemoRepository
import com.memoisle.app.data.PendingImageStore
import com.memoisle.app.network.MemoApiClient
import com.memoisle.app.sync.MemoSyncScheduler
import com.memoisle.app.update.AppUpdateScheduler

class MemoIsleApplication : Application() {
    lateinit var repository: MemoRepository
        private set
    lateinit var api: MemoApiClient
        private set
    lateinit var tokenStore: AuthTokenStore
        private set

    override fun attachBaseContext(base: Context) {
        super.attachBaseContext(LocaleController.wrap(base))
    }

    override fun onCreate() {
        super.onCreate()
        api = MemoApiClient(BuildConfig.API_BASE_URL)
        tokenStore = AuthTokenStore(applicationContext)
        // 先放进内存，再挂保存回调，避免启动时把刚读出的令牌又写一遍。
        api.vaultClientToken = tokenStore.loadVaultClientToken()
        api.onVaultClientTokenChanged = { token ->
            if (token.isNullOrBlank()) {
                tokenStore.clearVaultClientToken()
            } else {
                tokenStore.saveVaultClientToken(token)
            }
        }
        repository = MemoRepository(
            database = MemoDatabaseHelper(applicationContext),
            api = api,
            cacheDirectory = applicationContext.cacheDir.toPath(),
            // 待上传原图放到 noBackupFilesDir：不会被系统清理缓存时删掉，也不进云端备份。
            // 旧版本放在 cacheDir 的待上传文件仍可被找到并补传。
            pendingImages = PendingImageStore(
                root = applicationContext.noBackupFilesDir.toPath().resolve("pending-images"),
                legacyDir = applicationContext.cacheDir.toPath(),
            ),
            initialActiveUserId = tokenStore.loadUserId(),
            onSyncNeeded = { MemoSyncScheduler.enqueueNow(applicationContext) },
        )
        if (!tokenStore.loadToken().isNullOrBlank() && !tokenStore.loadUserId().isNullOrBlank()) {
            MemoSyncScheduler.schedule(applicationContext)
        }
        if (!BuildConfig.DEBUG) {
            AppUpdateScheduler.schedule(applicationContext)
        }
        ProcessLifecycleOwner.get().lifecycle.addObserver(
            LifecycleEventObserver { _, event ->
                if (event == Lifecycle.Event.ON_STOP) {
                    AppUpdateScheduler.enqueueSilentInstallIfPending(this)
                }
            },
        )
    }
}
