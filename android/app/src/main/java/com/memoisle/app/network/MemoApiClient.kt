package com.memoisle.app.network

import com.memoisle.app.R
import com.memoisle.app.data.AndroidRelease
import com.memoisle.app.data.ForgetItem
import com.memoisle.app.data.ForgetItemInput
import com.memoisle.app.data.LedgerCategoryUsage
import com.memoisle.app.data.LedgerCurrencyTotal
import com.memoisle.app.data.LedgerDailyTotal
import com.memoisle.app.data.LedgerEntry
import com.memoisle.app.data.LedgerEntryInput
import com.memoisle.app.data.LedgerTagUsage
import com.memoisle.app.data.LedgerImageDraft
import com.memoisle.app.data.LedgerQuickResult
import com.memoisle.app.data.LedgerSummary
import com.memoisle.app.data.ledgerDailyQuery
import com.memoisle.app.data.ledgerEntriesQuery
import com.memoisle.app.data.ledgerTotalsQuery
import com.memoisle.app.data.Memo
import com.memoisle.app.data.MemoDeletion
import com.memoisle.app.data.MemoSyncCursor
import com.memoisle.app.data.syncChangesQuery
import com.memoisle.app.data.syncCursorFromResponse
import com.memoisle.app.data.RELAY_DEVICE_ANDROID
import com.memoisle.app.data.RELAY_DEVICE_WEB
import com.memoisle.app.data.RELAY_WAIT_SECONDS
import com.memoisle.app.data.RelayItem
import com.memoisle.app.data.SyncState
import com.memoisle.app.data.TYPE_IMAGE
import com.memoisle.app.data.TYPE_RESOURCE
import com.memoisle.app.data.TYPE_WORD
import com.memoisle.app.data.Vehicle
import com.memoisle.app.data.VehicleInput
import com.memoisle.app.data.VehicleMaintenance
import com.memoisle.app.data.VehicleMaintenanceInput
import com.memoisle.app.data.WeeklySummary
import com.memoisle.app.data.normalizeImageMimeType
import com.memoisle.app.data.parseMemoImages
import com.memoisle.app.ui.HasUiText
import com.memoisle.app.ui.UiText
import com.memoisle.app.ui.UiTextException
import com.memoisle.app.ui.requireUi
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.time.LocalDate
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

class DuplicateLemmaException(
    val existing: Memo,
) : RuntimeException("Duplicate word"), HasUiText {
    override val text: UiText get() = UiText.res(R.string.error_duplicate_word)
}

class DuplicateResourceException(
    val existing: Memo,
) : RuntimeException("Duplicate URL"), HasUiText {
    override val text: UiText get() = UiText.res(R.string.error_duplicate_url)
}

/** 服务端返回非 2xx。界面显示时用 [com.memoisle.app.ui.toUiText]，message 只用于日志。 */
class ApiException(
    val statusCode: Int,
    val responseBody: String,
) : RuntimeException("API request failed ($statusCode): $responseBody") {
    val code: String?
    val current: Memo?

    /** 服务端返回的可读错误说明，用于展示图片上传等具体失败原因。 */
    val detailMessage: String?

    init {
        val detail = runCatching { JSONObject(responseBody).opt("detail") }.getOrNull()
        val detailObject = detail as? JSONObject
        code = detailObject?.optString("code")?.takeIf { it.isNotBlank() }
        current = runCatching { detailObject?.optJSONObject("current")?.toMemo() }.getOrNull()
        detailMessage = when (detail) {
            is String -> detail.takeIf { it.isNotBlank() }
            is JSONObject -> detail.optString("message").takeIf { it.isNotBlank() }
            else -> null
        }
    }
}

data class AuthProviderInfo(
    val provider: String,
    val label: String,
    val enabled: Boolean,
)

data class AuthProvidersResponse(
    val providers: List<AuthProviderInfo>,
    val devLoginAvailable: Boolean,
    val emailLoginEnabled: Boolean,
    val inviteRequired: Boolean,
)

data class AuthUser(
    val id: String,
    val email: String?,
    val emailVerified: Boolean,
    val displayName: String,
)

data class AuthSession(
    val accessToken: String,
    val user: AuthUser,
)

data class WordLookupSense(
    val index: Int,
    val partOfSpeech: String?,
    val definition: String,
    val example: String?,
)

data class WordLookupResponse(
    val word: String,
    val lemma: String,
    val phonetic: String?,
    val usAudioUrl: String?,
    val ukAudioUrl: String?,
    val senses: List<WordLookupSense>,
)

data class ReviewSettings(
    val dailyLimit: Int,
    val intervalsDays: List<Int>,
)

data class SyncChangesResponse(
    val items: List<Memo>,
    val cursor: MemoSyncCursor,
    val deletedItems: List<MemoDeletion> = emptyList(),
    val hasMore: Boolean? = null,
)

data class QuickAccessEntry(
    val memo: Memo,
    val openCount: Int,
)

data class VaultStatusResponse(
    val configured: Boolean,
    val kdf: String?,
    val kdfIterations: Int?,
    val kdfSalt: String?,
    val wrappedKey: String?,
    val wrapIv: String?,
    val itemCount: Int,
)

data class VaultItemRecord(
    val id: String,
    val iv: String,
    val ciphertext: String,
    val version: Int,
    val createdAt: String,
    val updatedAt: String,
)

data class VaultAccessStatus(
    val granted: Boolean,
    val expiresAt: String?,
    val totpEnabled: Boolean,
    val hours: Int,
    val clientType: String,
    val clientToken: String?,
)

data class EmailRegisterResponse(
    val user: AuthUser,
)

class MemoApiClient(baseUrl: String) {
    private val normalizedBaseUrl = baseUrl.trimEnd('/') + "/"
    var accessToken: String? = null

    /** 手机端密码库授权令牌。网页端放 Cookie，这里放请求头。 */
    var vaultClientToken: String? = null

    /**
     * 令牌变化时通知外面保存。启动时先赋值 [vaultClientToken]，再设置这个回调，
     * 避免把刚从本地读出的令牌又写一遍。
     */
    var onVaultClientTokenChanged: ((String?) -> Unit)? = null

    fun replaceVaultClientToken(token: String?) {
        val next = token?.trim()?.takeIf { it.isNotEmpty() }
        vaultClientToken = next
        onVaultClientTokenChanged?.invoke(next)
    }

    /** 退出登录或会话失效时清掉登录态和密码库授权。 */
    fun clearSession() {
        accessToken = null
        replaceVaultClientToken(null)
    }

    private fun HttpURLConnection.applyMemoIsleHeaders() {
        setRequestProperty("X-MemoIsle-Client", "mobile")
        accessToken?.let { setRequestProperty("Authorization", "Bearer $it") }
        vaultClientToken?.let { setRequestProperty("X-MemoIsle-Vault-Client", it) }
    }

    fun authorizationUrl(provider: String, redirectTo: String): String {
        val encodedRedirect = URLEncoder.encode(redirectTo, Charsets.UTF_8.name())
        return normalizedBaseUrl + "auth/$provider/authorize?redirect_to=$encodedRedirect"
    }

    fun getAuthProviders(): AuthProvidersResponse {
        val response = execute("GET", "auth/providers")
        val providerArray = response.getJSONArray("providers")
        val providers = buildList {
            for (index in 0 until providerArray.length()) {
                val item = providerArray.getJSONObject(index)
                add(
                    AuthProviderInfo(
                        provider = item.getString("provider"),
                        label = item.getString("label"),
                        enabled = item.getBoolean("enabled"),
                    ),
                )
            }
        }
        return AuthProvidersResponse(
            providers = providers,
            devLoginAvailable = response.getBoolean("dev_login_available"),
            emailLoginEnabled = response.optBoolean("email_login_enabled", true),
            inviteRequired = response.optBoolean("invite_required", false),
        )
    }

    fun getCurrentUser(): AuthUser = execute("GET", "auth/me").toAuthUser()

    fun devLogin(): AuthSession {
        val response = execute("POST", "auth/dev-login")
        accessToken = response.getString("access_token")
        return AuthSession(
            accessToken = response.getString("access_token"),
            user = response.getJSONObject("user").toAuthUser(),
        )
    }

    fun loginWithEmail(email: String, password: String): AuthSession {
        val body = JSONObject().apply {
            put("email", email)
            put("password", password)
        }
        return emailSession(execute("POST", "auth/login", body))
    }

    fun requestVerificationCode(email: String, inviteCode: String? = null): Unit {
        val body = JSONObject().apply {
            put("email", email)
            inviteCode?.trim()?.takeIf { it.isNotEmpty() }?.let { put("invite_code", it) }
        }
        execute("POST", "auth/verification-code", body)
    }

    fun requestPasswordReset(email: String): Unit {
        val body = JSONObject().apply {
            put("email", email)
        }
        execute("POST", "auth/password-reset/request", body)
    }

    fun registerWithEmail(
        email: String,
        password: String,
        confirmPassword: String,
        verificationCode: String,
        displayName: String?,
        inviteCode: String? = null,
    ): EmailRegisterResponse {
        val body = JSONObject().apply {
            put("email", email)
            put("password", password)
            put("confirm_password", confirmPassword)
            put("verification_code", verificationCode)
            displayName?.takeIf { it.isNotBlank() }?.let { put("display_name", it) }
            inviteCode?.trim()?.takeIf { it.isNotEmpty() }?.let { put("invite_code", it) }
        }
        val response = execute("POST", "auth/register", body)
        return EmailRegisterResponse(
            user = response.getJSONObject("user").toAuthUser(),
        )
    }

    fun logout(): Boolean = execute("POST", "auth/logout").getBoolean("revoked")

    fun downloadUserData(output: OutputStream): Unit {
        val connection = URL(normalizedBaseUrl + "exports/json")
            .openConnection() as HttpURLConnection
        connection.applyMemoIsleHeaders()
        try {
            connection.requestMethod = "GET"
            connection.connectTimeout = 10_000
            connection.readTimeout = 60_000
            connection.setRequestProperty("Accept", "application/json")
            accessToken?.let { token ->
                connection.setRequestProperty("Authorization", "Bearer $token")
            }
            val statusCode = connection.responseCode
            if (statusCode !in 200..299) {
                val responseBody = connection.errorStream
                    ?.bufferedReader(Charsets.UTF_8)
                    ?.use { it.readText() }
                    .orEmpty()
                throw ApiException(statusCode, responseBody)
            }
            connection.inputStream.use { input -> input.copyTo(output) }
        } finally {
            connection.disconnect()
        }
    }

    private fun emailSession(response: JSONObject): AuthSession {
        accessToken = response.getString("access_token")
        return AuthSession(
            accessToken = response.getString("access_token"),
            user = response.getJSONObject("user").toAuthUser(),
        )
    }

    fun listMemos(status: String? = null): List<Memo> {
        val pageSize = 200
        val items = mutableListOf<Memo>()
        var offset = 0
        while (offset < 10_000) {
            val query = buildString {
                append("memos?limit=$pageSize&offset=$offset")
                if (status != null) {
                    append("&status=$status")
                }
            }
            val response = execute("GET", query)
            val page = response.getJSONArray("items")
            for (index in 0 until page.length()) {
                items.add(page.getJSONObject(index).toMemo())
            }
            if (page.length() < pageSize) {
                break
            }
            offset += pageSize
        }
        return items
    }

    fun syncChanges(
        cursor: MemoSyncCursor? = null,
        limit: Int = 100,
    ): SyncChangesResponse {
        val query = syncChangesQuery(cursor, limit)
        val response = execute("GET", query)
        val page = response.getJSONArray("items")
        val items = buildList {
            for (index in 0 until page.length()) {
                add(page.getJSONObject(index).toMemo())
            }
        }
        return SyncChangesResponse(
            items = items,
            deletedItems = buildList {
                val deleted = response.optJSONArray("deleted_items") ?: JSONArray()
                for (index in 0 until deleted.length()) {
                    val item = deleted.getJSONObject(index)
                    add(MemoDeletion(item.getString("memo_id"), item.getString("client_id")))
                }
            },
            hasMore = if (response.has("has_more")) response.getBoolean("has_more") else null,
            cursor = syncCursorFromResponse(response, items.lastOrNull()?.id),
        )
    }

    fun getMemo(remoteId: String): Memo {
        return execute("GET", "memos/$remoteId").toMemo()
    }

    fun createMemo(memo: Memo, allowDuplicate: Boolean = false): Memo {
        val body = JSONObject().apply {
            put("client_id", memo.clientId)
            put("type", memo.type)
            put("title", memo.title)
            put("body", memo.body)
            memo.sourceUrl?.let { put("source_url", it) }
            memo.sourceTitle?.let { put("source_title", it) }
            memo.wordPhonetic?.let { put("word_phonetic", it) }
            memo.wordMeaning?.let { put("word_meaning", it) }
            memo.wordExample?.let { put("word_example", it) }
            if (allowDuplicate && memo.type in setOf(TYPE_WORD, TYPE_RESOURCE)) {
                put("allow_duplicate", true)
            }
            put("tags", JSONArray(memo.tags))
            put("collections", JSONArray(memo.collections))
            memo.resourceKind?.let { put("resource_kind", it) }
            memo.resourceReadingStatus?.let { put("resource_reading_status", it) }
            put("starred", memo.starred)
        }
        return execute("POST", "memos", body).toMemo()
    }

    fun lookupWord(word: String): WordLookupResponse {
        val response = execute(
            "POST",
            "words/lookup",
            JSONObject().put("word", word),
        )
        val sensesArray = response.optJSONArray("senses") ?: JSONArray()
        val senses = buildList {
            for (index in 0 until sensesArray.length()) {
                val item = sensesArray.getJSONObject(index)
                add(
                    WordLookupSense(
                        index = item.getInt("index"),
                        partOfSpeech = if (item.isNull("part_of_speech")) {
                            null
                        } else {
                            item.getString("part_of_speech")
                        },
                        definition = item.getString("definition"),
                        example = if (item.isNull("example")) {
                            null
                        } else {
                            item.getString("example")
                        },
                    ),
                )
            }
        }
        return WordLookupResponse(
            word = response.getString("word"),
            lemma = response.getString("lemma"),
            phonetic = if (response.isNull("phonetic")) null else response.getString("phonetic"),
            usAudioUrl = if (response.isNull("us_audio_url")) {
                null
            } else {
                response.getString("us_audio_url")
            },
            ukAudioUrl = if (response.isNull("uk_audio_url")) {
                null
            } else {
                response.getString("uk_audio_url")
            },
            senses = senses,
        )
    }

    fun mergeWord(memo: Memo, incoming: Memo): Memo {
        val remoteId = (memo.id ?: throw UiTextException(UiText.res(R.string.error_merge_needs_sync)))
        val body = JSONObject().apply {
            put("expected_version", memo.version)
            incoming.wordPhonetic?.let { put("word_phonetic", it) }
            incoming.wordMeaning?.let { put("word_meaning", it) }
            incoming.wordExample?.let { put("word_example", it) }
            incoming.sourceUrl?.let { put("source_url", it) }
            incoming.sourceTitle?.let { put("source_title", it) }
        }
        return execute("POST", "words/$remoteId/merge", body).toMemo()
    }

    fun updateMemo(memo: Memo): Memo {
        val remoteId = (memo.id ?: throw UiTextException(UiText.res(R.string.error_synced_item_needs_server_id)))
        val body = JSONObject().apply {
            put("expected_version", memo.version)
            put("title", memo.title)
            put("body", memo.body)
            memo.sourceUrl?.let { put("source_url", it) }
            memo.sourceTitle?.let { put("source_title", it) }
            memo.wordPhonetic?.let { put("word_phonetic", it) }
            memo.wordMeaning?.let { put("word_meaning", it) }
            memo.wordExample?.let { put("word_example", it) }
            memo.resourceKind?.let { put("resource_kind", it) }
            memo.resourceReadingStatus?.let { put("resource_reading_status", it) }
            put("collections", JSONArray(memo.collections))
            put("starred", memo.starred)
            put("status", memo.status)
        }
        return execute("PATCH", "memos/$remoteId", body).toMemo()
    }

    fun restoreMemo(memo: Memo): Memo {
        val remoteId = (memo.id ?: throw UiTextException(UiText.res(R.string.error_restore_needs_sync)))
        return execute(
            "POST",
            "memos/$remoteId/restore?expected_version=${memo.version}",
        ).toMemo()
    }

    fun permanentlyDeleteMemo(memo: Memo) {
        val remoteId = (memo.id ?: throw UiTextException(UiText.res(R.string.error_purge_needs_sync)))
        execute(
            "DELETE",
            "memos/$remoteId/permanent?expected_version=${memo.version}",
        )
    }

    fun reviewWord(memo: Memo, feedback: String): Memo {
        val remoteId = (memo.id ?: throw UiTextException(UiText.res(R.string.error_review_needs_sync)))
        val body = JSONObject().apply {
            put("expected_version", memo.version)
            put("feedback", feedback)
        }
        return execute("POST", "words/$remoteId/reviews", body).toMemo()
    }

    fun getReviewSettings(): ReviewSettings {
        return execute("GET", "review-settings").toReviewSettings()
    }

    fun updateReviewSettings(
        dailyLimit: Int,
        intervalsDays: List<Int>,
    ): ReviewSettings {
        val body = JSONObject().apply {
            put("daily_limit", dailyLimit)
            put("intervals_days", JSONArray(intervalsDays))
        }
        return execute("PATCH", "review-settings", body).toReviewSettings()
    }

    /** 每周回顾：与 Web 共用同一个汇总接口，包含长期未查看推荐。 */
    fun getWeeklySummary(): WeeklySummary =
        WeeklySummary.fromJson(execute("GET", "review/weekly-summary")) { item -> item.toMemo() }

    fun skipReview(memo: Memo): Memo {
        val remoteId = (memo.id ?: throw UiTextException(UiText.res(R.string.error_skip_needs_sync)))
        val body = JSONObject().apply {
            put("expected_version", memo.version)
        }
        return execute("POST", "review-queue/$remoteId/skip", body).toMemo()
    }

    fun synthesizeSpeech(text: String, voice: String? = null): ByteArray {
        val body = JSONObject().apply {
            put("text", text)
            voice?.takeIf { it.isNotBlank() }?.let { put("voice", it) }
        }
        val connection = URL(normalizedBaseUrl + "speech/tts")
            .openConnection() as HttpURLConnection
        connection.applyMemoIsleHeaders()
        return try {
            connection.requestMethod = "POST"
            connection.connectTimeout = 8_000
            connection.readTimeout = 60_000
            connection.doOutput = true
            connection.setRequestProperty("Accept", "audio/wav")
            connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
            accessToken?.let { token ->
                connection.setRequestProperty("Authorization", "Bearer $token")
            }
            connection.outputStream.bufferedWriter(Charsets.UTF_8).use { writer ->
                writer.write(body.toString())
            }
            val statusCode = connection.responseCode
            if (statusCode !in 200..299) {
                val responseBody = connection.errorStream
                    ?.bufferedReader(Charsets.UTF_8)
                    ?.use { it.readText() }
                    .orEmpty()
                throw ApiException(statusCode, responseBody)
            }
            connection.inputStream.use { it.readBytes() }
        } finally {
            connection.disconnect()
        }
    }

    fun uploadAudio(memo: Memo, audioPath: Path, durationMs: Int): Memo {
        val remoteId = (memo.id ?: throw UiTextException(UiText.res(R.string.error_audio_upload_needs_sync)))
        val connection = URL(
            normalizedBaseUrl + "memos/$remoteId/audio?expected_version=${memo.version}",
        ).openConnection() as HttpURLConnection
        connection.applyMemoIsleHeaders()
        return try {
            connection.requestMethod = "POST"
            connection.connectTimeout = 10_000
            connection.readTimeout = 30_000
            connection.doOutput = true
            connection.setRequestProperty("Accept", "application/json")
            accessToken?.let { token ->
                connection.setRequestProperty("Authorization", "Bearer $token")
            }
            connection.setRequestProperty("Content-Type", "audio/mp4")
            connection.setRequestProperty("X-Audio-Duration-Ms", durationMs.toString())
            val audioSize = Files.size(audioPath)
            requireUi(audioSize <= Int.MAX_VALUE) { UiText.res(R.string.error_audio_too_large) }
            connection.setFixedLengthStreamingMode(audioSize.toInt())
            connection.outputStream.use { output ->
                Files.newInputStream(audioPath).use { input -> input.copyTo(output) }
            }
            val statusCode = connection.responseCode
            val stream = if (statusCode in 200..299) {
                connection.inputStream
            } else {
                connection.errorStream
            }
            val responseBody = stream?.bufferedReader(Charsets.UTF_8)
                ?.use { it.readText() }
                .orEmpty()
            if (statusCode !in 200..299) {
                throw ApiException(statusCode, responseBody)
            }
            JSONObject(responseBody).toMemo()
        } finally {
            connection.disconnect()
        }
    }

    fun audioUrl(memoId: String): String = normalizedBaseUrl + "memos/$memoId/audio"

    fun downloadAudio(memoId: String, target: Path): Path {
        val connection = URL(normalizedBaseUrl + "memos/$memoId/audio")
            .openConnection() as HttpURLConnection
        connection.applyMemoIsleHeaders()
        return try {
            connection.requestMethod = "GET"
            connection.connectTimeout = 10_000
            connection.readTimeout = 30_000
            connection.setRequestProperty("Accept", "*/*")
            accessToken?.let { token ->
                connection.setRequestProperty("Authorization", "Bearer $token")
            }
            val statusCode = connection.responseCode
            if (statusCode !in 200..299) {
                val responseBody = connection.errorStream
                    ?.bufferedReader(Charsets.UTF_8)
                    ?.use { it.readText() }
                    .orEmpty()
                throw ApiException(statusCode, responseBody)
            }
            Files.createDirectories(target.parent)
            connection.inputStream.use { input ->
                Files.copy(input, target, StandardCopyOption.REPLACE_EXISTING)
            }
            target
        } finally {
            connection.disconnect()
        }
    }

    /**
     * 创建图片收藏条目；图片字节随后通过 [uploadMemoImage] 以原始请求体上传。
     */
    fun createImageMemo(memo: Memo): Memo {
        requireUi(memo.type == TYPE_IMAGE) { UiText.res(R.string.error_image_memo_type) }
        return createMemo(memo)
    }

    /**
     * 上传原始图片字节（非 multipart），成功时返回带图片元数据和递增版本号的条目。
     *
     * 服务端错误：413 图片超过 20 MB、422 格式或版本非法、409 并发版本冲突。
     */
    fun uploadMemoImage(
        memo: Memo,
        bytes: ByteArray,
        mimeType: String,
        expectedVersion: Int,
    ): Memo {
        val remoteId = (memo.id ?: throw UiTextException(UiText.res(R.string.error_image_upload_needs_memo)))
        val normalizedMimeType = normalizeImageMimeType(mimeType)
        requireUi(normalizedMimeType != null) { UiText.res(R.string.error_image_unsupported_type) }
        requireUi(bytes.isNotEmpty()) { UiText.res(R.string.error_image_empty) }
        val connection = URL(
            normalizedBaseUrl + "memos/$remoteId/image?expected_version=$expectedVersion",
        ).openConnection() as HttpURLConnection
        connection.applyMemoIsleHeaders()
        return try {
            connection.requestMethod = "POST"
            connection.connectTimeout = 10_000
            connection.readTimeout = 60_000
            connection.doOutput = true
            connection.setRequestProperty("Accept", "application/json")
            accessToken?.let { token ->
                connection.setRequestProperty("Authorization", "Bearer $token")
            }
            connection.setRequestProperty("Content-Type", normalizedMimeType)
            connection.setFixedLengthStreamingMode(bytes.size)
            connection.outputStream.use { output -> output.write(bytes) }
            val statusCode = connection.responseCode
            val stream = if (statusCode in 200..299) {
                connection.inputStream
            } else {
                connection.errorStream
            }
            val responseBody = stream?.bufferedReader(Charsets.UTF_8)
                ?.use { it.readText() }
                .orEmpty()
            if (statusCode !in 200..299) {
                throw ApiException(statusCode, responseBody)
            }
            JSONObject(responseBody).toMemo()
        } finally {
            connection.disconnect()
        }
    }

    /**
     * 读取原图或缩略图字节；两个接口都需要 Bearer 鉴权，不能直接把 URL 交给图片库。
     */
    fun fetchMemoImage(memoId: String, thumbnail: Boolean): ByteArray {
        val path = if (thumbnail) {
            "memos/$memoId/image/thumbnail"
        } else {
            "memos/$memoId/image"
        }
        val connection = URL(normalizedBaseUrl + path).openConnection() as HttpURLConnection
        connection.applyMemoIsleHeaders()
        return try {
            connection.requestMethod = "GET"
            connection.connectTimeout = 10_000
            connection.readTimeout = 60_000
            connection.setRequestProperty("Accept", "image/*")
            accessToken?.let { token ->
                connection.setRequestProperty("Authorization", "Bearer $token")
            }
            val statusCode = connection.responseCode
            if (statusCode !in 200..299) {
                val responseBody = connection.errorStream
                    ?.bufferedReader(Charsets.UTF_8)
                    ?.use { it.readText() }
                    .orEmpty()
                throw ApiException(statusCode, responseBody)
            }
            connection.inputStream.use { it.readBytes() }
        } finally {
            connection.disconnect()
        }
    }

    fun recordResourceOpen(remoteId: String) {
        execute("POST", "resources/$remoteId/open")
    }

    fun listQuickAccess(limit: Int = 8): List<QuickAccessEntry> {
        val array = JSONArray(executeText("GET", "resources/quick-access?limit=$limit"))
        return buildList {
            for (index in 0 until array.length()) {
                val item = array.getJSONObject(index)
                add(QuickAccessEntry(item.toMemo(), item.optInt("resource_open_count", 0)))
            }
        }
    }

    fun setQuickAccessHidden(remoteId: String, hidden: Boolean) {
        execute("PUT", "resources/$remoteId/quick-access", JSONObject().put("hidden", hidden))
    }

    // 密码库接口只收发密文，主密码和库密钥从不出现在请求里。
    fun getVaultStatus(): VaultStatusResponse {
        val response = execute("GET", "vault")
        return VaultStatusResponse(
            configured = response.optBoolean("configured", false),
            kdf = response.optStringOrNull("kdf"),
            kdfIterations = if (response.isNull("kdf_iterations")) null else response.optInt("kdf_iterations"),
            kdfSalt = response.optStringOrNull("kdf_salt"),
            wrappedKey = response.optStringOrNull("wrapped_key"),
            wrapIv = response.optStringOrNull("wrap_iv"),
            itemCount = response.optInt("item_count", 0),
        )
    }

    fun listVaultItems(): List<VaultItemRecord> {
        val array = JSONArray(executeText("GET", "vault/items"))
        return buildList {
            for (index in 0 until array.length()) {
                add(array.getJSONObject(index).toVaultItemRecord())
            }
        }
    }

    fun createVaultItem(id: String, iv: String, ciphertext: String): VaultItemRecord {
        val body = JSONObject().put("id", id).put("iv", iv).put("ciphertext", ciphertext)
        return execute("POST", "vault/items", body).toVaultItemRecord()
    }

    fun updateVaultItem(
        id: String,
        iv: String,
        ciphertext: String,
        expectedVersion: Int,
    ): VaultItemRecord {
        val body = JSONObject()
            .put("iv", iv)
            .put("ciphertext", ciphertext)
            .put("expected_version", expectedVersion)
        return execute("PUT", "vault/items/$id", body).toVaultItemRecord()
    }

    fun deleteVaultItem(id: String, expectedVersion: Int) {
        executeText("DELETE", "vault/items/$id?expected_version=$expectedVersion")
    }

    fun getVaultAccess(): VaultAccessStatus = execute("GET", "vault/access").toVaultAccessStatus()

    /** 返回服务端的说明；没有说明时返回 null，由界面显示默认提示。 */
    fun requestVaultAccessCode(): String? {
        val response = execute("POST", "vault/access/code")
        return response.optString("detail").ifBlank { null }
    }

    fun verifyVaultAccess(method: String, code: String): VaultAccessStatus {
        val body = JSONObject().put("method", method).put("code", code)
        val access = execute("POST", "vault/access/verify", body).toVaultAccessStatus()
        access.clientToken?.let { replaceVaultClientToken(it) }
        return access
    }

    fun reportVaultUnlockFailure(): Boolean =
        execute("POST", "vault/unlock-failed").optBoolean("sent", false)

    // 记账仅在线读写，不进入备忘录的离线数据库与同步队列。
    fun listLedgerEntries(
        month: String,
        kind: String = "",
        category: String = "",
        offset: Int = 0,
        query: String = "",
        tag: String = "",
    ): List<LedgerEntry> {
        val path = "ledger/entries?" + ledgerEntriesQuery(month, kind, category, query, offset, tag = tag)
        val rows = JSONArray(executeText("GET", path))
        return List(rows.length()) { LedgerEntry.fromJson(rows.getJSONObject(it)) }
    }

    fun createLedgerEntry(data: LedgerEntryInput): LedgerEntry =
        LedgerEntry.fromJson(execute("POST", "ledger/entries", data.toJson()))

    /**
     * 一句话记一笔，如“今天早饭花了10元”；today 用设备本地日期，识别不出时服务端返回 422 和中文提示。
     * 结果附带识别方式：服务端配置了本地大模型时为 llm，否则为 rule。
     */
    fun quickCreateLedgerEntry(text: String, today: String): LedgerQuickResult =
        LedgerQuickResult.fromJson(execute("POST", "ledger/quick", JSONObject().put("text", text).put("today", today)))

    /**
     * 识别小票或支付截图，只返回草稿。today 用设备本地日期。
     * 未配置本地识别时服务端返回 503；看不清时返回 422。确认前不会写入流水。
     */
    fun recognizeLedgerImage(bytes: ByteArray, mimeType: String, today: String): LedgerImageDraft {
        val normalizedMimeType = normalizeImageMimeType(mimeType)
            ?: throw UiTextException(UiText.res(R.string.error_image_unsupported_type))
        requireUi(bytes.isNotEmpty()) { UiText.res(R.string.error_image_empty) }
        val connection = URL(
            normalizedBaseUrl + "ledger/image/recognize?today=" + URLEncoder.encode(today, "UTF-8"),
        ).openConnection() as HttpURLConnection
        connection.applyMemoIsleHeaders()
        return try {
            connection.requestMethod = "POST"
            connection.connectTimeout = 10_000
            // 服务端默认识别超时 60 秒，这里留出余量等它返回中文错误。
            connection.readTimeout = 90_000
            connection.doOutput = true
            connection.setRequestProperty("Accept", "application/json")
            accessToken?.let { token ->
                connection.setRequestProperty("Authorization", "Bearer $token")
            }
            connection.setRequestProperty("Content-Type", normalizedMimeType)
            connection.setFixedLengthStreamingMode(bytes.size)
            connection.outputStream.use { output -> output.write(bytes) }
            val statusCode = connection.responseCode
            val stream = if (statusCode in 200..299) connection.inputStream else connection.errorStream
            val responseBody = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
            if (statusCode !in 200..299) {
                throw ApiException(statusCode, responseBody)
            }
            LedgerImageDraft.fromJson(JSONObject(responseBody))
        } finally {
            connection.disconnect()
        }
    }

    fun updateLedgerEntry(id: String, data: LedgerEntryInput, expectedVersion: Int): LedgerEntry =
        LedgerEntry.fromJson(execute("PUT", "ledger/entries/$id", data.toJson().put("expected_version", expectedVersion)))

    fun deleteLedgerEntry(id: String, expectedVersion: Int) {
        executeText("DELETE", "ledger/entries/$id?expected_version=$expectedVersion")
    }

    fun getLedgerSummary(month: String): LedgerSummary = LedgerSummary.fromJson(
        execute("GET", "ledger/summary?month=${URLEncoder.encode(month, "UTF-8")}"),
    )

    fun getLedgerTotals(
        month: String,
        kind: String = "",
        category: String = "",
        query: String = "",
        tag: String = "",
    ): List<LedgerCurrencyTotal> {
        val path = "ledger/totals?" + ledgerTotalsQuery(month, kind, category, query, tag)
        val rows = JSONArray(executeText("GET", path))
        return List(rows.length()) { LedgerCurrencyTotal.fromJson(rows.getJSONObject(it)) }
    }

    fun getLedgerDaily(
        month: String,
        kind: String = "",
        category: String = "",
        query: String = "",
        tag: String = "",
    ): List<LedgerDailyTotal> {
        val path = "ledger/daily?" + ledgerDailyQuery(month, kind, category, query, tag)
        return LedgerDailyTotal.listFromJson(JSONArray(executeText("GET", path)))
    }

    fun listLedgerCategories(): List<LedgerCategoryUsage> {
        val rows = JSONArray(executeText("GET", "ledger/categories"))
        return List(rows.length()) { LedgerCategoryUsage.fromJson(rows.getJSONObject(it)) }
    }

    fun listLedgerTags(): List<LedgerTagUsage> {
        val rows = JSONArray(executeText("GET", "ledger/tags"))
        return List(rows.length()) { LedgerTagUsage.fromJson(rows.getJSONObject(it)) }
    }

    /** 易忘事项只在线读写，不进入备忘录的离线数据库。 */
    // 按手机所在时区的日期计算提醒，历史记录本身不依赖今天。
    fun listVehicles(today: String = LocalDate.now().toString()): List<Vehicle> {
        val rows = JSONArray(executeText("GET", "vehicles?today=$today"))
        return List(rows.length()) { Vehicle.fromJson(rows.getJSONObject(it)) }
    }

    fun createVehicle(input: VehicleInput, today: String = LocalDate.now().toString()): Vehicle =
        Vehicle.fromJson(execute("POST", "vehicles?today=$today", input.toJson()))

    fun updateVehicle(
        id: String,
        input: VehicleInput,
        expectedVersion: Int,
        today: String = LocalDate.now().toString(),
    ): Vehicle {
        val body = input.toJson().put("expected_version", expectedVersion)
        return Vehicle.fromJson(execute("PUT", "vehicles/$id?today=$today", body))
    }

    fun deleteVehicle(id: String, expectedVersion: Int) {
        executeText("DELETE", "vehicles/$id?expected_version=$expectedVersion&today=${LocalDate.now()}")
    }

    fun listMaintenance(vehicleId: String): List<VehicleMaintenance> {
        val rows = JSONArray(executeText("GET", "vehicles/$vehicleId/maintenance"))
        return List(rows.length()) { VehicleMaintenance.fromJson(rows.getJSONObject(it)) }
    }

    fun addMaintenance(
        vehicleId: String,
        input: VehicleMaintenanceInput,
        today: String = LocalDate.now().toString(),
    ): VehicleMaintenance = VehicleMaintenance.fromJson(
        execute("POST", "vehicles/$vehicleId/maintenance?today=$today", input.toJson()),
    )

    fun deleteMaintenance(vehicleId: String, recordId: String) {
        executeText("DELETE", "vehicles/$vehicleId/maintenance/$recordId")
    }

    fun listForgetItems(query: String = ""): List<ForgetItem> {
        val path = if (query.isBlank()) {
            "forget/items?limit=2000"
        } else {
            "forget/items?limit=2000&q=${URLEncoder.encode(query, "UTF-8")}"
        }
        val rows = JSONArray(executeText("GET", path))
        return List(rows.length()) { ForgetItem.fromJson(rows.getJSONObject(it)) }
    }

    fun createForgetItem(input: ForgetItemInput): ForgetItem =
        ForgetItem.fromJson(execute("POST", "forget/items", input.toJson()))

    fun updateForgetItem(id: String, input: ForgetItemInput, expectedVersion: Int): ForgetItem =
        ForgetItem.fromJson(
            execute("PUT", "forget/items/$id", input.toJson().put("expected_version", expectedVersion)),
        )

    fun deleteForgetItem(id: String, expectedVersion: Int) {
        executeText("DELETE", "forget/items/$id?expected_version=$expectedVersion")
    }

    /** 原始字节上传一个附件。文件名放在 X-Filename，超限时服务端返回 413。 */
    fun uploadForgetAttachment(
        itemId: String,
        bytes: ByteArray,
        name: String,
        mimeType: String?,
    ): ForgetItem {
        requireUi(bytes.isNotEmpty()) { UiText.res(R.string.error_attachment_empty) }
        val connection = URL(normalizedBaseUrl + "forget/items/$itemId/attachments")
            .openConnection() as HttpURLConnection
        connection.applyMemoIsleHeaders()
        return try {
            connection.requestMethod = "POST"
            connection.connectTimeout = 10_000
            connection.readTimeout = 60_000
            connection.doOutput = true
            connection.setRequestProperty("Accept", "application/json")
            connection.setRequestProperty(
                "Content-Type",
                mimeType?.ifBlank { null } ?: "application/octet-stream",
            )
            connection.setRequestProperty(
                "X-Filename",
                URLEncoder.encode(name.ifBlank { "file" }, "UTF-8"),
            )
            connection.setFixedLengthStreamingMode(bytes.size)
            connection.outputStream.use { output -> output.write(bytes) }
            val statusCode = connection.responseCode
            val stream = if (statusCode in 200..299) connection.inputStream else connection.errorStream
            val responseBody = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
            if (statusCode !in 200..299) throw ApiException(statusCode, responseBody)
            ForgetItem.fromJson(JSONObject(responseBody))
        } finally {
            connection.disconnect()
        }
    }

    fun downloadForgetAttachment(itemId: String, attachmentId: String, output: OutputStream) {
        val connection = URL(normalizedBaseUrl + "forget/items/$itemId/attachments/$attachmentId")
            .openConnection() as HttpURLConnection
        connection.applyMemoIsleHeaders()
        try {
            connection.requestMethod = "GET"
            connection.connectTimeout = 10_000
            connection.readTimeout = 60_000
            connection.setRequestProperty("Accept", "*/*")
            val statusCode = connection.responseCode
            if (statusCode !in 200..299) {
                val responseBody = connection.errorStream
                    ?.bufferedReader(Charsets.UTF_8)
                    ?.use { it.readText() }
                    .orEmpty()
                throw ApiException(statusCode, responseBody)
            }
            connection.inputStream.use { input -> input.copyTo(output) }
        } finally {
            connection.disconnect()
        }
    }

    fun deleteForgetAttachment(itemId: String, attachmentId: String) {
        executeText("DELETE", "forget/items/$itemId/attachments/$attachmentId")
    }

    /** 发一段文字给网页端；服务端只在内存里暂放，10 分钟内有效。 */
    fun sendRelayText(text: String, target: String = RELAY_DEVICE_WEB): RelayItem = RelayItem.fromJson(
        execute(
            "POST",
            "relay/text",
            JSONObject().put("text", text).put("target", target).put("source", RELAY_DEVICE_ANDROID),
        ),
    )

    /** 以原始字节上传一个小文件（不超过 20 MB），服务端超限返回 413、待接收过多返回 429。 */
    fun sendRelayFile(
        bytes: ByteArray,
        name: String,
        mimeType: String?,
        target: String = RELAY_DEVICE_WEB,
    ): RelayItem {
        requireUi(bytes.isNotEmpty()) { UiText.res(R.string.error_file_empty) }
        val query = "target=" + URLEncoder.encode(target, "UTF-8") +
            "&source=" + RELAY_DEVICE_ANDROID +
            "&filename=" + URLEncoder.encode(name.ifBlank { "file" }, "UTF-8")
        val connection = URL(normalizedBaseUrl + "relay/file?$query").openConnection() as HttpURLConnection
        connection.applyMemoIsleHeaders()
        return try {
            connection.requestMethod = "POST"
            connection.connectTimeout = 10_000
            connection.readTimeout = 60_000
            connection.doOutput = true
            connection.setRequestProperty("Accept", "application/json")
            connection.setRequestProperty("Content-Type", mimeType?.ifBlank { null } ?: "application/octet-stream")
            connection.setFixedLengthStreamingMode(bytes.size)
            connection.outputStream.use { output -> output.write(bytes) }
            val statusCode = connection.responseCode
            val stream = if (statusCode in 200..299) connection.inputStream else connection.errorStream
            val responseBody = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
            if (statusCode !in 200..299) {
                throw ApiException(statusCode, responseBody)
            }
            RelayItem.fromJson(JSONObject(responseBody))
        } finally {
            connection.disconnect()
        }
    }

    /**
     * 长轮询收件箱：列表与 [knownIds] 相同时服务端最多等 [waitSeconds] 秒，
     * 有新内容或有内容被主动忽略时立刻返回。readTimeout 留出余量，不会先于服务端超时。
     */
    suspend fun pollRelayInbox(waitSeconds: Int, knownIds: Collection<String> = emptyList()): List<RelayItem> {
        val wait = waitSeconds.coerceIn(0, RELAY_WAIT_SECONDS)
        val query = buildString {
            append("device=").append(RELAY_DEVICE_ANDROID).append("&wait=").append(wait)
            if (knownIds.isNotEmpty()) {
                append("&known=").append(URLEncoder.encode(knownIds.joinToString(","), "UTF-8"))
            }
        }
        val response = withContext(Dispatchers.IO) {
            suspendCancellableCoroutine<String> { continuation ->
                val connection = URL(normalizedBaseUrl + "relay/inbox?$query").openConnection() as HttpURLConnection
                // 等待响应时也要能断开连接，避免退到后台后一直占用长轮询。
                continuation.invokeOnCancellation { connection.disconnect() }
                if (!continuation.isActive) return@suspendCancellableCoroutine
                continuation.resumeWith(
                    runCatching { executeText("GET", connection, readTimeoutMs = (wait + 15) * 1_000) },
                )
            }
        }
        val rows = JSONArray(response)
        return List(rows.length()) { RelayItem.fromJson(rows.getJSONObject(it)) }
    }

    /** 下载一条内容写到 [output]；有效期内可重复下载，不删除条目也不续期。 */
    fun downloadRelayItem(id: String, output: OutputStream) {
        val connection = URL(normalizedBaseUrl + "relay/items/${URLEncoder.encode(id, "UTF-8")}/download")
            .openConnection() as HttpURLConnection
        connection.applyMemoIsleHeaders()
        try {
            connection.requestMethod = "GET"
            connection.connectTimeout = 10_000
            connection.readTimeout = 60_000
            connection.setRequestProperty("Accept", "*/*")
            val statusCode = connection.responseCode
            if (statusCode !in 200..299) {
                val responseBody = connection.errorStream
                    ?.bufferedReader(Charsets.UTF_8)
                    ?.use { it.readText() }
                    .orEmpty()
                throw ApiException(statusCode, responseBody)
            }
            connection.inputStream.use { input -> input.copyTo(output) }
        } finally {
            connection.disconnect()
        }
    }

    /** 读取服务端已发布的安装包版本；未发布（404）或内容不完整时返回 null。 */
    fun getLatestAndroidRelease(): AndroidRelease? {
        val body = try {
            executeText("GET", "android/latest")
        } catch (error: ApiException) {
            if (error.statusCode == 404) return null
            throw error
        }
        return AndroidRelease.fromJson(JSONObject(body.ifBlank { "{}" }))
    }

    /**
     * 把已发布的安装包流式写到 [target]。只请求固定的下载接口，不跟随服务端给的任意地址。
     * [onProgress] 在下载线程上回调已写入字节数和总字节数（未知时为 -1），可在其中抛出取消异常中止下载。
     */
    fun downloadApk(target: Path, onProgress: (downloaded: Long, total: Long) -> Unit) {
        val connection = URL(normalizedBaseUrl + "android/download").openConnection() as HttpURLConnection
        connection.applyMemoIsleHeaders()
        try {
            connection.requestMethod = "GET"
            connection.connectTimeout = 10_000
            connection.readTimeout = 60_000
            connection.setRequestProperty("Accept", "application/vnd.android.package-archive")
            val statusCode = connection.responseCode
            if (statusCode !in 200..299) {
                val responseBody = connection.errorStream
                    ?.bufferedReader(Charsets.UTF_8)
                    ?.use { it.readText() }
                    .orEmpty()
                throw ApiException(statusCode, responseBody)
            }
            val total = connection.contentLengthLong
            target.parent?.let { Files.createDirectories(it) }
            connection.inputStream.use { input ->
                Files.newOutputStream(target).use { output ->
                    val buffer = ByteArray(64 * 1024)
                    var downloaded = 0L
                    onProgress(0L, total)
                    while (true) {
                        val read = input.read(buffer)
                        if (read < 0) break
                        output.write(buffer, 0, read)
                        downloaded += read
                        onProgress(downloaded, total)
                    }
                }
            }
        } finally {
            connection.disconnect()
        }
    }

    fun discardRelayItem(id: String) {
        executeText("DELETE", "relay/items/${URLEncoder.encode(id, "UTF-8")}")
    }

    private fun execute(method: String, path: String, body: JSONObject? = null): JSONObject {
        // 204 等空响应按空对象处理。
        return JSONObject(executeText(method, path, body).ifBlank { "{}" })
    }

    private fun executeText(
        method: String,
        path: String,
        body: JSONObject? = null,
    ): String = executeText(method, URL(normalizedBaseUrl + path).openConnection() as HttpURLConnection, body)

    private fun executeText(
        method: String,
        connection: HttpURLConnection,
        body: JSONObject? = null,
        readTimeoutMs: Int = 12_000,
    ): String {
        connection.applyMemoIsleHeaders()
        return try {
            connection.requestMethod = method
            connection.connectTimeout = 8_000
            connection.readTimeout = readTimeoutMs
            connection.setRequestProperty("Accept", "application/json")
            accessToken?.let { token ->
                connection.setRequestProperty("Authorization", "Bearer $token")
            }
            if (body != null) {
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
                connection.outputStream.bufferedWriter(Charsets.UTF_8).use { writer ->
                    writer.write(body.toString())
                }
            }

            val statusCode = connection.responseCode
            val stream = if (statusCode in 200..299) {
                connection.inputStream
            } else {
                connection.errorStream
            }
            val responseBody = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
            if (statusCode !in 200..299) {
                throw ApiException(statusCode, responseBody)
            }
            responseBody
        } finally {
            connection.disconnect()
        }
    }
}

private fun JSONObject.optStringOrNull(name: String): String? {
    return if (isNull(name)) null else optString(name).ifBlank { null }
}

private fun JSONObject.toVaultAccessStatus(): VaultAccessStatus {
    return VaultAccessStatus(
        granted = optBoolean("granted", false),
        expiresAt = optStringOrNull("expires_at"),
        totpEnabled = optBoolean("totp_enabled", false),
        hours = optInt("hours", 24),
        clientType = optString("client_type", "mobile"),
        clientToken = optStringOrNull("client_token"),
    )
}

private fun JSONObject.toVaultItemRecord(): VaultItemRecord {
    return VaultItemRecord(
        id = getString("id"),
        iv = getString("iv"),
        ciphertext = getString("ciphertext"),
        version = getInt("version"),
        createdAt = getString("created_at"),
        updatedAt = getString("updated_at"),
    )
}

private fun JSONObject.toAuthUser(): AuthUser {
    return AuthUser(
        id = getString("id"),
        email = if (isNull("email")) null else getString("email"),
        emailVerified = optBoolean("email_verified", false),
        displayName = getString("display_name"),
    )
}

private fun JSONObject.toReviewSettings(): ReviewSettings {
    val intervalsArray = getJSONArray("intervals_days")
    val intervals = buildList {
        for (index in 0 until intervalsArray.length()) {
            add(intervalsArray.getInt(index))
        }
    }
    return ReviewSettings(
        dailyLimit = getInt("daily_limit"),
        intervalsDays = intervals,
    )
}

private fun JSONObject.toMemo(): Memo {
    val tagsArray = getJSONArray("tags")
    val tags = buildList {
        for (index in 0 until tagsArray.length()) {
            add(tagsArray.getString(index))
        }
    }
    val autoTagsArray = getJSONArray("resource_auto_tags")
    val resourceAutoTags = buildList {
        for (index in 0 until autoTagsArray.length()) {
            add(autoTagsArray.getString(index))
        }
    }
    val collectionsArray = getJSONArray("collections")
    val collections = buildList {
        for (index in 0 until collectionsArray.length()) {
            add(collectionsArray.getString(index))
        }
    }
    val resourceCategories = optJSONArray("resource_categories").let { values ->
        if (values == null) {
            emptyList()
        } else {
            buildList {
                for (index in 0 until values.length()) {
                    add(values.getString(index))
                }
            }
        }
    }
    val imageAutoTags = optJSONArray("image_auto_tags").let { values ->
        if (values == null) {
            emptyList()
        } else {
            buildList {
                for (index in 0 until values.length()) {
                    add(values.getString(index))
                }
            }
        }
    }
    return Memo(
        id = getString("id"),
        clientId = getString("client_id"),
        type = getString("type"),
        title = getString("title"),
        body = getString("body"),
        sourceUrl = if (isNull("source_url")) null else getString("source_url"),
        sourceTitle = if (isNull("source_title")) null else getString("source_title"),
        resourceDescription = if (isNull("resource_description")) {
            null
        } else {
            getString("resource_description")
        },
        // 旧服务端没有这个字段，isNull 对缺失字段同样返回 true。
        resourceAiSummary = if (isNull("resource_ai_summary")) {
            null
        } else {
            getString("resource_ai_summary").takeIf { it.isNotBlank() }
        },
        resourceSiteName = if (isNull("resource_site_name")) {
            null
        } else {
            getString("resource_site_name")
        },
        resourceImageUrl = if (isNull("resource_image_url")) {
            null
        } else {
            getString("resource_image_url")
        },
        resourceCategory = if (isNull("resource_category")) {
            null
        } else {
            getString("resource_category")
        },
        resourceCategoryLabel = if (isNull("resource_category_label")) {
            null
        } else {
            getString("resource_category_label")
        },
        resourceCategories = resourceCategories,
        resourceKind = if (isNull("resource_kind")) null else getString("resource_kind"),
        resourceReadingStatus = if (isNull("resource_reading_status")) {
            null
        } else {
            getString("resource_reading_status")
        },
        resourceCategoryStatus = getString("resource_category_status"),
        resourceAutoTags = resourceAutoTags,
        resourceImportFolder = if (isNull("resource_import_folder")) {
            null
        } else {
            getString("resource_import_folder")
        },
        linkHealthStatus = getString("link_health_status"),
        linkHealthHttpStatus = if (isNull("link_health_http_status")) {
            null
        } else {
            getInt("link_health_http_status")
        },
        linkHealthError = if (isNull("link_health_error")) {
            null
        } else {
            getString("link_health_error")
        },
        linkLastCheckedAt = if (isNull("link_last_checked_at")) {
            null
        } else {
            getString("link_last_checked_at")
        },
        linkLastSuccessAt = if (isNull("link_last_success_at")) {
            null
        } else {
            getString("link_last_success_at")
        },
        linkEffectiveUrl = if (isNull("link_effective_url")) {
            null
        } else {
            getString("link_effective_url")
        },
        wordPhonetic = if (isNull("word_phonetic")) null else getString("word_phonetic"),
        wordMeaning = if (isNull("word_meaning")) null else getString("word_meaning"),
        wordExample = if (isNull("word_example")) null else getString("word_example"),
        familiarity = getInt("familiarity"),
        reviewCount = getInt("review_count"),
        lastReviewAt = if (isNull("last_review_at")) null else getString("last_review_at"),
        nextReviewAt = if (isNull("next_review_at")) null else getString("next_review_at"),
        audioMimeType = if (isNull("audio_mime_type")) null else getString("audio_mime_type"),
        audioSizeBytes = if (isNull("audio_size_bytes")) null else getInt("audio_size_bytes"),
        audioDurationMs = if (isNull("audio_duration_ms")) null else getInt("audio_duration_ms"),
        transcript = if (isNull("transcript")) null else getString("transcript"),
        transcriptStatus = getString("transcript_status"),
        localAudioPath = null,
        imageMimeType = if (isNull("image_mime_type")) null else getString("image_mime_type"),
        imageSizeBytes = if (isNull("image_size_bytes")) null else getInt("image_size_bytes"),
        imageWidth = if (isNull("image_width")) null else getInt("image_width"),
        imageHeight = if (isNull("image_height")) null else getInt("image_height"),
        imageHash = if (isNull("image_hash")) null else getString("image_hash"),
        imageOcrText = if (isNull("image_ocr_text")) null else getString("image_ocr_text"),
        imageOcrStatus = if (isNull("image_ocr_status")) {
            "none"
        } else {
            optString("image_ocr_status", "none").ifBlank { "none" }
        },
        imageOcrError = if (isNull("image_ocr_error")) null else getString("image_ocr_error"),
        imageOcrSource = if (isNull("image_ocr_source")) null else getString("image_ocr_source"),
        imageAutoTags = imageAutoTags,
        imageOcrUpdatedAt = if (isNull("image_ocr_updated_at")) {
            null
        } else {
            getString("image_ocr_updated_at")
        },
        tags = tags,
        collections = collections,
        starred = optBoolean("starred", false),
        status = getString("status"),
        version = getInt("version"),
        createdAt = getString("created_at"),
        updatedAt = getString("updated_at"),
        syncState = SyncState.SYNCED,
        deletedAt = if (isNull("deleted_at")) null else optString("deleted_at").ifBlank { null },
        images = parseMemoImages(optJSONArray("images")),
    )
}
