package com.memoisle.app.update

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.memoisle.app.BuildConfig
import com.memoisle.app.UpdatePreferences
import java.io.File

/** 本应用被覆盖安装后发「已更新」通知，并清掉缓存里的安装包。 */
class PackageReplacedReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        val appContext = context.applicationContext
        UpdatePreferences(appContext).onPackageReplaced()
        File(appContext.cacheDir, AppUpdater.UPDATE_DIRECTORY).listFiles()?.forEach { file ->
            file.delete()
        }
        AppUpdateScheduler.notifyUpdated(appContext, BuildConfig.VERSION_NAME)
    }
}
