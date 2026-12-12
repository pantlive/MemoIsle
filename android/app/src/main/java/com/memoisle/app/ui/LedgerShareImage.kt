package com.memoisle.app.ui

import android.app.Activity
import android.content.ClipData
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.res.Resources
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import android.text.TextUtils
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.core.content.FileProvider
import com.memoisle.app.R
import com.memoisle.app.data.LedgerShareContent
import com.memoisle.app.data.LedgerShareLabels
import com.memoisle.app.data.LedgerShareCurrency
import com.memoisle.app.update.AppUpdater
import java.io.File
import java.io.IOException
import kotlinx.coroutines.CancellationException

private const val IMAGE_WIDTH = 1080
private const val MARGIN = 48
private const val CONTENT_WIDTH = IMAGE_WIDTH - MARGIN * 2
private const val CARD_PADDING = 36
private const val CARD_RADIUS = 28f
private const val CARD_GAP = 28
private const val ROW_HEIGHT = 112
private const val HEADER_HEIGHT = 168
private const val CARD_TOP_HEIGHT = 56
private const val CARD_METRICS_HEIGHT = 108
private const val CARD_CATEGORY_GAP = 28
private const val CARD_CATEGORY_HEIGHT = 46
private const val HIDDEN_HEIGHT = 96
private const val FOOTER_HEIGHT = 108

private const val GALLERY_DIRECTORY = "MemoIsle"
private const val SHARE_CACHE_DIRECTORY = "ledger_share"

// 分享出去的长图始终用固定的浅色配色，不跟随应用当前的主题。
private val ImageColors = MemoIsleLightColors
private val ImageBackground = ImageColors.background.toArgb()
private val ImageSurface = ImageColors.surface.toArgb()
private val ImageBorder = ImageColors.border.toArgb()

private fun textPaint(sizePx: Float, color: Color, bold: Boolean = false) = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
    textSize = sizePx
    this.color = color.toArgb()
    typeface = if (bold) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
}

private fun currencyCardHeight(currency: LedgerShareCurrency): Int {
    val categories = if (currency.categories.isEmpty()) 0
    else CARD_CATEGORY_GAP + currency.categories.size * CARD_CATEGORY_HEIGHT
    return CARD_PADDING * 2 + CARD_TOP_HEIGHT + CARD_METRICS_HEIGHT + categories
}

private fun imageHeight(content: LedgerShareContent): Int {
    var height = HEADER_HEIGHT
    content.currencies.forEach { height += currencyCardHeight(it) + CARD_GAP }
    if (content.rows.isNotEmpty()) height += content.rows.size * ROW_HEIGHT + CARD_PADDING + CARD_GAP
    if (content.hiddenText != null) height += HIDDEN_HEIGHT
    return height + FOOTER_HEIGHT
}

/** 单行文字，超出宽度时末尾省略；[right] 为 true 时靠右对齐到 [x] + [width]。 */
private fun Canvas.drawTextLine(text: String, paint: TextPaint, x: Float, y: Float, width: Int, right: Boolean = false) {
    if (text.isEmpty() || width <= 0) return
    val layout = StaticLayout.Builder.obtain(text, 0, text.length, paint, width)
        .setMaxLines(1)
        .setEllipsize(TextUtils.TruncateAt.END)
        .setAlignment(if (right) Layout.Alignment.ALIGN_OPPOSITE else Layout.Alignment.ALIGN_NORMAL)
        .build()
    save()
    translate(x, y)
    layout.draw(this)
    restore()
}

private fun Canvas.drawCard(rect: RectF, fill: Int) {
    val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    paint.style = Paint.Style.FILL
    paint.color = fill
    drawRoundRect(rect, CARD_RADIUS, CARD_RADIUS, paint)
    paint.style = Paint.Style.STROKE
    paint.strokeWidth = 2f
    paint.color = ImageBorder
    drawRoundRect(rect, CARD_RADIUS, CARD_RADIUS, paint)
}

/**
 * 画一张宽 1080px 的记账长图：标题、筛选、各币种汇总和分类小计、流水行、水印。
 * LazyColumn 屏幕外的行截不到，所以不截屏而是按内容单独绘制；要在后台线程（Default）调用。
 */
fun renderLedgerShareBitmap(content: LedgerShareContent): Bitmap {
    val bitmap = Bitmap.createBitmap(IMAGE_WIDTH, imageHeight(content), Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)
    canvas.drawColor(ImageBackground)

    val titlePaint = textPaint(60f, ImageColors.primary, bold = true)
    val mutedPaint = textPaint(30f, ImageColors.textMuted)
    val smallMuted = textPaint(28f, ImageColors.textMuted)
    val strongPaint = textPaint(34f, ImageColors.textStrong, bold = true)
    val linePaint = Paint().apply { color = ImageBorder; strokeWidth = 2f }

    var y = 56f
    canvas.drawTextLine(content.monthTitle, titlePaint, MARGIN.toFloat(), y, CONTENT_WIDTH)
    y += 84f
    canvas.drawTextLine(content.filterText, mutedPaint, MARGIN.toFloat(), y, CONTENT_WIDTH)
    y = HEADER_HEIGHT.toFloat()

    content.currencies.forEach { currency ->
        val height = currencyCardHeight(currency)
        canvas.drawCard(RectF(MARGIN.toFloat(), y, (IMAGE_WIDTH - MARGIN).toFloat(), y + height), ImageSurface)
        val left = (MARGIN + CARD_PADDING).toFloat()
        val inner = CONTENT_WIDTH - CARD_PADDING * 2
        var cy = y + CARD_PADDING
        val currencyWidth = 150
        canvas.drawTextLine(currency.countText, textPaint(32f, ImageColors.textStrong, bold = true), left, cy, inner - currencyWidth)
        canvas.drawTextLine(currency.currency, smallMuted, left + inner - currencyWidth, cy + 2, currencyWidth, right = true)
        cy += CARD_TOP_HEIGHT
        val columnWidth = inner / 3
        listOf(
            Triple(content.incomeLabel, currency.income, ImageColors.primary),
            Triple(content.expenseLabel, currency.expense, ImageColors.textStrong),
            Triple(content.balanceLabel, currency.balance, if (currency.balanceNegative) ImageColors.danger else ImageColors.textStrong),
        ).forEachIndexed { index, (label, amount, color) ->
            val x = left + index * columnWidth
            canvas.drawTextLine(label, smallMuted, x, cy, columnWidth - 12)
            canvas.drawTextLine(amount, textPaint(44f, color, bold = true), x, cy + 40, columnWidth - 12)
        }
        cy += CARD_METRICS_HEIGHT
        if (currency.categories.isNotEmpty()) {
            canvas.drawLine(left, cy + 4, left + inner, cy + 4, linePaint)
            cy += CARD_CATEGORY_GAP
            currency.categories.forEach { row ->
                canvas.drawTextLine(row.label, smallMuted, left, cy, inner * 6 / 10)
                canvas.drawTextLine(row.amount, textPaint(28f, ImageColors.textStrong), left + inner * 6 / 10, cy, inner * 4 / 10, right = true)
                cy += CARD_CATEGORY_HEIGHT
            }
        }
        y += height + CARD_GAP
    }

    if (content.rows.isNotEmpty()) {
        val height = content.rows.size * ROW_HEIGHT + CARD_PADDING
        canvas.drawCard(RectF(MARGIN.toFloat(), y, (IMAGE_WIDTH - MARGIN).toFloat(), y + height), ImageSurface)
        val left = (MARGIN + CARD_PADDING).toFloat()
        val inner = CONTENT_WIDTH - CARD_PADDING * 2
        val amountWidth = 330
        var ry = y + CARD_PADDING / 2f
        content.rows.forEachIndexed { index, row ->
            if (index > 0) canvas.drawLine(left, ry, left + inner, ry, linePaint)
            val subtitle = listOfNotNull(row.date, row.account).joinToString(" · ")
            canvas.drawTextLine(row.category.ifBlank { "-" }, strongPaint, left, ry + 16, inner - amountWidth - 20)
            canvas.drawTextLine(subtitle, smallMuted, left, ry + 64, inner - amountWidth - 20)
            val amountPaint = textPaint(40f, if (row.income) ImageColors.primary else ImageColors.textStrong, bold = true)
            canvas.drawTextLine(row.amount, amountPaint, left + inner - amountWidth, ry + 12, amountWidth, right = true)
            canvas.drawTextLine(row.currency, smallMuted, left + inner - amountWidth, ry + 64, amountWidth, right = true)
            ry += ROW_HEIGHT
        }
        y += height + CARD_GAP
    }

    content.hiddenText?.let { text ->
        canvas.drawTextLine(text, mutedPaint, MARGIN.toFloat(), y + 12, CONTENT_WIDTH)
        y += HIDDEN_HEIGHT
    }

    canvas.drawTextLine(content.watermark, textPaint(26f, ImageColors.textMuted), MARGIN.toFloat(), y + 24, CONTENT_WIDTH, right = true)
    return bitmap
}

/**
 * 保存到系统相册 Pictures/MemoIsle（API 29+，不需要存储权限）。
 * 写入期间标记为待处理，相册看不到半张图；失败或取消时删除这条记录。
 * API 26–28 返回 false，由调用方走「另存为」。
 */
fun saveLedgerImageToGallery(context: Context, bitmap: Bitmap, name: String): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return false
    val resolver = context.contentResolver
    val values = ContentValues().apply {
        put(MediaStore.Images.Media.DISPLAY_NAME, name)
        put(MediaStore.Images.Media.MIME_TYPE, "image/png")
        put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/$GALLERY_DIRECTORY")
        put(MediaStore.Images.Media.IS_PENDING, 1)
    }
    val uri = runCatching { resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values) }.getOrNull()
        ?: return false
    try {
        val written = resolver.openOutputStream(uri)?.use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) } ?: false
        if (!written) throw IOException("write failed")
        val done = ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING, 0) }
        resolver.update(uri, done, null, null)
        return true
    } catch (error: Exception) {
        runCatching { resolver.delete(uri, null, null) }
        if (error is CancellationException) throw error
        return false
    }
}

/** 写到 cache/ledger_share/，先清空旧图，避免缓存里堆积；失败返回 null。 */
fun writeLedgerShareCache(context: Context, bitmap: Bitmap, name: String): File? {
    val directory = File(context.cacheDir, SHARE_CACHE_DIRECTORY)
    return try {
        directory.mkdirs()
        directory.listFiles()?.forEach { it.delete() }
        val file = File(directory, name)
        val written = file.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        if (written) file else {
            file.delete()
            null
        }
    } catch (error: IOException) {
        null
    }
}

/** 拉起系统分享面板，只临时授予接收方读这一张图的权限；找不到可用的 Uri 或应用时返回 false。 */
fun shareLedgerImage(context: Context, file: File): Boolean = try {
    val uri = FileProvider.getUriForFile(context, "${context.packageName}${AppUpdater.AUTHORITY_SUFFIX}", file)
    val send = Intent(Intent.ACTION_SEND).apply {
        type = "image/png"
        putExtra(Intent.EXTRA_STREAM, uri)
        clipData = ClipData.newRawUri(file.name, uri)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    val chooser = Intent.createChooser(send, context.getString(R.string.ledger_share_chooser)).apply {
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        if (context !is Activity) addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    context.startActivity(chooser)
    true
} catch (error: IllegalArgumentException) {
    false
} catch (error: android.content.ActivityNotFoundException) {
    false
}

/** 按当前界面语言取好分享图用的文案。 */
fun ledgerShareLabels(resources: Resources): LedgerShareLabels = LedgerShareLabels(
    income = resources.getString(R.string.ledger_kind_income),
    expense = resources.getString(R.string.ledger_kind_expense),
    balance = resources.getString(R.string.ledger_balance),
    kindAll = resources.getString(R.string.ledger_filter_all),
    categoryAll = resources.getString(R.string.ledger_filter_all),
    monthEntries = { count ->
        resources.getQuantityString(R.plurals.ledger_share_entry_count, count, count.toString())
    },
    categoryFilter = { category -> resources.getString(R.string.ledger_filter_category, category) },
    filter = { text -> resources.getString(R.string.ledger_share_filter, text) },
    hidden = { count, atLeast ->
        resources.getQuantityString(
            R.plurals.ledger_share_hidden_count, count, if (atLeast) "$count+" else count.toString(),
        )
    },
    watermark = resources.getString(R.string.ledger_share_watermark),
)
