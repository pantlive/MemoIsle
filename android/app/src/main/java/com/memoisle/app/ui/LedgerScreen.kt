package com.memoisle.app.ui

import android.os.Build
import android.text.format.DateFormat
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.ReceiptLong
import androidx.compose.material.icons.automirrored.outlined.Send
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.ArrowDropDown
import androidx.compose.material.icons.outlined.CalendarMonth
import androidx.compose.material.icons.outlined.ChevronLeft
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.memoisle.app.LedgerViewModel
import com.memoisle.app.R
import com.memoisle.app.data.LedgerCategoryTotal
import com.memoisle.app.data.LedgerCurrencyTotal
import com.memoisle.app.data.LedgerDailyTotal
import com.memoisle.app.data.LedgerEntry
import com.memoisle.app.data.LedgerEntryInput
import com.memoisle.app.data.LedgerImageDraft
import com.memoisle.app.data.centsToAmountInput
import com.memoisle.app.data.currentLedgerMonth
import com.memoisle.app.data.formatCents
import com.memoisle.app.data.formatLedgerDayHeader
import com.memoisle.app.data.formatLedgerMoney
import com.memoisle.app.data.formatLedgerSigned
import com.memoisle.app.data.formatLedgerTags
import com.memoisle.app.data.groupLedgerEntriesByDate
import com.memoisle.app.data.ledgerDayHeaderIndexes
import com.memoisle.app.data.ledgerEntryCardCorners
import com.memoisle.app.data.ledgerEntrySubtitle
import com.memoisle.app.data.LedgerTagUsage
import com.memoisle.app.data.parseLedgerTags
import com.memoisle.app.data.buildLedgerShareContent
import com.memoisle.app.data.ledgerExpenseCategories
import com.memoisle.app.data.ledgerIncomeCategories
import com.memoisle.app.data.ledgerIsoDateToUtcMillis
import com.memoisle.app.data.ledgerKindLabel
import com.memoisle.app.data.ledgerShareFileName
import com.memoisle.app.data.ledgerUtcMillisToIsoDate
import com.memoisle.app.data.ledgerValidationError
import com.memoisle.app.data.normalizeLedgerCurrency
import com.memoisle.app.data.parseAmountToCents
import java.io.File
import java.time.LocalDate
import java.time.YearMonth
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
fun LedgerScreen(
    viewModel: LedgerViewModel,
    onClose: () -> Unit,
    relayAction: @Composable () -> Unit = {},
) {
    val state = viewModel.uiState
    var editorOpen by remember { mutableStateOf(false) }
    var editing by remember { mutableStateOf<LedgerEntry?>(null) }
    var deleting by remember { mutableStateOf<LedgerEntry?>(null) }
    var categoryExpanded by remember { mutableStateOf(false) }
    var quickText by rememberSaveable { mutableStateOf("") }
    var searchQuery by rememberSaveable { mutableStateOf("") }
    var imageDraft by remember { mutableStateOf<LedgerEntryInput?>(null) }
    var imageSource by remember { mutableStateOf<String?>(null) }
    var editorNonce by remember { mutableIntStateOf(0) }
    val context = LocalContext.current
    val imagePicker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) {
            viewModel.recognizeImage(uri, context.contentResolver) { draft ->
                editing = null
                imageDraft = draft.data
                imageSource = draft.parsedBy
                editorNonce += 1
                editorOpen = true
            }
        }
    }
    val resources = LocalResources.current
    val locale = LocalConfiguration.current.locales[0]
    val scope = rememberCoroutineScope()
    val listState = rememberLazyListState()
    var highlightedDay by remember { mutableStateOf<String?>(null) }
    var sharing by remember { mutableStateOf(false) }
    var shareMenuOpen by remember { mutableStateOf(false) }
    // API 26–28 没有免权限写相册的办法：先把图写到缓存，等用户选好保存位置再复制过去。
    var pendingSaveFile by remember { mutableStateOf<File?>(null) }
    fun reportShare(message: UiText?, error: UiText?) {
        // 提示条在列表顶部，滚到下面时看不到，所以再弹一个 Toast。
        message?.let {
            viewModel.showMessage(it)
            Toast.makeText(context, it.resolve(resources), Toast.LENGTH_SHORT).show()
        }
        error?.let {
            viewModel.showError(it)
            Toast.makeText(context, it.resolve(resources), Toast.LENGTH_LONG).show()
        }
    }
    val saveDocumentLauncher = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("image/png")) { uri ->
        val file = pendingSaveFile
        pendingSaveFile = null
        if (file == null) return@rememberLauncherForActivityResult
        if (uri == null) {
            file.delete()
            return@rememberLauncherForActivityResult
        }
        scope.launch {
            sharing = true
            val saved = withContext(Dispatchers.IO) {
                runCatching {
                    context.contentResolver.openOutputStream(uri)?.use { out ->
                        file.inputStream().use { it.copyTo(out) }
                    } != null
                }.getOrDefault(false)
            }
            file.delete()
            sharing = false
            if (saved) reportShare(UiText.res(R.string.ledger_share_saved), null)
            else reportShare(null, UiText.res(R.string.ledger_share_failed))
        }
    }
    fun shareLedger(send: Boolean) {
        if (sharing) return
        val content = buildLedgerShareContent(
            monthTitle = formatLedgerMonthTitle(state.month, locale),
            kind = state.kind, category = state.category,
            entries = state.entries, summary = state.summary, hasMore = state.hasMore,
            labels = ledgerShareLabels(resources),
        )
        val name = ledgerShareFileName(state.month, System.currentTimeMillis())
        sharing = true
        scope.launch {
            var failed = true
            try {
                val bitmap = withContext(Dispatchers.Default) { renderLedgerShareBitmap(content) }
                try {
                    when {
                        send -> {
                            val file = withContext(Dispatchers.IO) { writeLedgerShareCache(context, bitmap, name) }
                            failed = file == null || !shareLedgerImage(context, file)
                        }
                        Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q -> {
                            val saved = withContext(Dispatchers.IO) { saveLedgerImageToGallery(context, bitmap, name) }
                            failed = !saved
                            if (saved) reportShare(UiText.res(R.string.ledger_share_saved), null)
                        }
                        else -> {
                            val file = withContext(Dispatchers.IO) { writeLedgerShareCache(context, bitmap, name) }
                            if (file != null) {
                                pendingSaveFile = file
                                saveDocumentLauncher.launch(name)
                                // 保存结果在选完位置的回调里提示。
                                failed = false
                            }
                        }
                    }
                } finally {
                    bitmap.recycle()
                }
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                failed = true
            } catch (error: OutOfMemoryError) {
                failed = true
            } finally {
                sharing = false
            }
            if (failed) {
                pendingSaveFile?.delete()
                pendingSaveFile = null
                reportShare(null, UiText.res(R.string.ledger_share_failed))
            }
        }
    }
    LaunchedEffect(Unit) { viewModel.load() }
    LaunchedEffect(searchQuery) {
        delay(300)
        viewModel.search(searchQuery)
    }
    // 月份、方向、分类、标签或搜索词变化后，未加载到的日期高亮不再对应同一份列表。
    LaunchedEffect(state.month, state.kind, state.category, state.tag, state.query) {
        highlightedDay = null
    }
    BackHandler { onClose() }
    val disabled = state.busy || state.loading
    val summary = state.summary
    val entryGroups = groupLedgerEntriesByDate(state.entries)
    val showEmpty = !state.loading && state.error == null && state.entries.isEmpty()
    val dayIndexes = ledgerDayHeaderIndexes(
        loading = state.loading,
        hasMessage = state.message != null,
        hasError = state.error != null,
        summaryCount = summary?.totals?.size ?: 0,
        hasDaily = state.daily.isNotEmpty(),
        hasSearchScope = state.query.isNotBlank(),
        hasFilteredTotals = state.filteredTotals != null,
        showEmpty = showEmpty,
        groups = entryGroups,
        hasTagStats = state.tags.isNotEmpty(),
        hasTagScope = state.tag.isNotBlank(),
    )
    val dailyByDate = state.daily.groupBy { it.date }
    fun openDay(date: String) {
        val index = dayIndexes[date]
        if (index == null) {
            highlightedDay = date
        } else {
            highlightedDay = null
            scope.launch { listState.animateScrollToItem(index) }
        }
    }
    val canShare = !disabled && !sharing && state.query.isBlank() && state.tag.isBlank() && summary != null &&
        !(state.entries.isEmpty() && summary.totals.isEmpty())
    // 识别失败时不清空，方便改一改再记。
    val submitQuick = { viewModel.quickAdd(quickText) { quickText = "" } }
    fun openEditor(entry: LedgerEntry?, draft: LedgerImageDraft? = null) {
        editing = entry
        imageDraft = if (entry == null) draft?.data else null
        imageSource = if (entry == null) draft?.parsedBy else null
        editorNonce += 1
        editorOpen = true
    }
    val pickImage = {
        imagePicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
    }

    Scaffold(
        modifier = Modifier.fillMaxSize(),
        containerColor = WarmMist,
        topBar = {
            MemoTopBar(
                title = stringResource(R.string.ledger_title),
                subtitle = stringResource(R.string.ledger_online_only),
                navigationIcon = {
                    IconButton(onClick = onClose) {
                        Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = stringResource(R.string.common_back))
                    }
                },
            ) {
                relayAction()
                IconButton(enabled = !disabled, onClick = viewModel::load) {
                    Icon(Icons.Outlined.Refresh, contentDescription = stringResource(R.string.common_refresh))
                }
                Box {
                    IconButton(enabled = canShare, onClick = { shareMenuOpen = true }) {
                        if (sharing) {
                            CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = DeepTeal)
                        } else {
                            Icon(Icons.Outlined.Share, contentDescription = stringResource(R.string.ledger_share))
                        }
                    }
                    DropdownMenu(expanded = shareMenuOpen, onDismissRequest = { shareMenuOpen = false }) {
                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.ledger_share_save)) },
                            onClick = { shareMenuOpen = false; shareLedger(send = false) },
                        )
                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.ledger_share_send)) },
                            onClick = { shareMenuOpen = false; shareLedger(send = true) },
                        )
                    }
                }
                IconButton(enabled = !disabled, onClick = pickImage) {
                    Icon(Icons.AutoMirrored.Outlined.ReceiptLong, contentDescription = stringResource(R.string.ledger_recognize_image))
                }
            }
        },
        floatingActionButton = {
            FloatingActionButton(
                onClick = { if (!disabled) openEditor(null) },
                containerColor = DeepTeal,
                contentColor = OnPrimary,
                shape = RoundedCornerShape(18.dp),
            ) { Icon(Icons.Outlined.Add, contentDescription = stringResource(R.string.ledger_add), modifier = Modifier.size(26.dp)) }
        },
    ) { padding ->
        LazyColumn(
            state = listState,
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .imePadding(),
            contentPadding = PaddingValues(start = 16.dp, top = 4.dp, end = 16.dp, bottom = 104.dp),
            verticalArrangement = Arrangement.spacedBy(0.dp),
        ) {
            item {
                OutlinedTextField(
                    value = quickText,
                    onValueChange = { quickText = it },
                    label = { Text(stringResource(R.string.ledger_quick_label)) },
                    placeholder = { Text(stringResource(R.string.ledger_quick_placeholder)) },
                    enabled = !state.busy,
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth().padding(bottom = 12.dp),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                    keyboardActions = KeyboardActions(onDone = { if (!disabled) submitQuick() }),
                    trailingIcon = {
                        IconButton(
                            enabled = !disabled && quickText.isNotBlank(),
                            onClick = submitQuick,
                        ) {
                            Icon(Icons.AutoMirrored.Outlined.Send, contentDescription = stringResource(R.string.forget_record))
                        }
                    },
                    shape = RoundedCornerShape(14.dp),
                    colors = OutlinedTextFieldDefaults.colors(
                        unfocusedContainerColor = SurfaceWhite,
                        focusedContainerColor = SurfaceWhite,
                        unfocusedBorderColor = Border,
                        focusedBorderColor = DeepTeal,
                    ),
                )
            }
            item {
                Row(
                    Modifier.fillMaxWidth().padding(bottom = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    IconButton(
                        enabled = !state.busy && state.month > "1900-01",
                        onClick = { viewModel.changeMonth(-1) },
                    ) { Icon(Icons.Outlined.ChevronLeft, contentDescription = stringResource(R.string.ledger_prev_month)) }
                    Row(
                        Modifier.weight(1f),
                        horizontalArrangement = Arrangement.Center,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(formatLedgerMonthTitle(state.month, LocalConfiguration.current.locales[0]), style = MaterialTheme.typography.titleMedium)
                        if (state.month != currentLedgerMonth()) {
                            Box(
                                Modifier
                                    .padding(start = 8.dp)
                                    .clickable(
                                        enabled = !state.busy,
                                        onClickLabel = stringResource(R.string.ledger_this_month),
                                        role = Role.Button,
                                        onClick = viewModel::currentMonth,
                                    ),
                            ) {
                                InfoPill(
                                    text = stringResource(R.string.ledger_this_month),
                                    color = DeepTeal,
                                    background = TealSoft,
                                )
                            }
                        }
                    }
                    IconButton(
                        enabled = !state.busy && state.month < "2100-12",
                        onClick = { viewModel.changeMonth(1) },
                    ) { Icon(Icons.Outlined.ChevronRight, contentDescription = stringResource(R.string.ledger_next_month)) }
                }
            }
            if (state.loading) item {
                Box(
                    Modifier.fillMaxWidth().padding(bottom = 12.dp, top = 32.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = DeepTeal)
                }
            }
            state.message?.let { message ->
                item {
                    Row(Modifier.fillMaxWidth().padding(bottom = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(message.asString(), Modifier.weight(1f), color = MaterialTheme.colorScheme.primary)
                        state.quickEntry?.let { quick ->
                            // 列表里有更新的版本时用它，避免拿旧版本号保存。
                            TextButton(enabled = !disabled, onClick = {
                                openEditor(state.entries.find { it.id == quick.id } ?: quick)
                            }) { Text(stringResource(R.string.common_edit)) }
                        }
                    }
                }
            }
            state.error?.let { error ->
                item {
                    Column(Modifier.padding(bottom = 12.dp)) {
                        Text(error.asString(), color = MaterialTheme.colorScheme.error)
                        TextButton(enabled = !disabled, onClick = viewModel::load) { Text(stringResource(R.string.ledger_reload)) }
                    }
                }
            }
            items(state.summary?.totals.orEmpty(), key = { "total-${it.currency}" }) { total ->
                Box(Modifier.padding(bottom = 12.dp)) {
                    LedgerSummaryCard(
                        total,
                        state.summary?.categories.orEmpty(),
                        selectedKind = state.kind,
                        selectedCategory = state.category,
                        onCategoryClick = { kind, category ->
                            if (!state.busy) {
                                if (state.kind == kind && state.category == category) {
                                    viewModel.filter(state.kind, "")
                                } else {
                                    viewModel.filter(kind, category)
                                }
                            }
                        },
                    )
                }
            }
            if (state.tags.isNotEmpty()) {
                item(key = "tag-stats") {
                    Box(Modifier.padding(bottom = 12.dp)) {
                        LedgerTagStatsCard(
                            tags = state.tags,
                            selected = state.tag,
                            onTagClick = { tag ->
                                if (!state.busy) viewModel.filterTag(if (state.tag == tag) "" else tag)
                            },
                        )
                    }
                }
            }
            if (state.daily.isNotEmpty()) {
                item(key = "daily-totals") {
                    Box(Modifier.padding(bottom = 12.dp)) {
                        LedgerDailyCard(
                            rows = state.daily,
                            highlightedDate = highlightedDay,
                            locale = locale,
                            onDayClick = ::openDay,
                        )
                    }
                }
            }
            item {
                OutlinedTextField(
                    value = searchQuery,
                    onValueChange = { searchQuery = it.take(100) },
                    modifier = Modifier.fillMaxWidth().padding(bottom = 12.dp),
                    singleLine = true,
                    enabled = !state.busy,
                    placeholder = { Text(stringResource(R.string.ledger_search_hint)) },
                    leadingIcon = { Icon(Icons.Outlined.Search, contentDescription = null, tint = TextMuted) },
                    trailingIcon = if (searchQuery.isNotEmpty()) {
                        {
                            IconButton(onClick = { searchQuery = "" }) {
                                Icon(Icons.Outlined.Close, contentDescription = stringResource(R.string.ledger_search_clear))
                            }
                        }
                    } else {
                        null
                    },
                    shape = RoundedCornerShape(14.dp),
                    colors = OutlinedTextFieldDefaults.colors(
                        unfocusedContainerColor = SurfaceWhite,
                        focusedContainerColor = SurfaceWhite,
                        unfocusedBorderColor = Border,
                        focusedBorderColor = DeepTeal,
                    ),
                )
            }
            if (state.query.isNotBlank()) item {
                Text(
                    stringResource(R.string.ledger_search_scope, state.query),
                    modifier = Modifier.padding(bottom = 8.dp),
                    color = TextMuted,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            if (state.tag.isNotBlank()) item {
                Text(
                    stringResource(R.string.ledger_tag_scope, state.tag),
                    modifier = Modifier.padding(bottom = 8.dp),
                    color = TextMuted,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            item {
                val tagNames = buildList {
                    if (state.tag.isNotBlank()) add(state.tag)
                    state.tags.forEach { usage -> if (usage.tag !in this) add(usage.tag) }
                }
                Column(Modifier.fillMaxWidth().padding(bottom = 12.dp)) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        listOf(
                            "" to R.string.ledger_filter_all,
                            "expense" to R.string.ledger_kind_expense,
                            "income" to R.string.ledger_kind_income,
                        ).forEach { (value, label) ->
                            MemoFilterChip(
                                label = stringResource(label),
                                selected = state.kind == value,
                                onClick = { if (!state.busy) viewModel.filter(value, "") },
                            )
                        }
                        Box {
                            MemoFilterChip(
                                label = stringResource(
                                    R.string.ledger_filter_category,
                                    state.category.ifBlank { stringResource(R.string.ledger_filter_all) },
                                ),
                                selected = state.category.isNotBlank(),
                                onClick = { if (!state.busy) categoryExpanded = true },
                                leadingIcon = Icons.Outlined.ArrowDropDown,
                            )
                            DropdownMenu(expanded = categoryExpanded, onDismissRequest = { categoryExpanded = false }) {
                                DropdownMenuItem(
                                    text = { Text(stringResource(R.string.ledger_all_categories)) },
                                    onClick = { categoryExpanded = false; viewModel.filter(state.kind, "") },
                                )
                                state.categories.filter { state.kind.isBlank() || it.kind == state.kind }
                                    .map { it.category }
                                    .distinct()
                                    .forEach { category ->
                                        DropdownMenuItem(
                                            text = { Text(category) },
                                            onClick = { categoryExpanded = false; viewModel.filter(state.kind, category) },
                                        )
                                    }
                            }
                        }
                    }
                    if (tagNames.isNotEmpty()) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(top = 8.dp)
                                .horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            MemoFilterChip(
                                label = stringResource(R.string.ledger_all_tags),
                                selected = state.tag.isBlank(),
                                onClick = { if (!state.busy) viewModel.filterTag("") },
                            )
                            tagNames.forEach { tag ->
                                MemoFilterChip(
                                    label = tag,
                                    selected = state.tag == tag,
                                    onClick = {
                                        if (!state.busy) viewModel.filterTag(if (state.tag == tag) "" else tag)
                                    },
                                )
                            }
                        }
                    }
                }
            }
            state.filteredTotals?.let { totals ->
                item(key = "filtered-totals") {
                    Box(Modifier.padding(bottom = 12.dp)) {
                        LedgerFilteredTotalsCard(totals)
                    }
                }
            }
            if (showEmpty) item {
                EmptyState(
                    icon = Icons.AutoMirrored.Outlined.ReceiptLong,
                    title = stringResource(
                        if (state.query.isBlank() && state.tag.isBlank()) R.string.ledger_empty_month else R.string.ledger_search_empty,
                    ),
                    message = stringResource(
                        if (state.query.isBlank() && state.tag.isBlank()) R.string.ledger_quick_placeholder else R.string.ledger_search_hint,
                    ),
                )
            }
            entryGroups.forEach { group ->
                stickyHeader(key = "day-${group.date}") { _ ->
                    LedgerDayHeader(group.date, dailyByDate[group.date].orEmpty(), locale)
                }
                itemsIndexed(group.entries, key = { _, entry -> "entry-${entry.id}" }) { index, entry ->
                    LedgerEntryRow(
                        entry,
                        isFirst = index == 0,
                        isLast = index == group.entries.lastIndex,
                        onClick = { if (!disabled) openEditor(entry) },
                    )
                }
            }
            if (state.hasMore) item {
                Box(Modifier.fillMaxWidth().padding(top = 4.dp), contentAlignment = Alignment.Center) {
                    OutlinedButton(
                        enabled = !disabled,
                        onClick = viewModel::loadMore,
                        shape = RoundedCornerShape(12.dp),
                    ) { Text(stringResource(R.string.ledger_load_more)) }
                }
            }
        }
    }
    if (editorOpen) key(editorNonce) {
        LedgerEditor(
            entry = editing,
            draft = if (editing == null) imageDraft else null,
            parsedBy = if (editing == null) imageSource else null,
            month = state.month, busy = state.busy, serverError = state.error,
            usedCategories = state.categories.map { it.kind to it.category },
            usedTags = state.tags.map { it.tag },
            onDismiss = { editorOpen = false },
            onSave = { input -> viewModel.save(editing, input) { editorOpen = false } },
            onDelete = editing?.let { entry ->
                {
                    editorOpen = false
                    deleting = entry
                }
            },
        )
    }
    deleting?.let { entry ->
        AlertDialog(
            onDismissRequest = { if (!state.busy) deleting = null },
            title = { Text(stringResource(R.string.ledger_delete_title)) },
            text = {
                Column {
                    Text("${entry.data.occurredOn} · ${entry.data.category} · ${formatLedgerMoney(entry.data.amountCents, entry.data.currency)}")
                    state.error?.let { Text(it.asString(), color = MaterialTheme.colorScheme.error) }
                }
            },
            confirmButton = { TextButton(enabled = !state.busy, onClick = { viewModel.delete(entry) { deleting = null } }) { Text(stringResource(R.string.forget_confirm_delete)) } },
            dismissButton = { TextButton(enabled = !state.busy, onClick = { deleting = null }) { Text(stringResource(R.string.common_cancel)) } },
        )
    }
}

@Composable
private fun LedgerSummaryCard(
    total: LedgerCurrencyTotal,
    categories: List<LedgerCategoryTotal>,
    selectedKind: String,
    selectedCategory: String,
    onCategoryClick: (String, String) -> Unit,
) {
    var expanded by rememberSaveable { mutableStateOf(false) }
    val currencyCategories = categories.filter { it.currency == total.currency }
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = SurfaceWhite),
        border = BorderStroke(1.dp, Border),
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    pluralStringResource(R.plurals.ledger_month_entry_count, total.entryCount, total.entryCount),
                    style = MaterialTheme.typography.titleSmall,
                    modifier = Modifier.weight(1f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                InfoPill(total.currency)
            }
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(stringResource(R.string.ledger_kind_expense), style = MaterialTheme.typography.bodySmall, color = TextMuted)
                Text(
                    formatCents(total.expenseCents),
                    style = MaterialTheme.typography.headlineSmall,
                    color = TextStrong,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Row(Modifier.fillMaxWidth()) {
                LedgerSummaryMetric(stringResource(R.string.ledger_kind_income), formatCents(total.incomeCents), DeepTeal, Modifier.weight(1f))
                LedgerSummaryMetric(
                    stringResource(R.string.ledger_balance),
                    formatCents(total.balanceCents),
                    if (total.balanceCents < 0) DangerRed else TextStrong,
                    Modifier.weight(1f),
                )
            }
            Text(stringResource(R.string.ledger_summary_unfiltered), style = MaterialTheme.typography.bodySmall, color = TextMuted)
            if (currencyCategories.isNotEmpty()) {
                TextButton(
                    onClick = { expanded = !expanded },
                    colors = ButtonDefaults.textButtonColors(contentColor = TextMuted),
                    contentPadding = PaddingValues(0.dp),
                ) {
                    Text(stringResource(R.string.ledger_category_subtotals))
                    Icon(
                        if (expanded) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore,
                        contentDescription = if (expanded) stringResource(R.string.ledger_collapse_subtotals) else stringResource(R.string.ledger_expand_subtotals),
                        modifier = Modifier.size(18.dp),
                    )
                }
                if (expanded) {
                    currencyCategories.forEach { row ->
                        val selected = selectedKind == row.kind && selectedCategory == row.category
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable(
                                    onClickLabel = stringResource(R.string.ledger_filter_named, row.category),
                                    role = Role.Button,
                                    onClick = { onCategoryClick(row.kind, row.category) },
                                )
                                .padding(vertical = 4.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Text(
                                "${row.category} · ${stringResource(ledgerKindLabel(row.kind))}",
                                style = MaterialTheme.typography.bodySmall,
                                color = if (selected) DeepTeal else TextMuted,
                                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                                modifier = Modifier.weight(1f).padding(end = 12.dp),
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                formatCents(row.amountCents),
                                style = MaterialTheme.typography.bodySmall,
                                color = if (selected) DeepTeal else TextStrong,
                                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun LedgerFilteredTotalsCard(totals: List<LedgerCurrencyTotal>) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = SurfaceWhite),
        border = BorderStroke(1.dp, Border),
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(stringResource(R.string.ledger_filtered_totals), style = MaterialTheme.typography.titleSmall)
            if (totals.isEmpty()) {
                Text(
                    pluralStringResource(R.plurals.ledger_share_entry_count, 0, "0"),
                    style = MaterialTheme.typography.bodySmall,
                    color = TextMuted,
                )
            } else {
                totals.forEach { total ->
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            pluralStringResource(R.plurals.ledger_share_entry_count, total.entryCount, total.entryCount.toString()),
                            style = MaterialTheme.typography.bodySmall,
                            color = TextMuted,
                            modifier = Modifier.weight(1f),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        InfoPill(total.currency)
                    }
                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(stringResource(R.string.ledger_kind_expense), style = MaterialTheme.typography.bodySmall, color = TextMuted)
                        Text(
                            formatCents(total.expenseCents),
                            style = MaterialTheme.typography.headlineSmall,
                            color = TextStrong,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    Row(Modifier.fillMaxWidth()) {
                        LedgerSummaryMetric(stringResource(R.string.ledger_kind_income), formatCents(total.incomeCents), DeepTeal, Modifier.weight(1f))
                        LedgerSummaryMetric(
                            stringResource(R.string.ledger_balance),
                            formatCents(total.balanceCents),
                            if (total.balanceCents < 0) DangerRed else TextStrong,
                            Modifier.weight(1f),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun LedgerTagStatsCard(
    tags: List<LedgerTagUsage>,
    selected: String,
    onTagClick: (String) -> Unit,
) {
    var expanded by rememberSaveable { mutableStateOf(false) }
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = SurfaceWhite),
        border = BorderStroke(1.dp, Border),
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            TextButton(
                onClick = { expanded = !expanded },
                colors = ButtonDefaults.textButtonColors(contentColor = TextMuted),
                contentPadding = PaddingValues(0.dp),
            ) {
                Text(stringResource(R.string.ledger_tag_stats))
                Icon(
                    if (expanded) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore,
                    contentDescription = stringResource(
                        if (expanded) R.string.ledger_tag_stats_collapse else R.string.ledger_tag_stats_expand,
                    ),
                    modifier = Modifier.size(18.dp),
                )
            }
            if (expanded) {
                tags.forEach { usage ->
                    val isSelected = selected == usage.tag
                    Column(
                        Modifier
                            .fillMaxWidth()
                            .background(if (isSelected) TealSoft else Color.Transparent, RoundedCornerShape(8.dp))
                            .clickable(
                                onClickLabel = stringResource(R.string.ledger_tag_filter, usage.tag),
                                role = Role.Button,
                                onClick = { onTagClick(usage.tag) },
                            )
                            .padding(vertical = 6.dp, horizontal = 4.dp),
                    ) {
                        Text(
                            usage.tag,
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Normal,
                            color = if (isSelected) DeepTeal else TextStrong,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        usage.totals.forEach { total ->
                            Text(
                                stringResource(
                                    R.string.ledger_tag_amounts,
                                    total.currency,
                                    formatCents(total.expenseCents),
                                    formatCents(total.incomeCents),
                                ),
                                color = TextMuted,
                                style = MaterialTheme.typography.bodySmall,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        Text(
                            stringResource(R.string.ledger_tag_range, usage.firstOn, usage.lastOn),
                            color = TextMuted,
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun LedgerDayHeader(date: String, totals: List<LedgerDailyTotal>, locale: Locale) {
    Row(
        Modifier
            .fillMaxWidth()
            .background(WarmMist)
            .padding(top = 8.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(
            formatLedgerDayHeader(date, locale),
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f, fill = false),
        )
        if (totals.isNotEmpty()) {
            val amounts = totals.map { row ->
                stringResource(
                    R.string.ledger_daily_amounts,
                    row.currency,
                    formatCents(row.incomeCents),
                    formatCents(row.expenseCents),
                )
            }.joinToString("  ")
            Text(
                amounts,
                color = TextMuted,
                style = MaterialTheme.typography.bodySmall,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                textAlign = TextAlign.End,
                modifier = Modifier.weight(1f),
            )
        }
    }
}

@Composable
private fun LedgerDailyCard(
    rows: List<LedgerDailyTotal>,
    highlightedDate: String?,
    locale: Locale,
    onDayClick: (String) -> Unit,
) {
    var expanded by rememberSaveable { mutableStateOf(false) }
    val dates = rows.map { it.date }.distinct()
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = SurfaceWhite),
        border = BorderStroke(1.dp, Border),
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            TextButton(
                onClick = { expanded = !expanded },
                colors = ButtonDefaults.textButtonColors(contentColor = TextMuted),
                contentPadding = PaddingValues(0.dp),
            ) {
                Text(stringResource(R.string.ledger_daily_totals))
                Icon(
                    if (expanded) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore,
                    contentDescription = stringResource(
                        if (expanded) R.string.ledger_daily_collapse else R.string.ledger_daily_expand,
                    ),
                    modifier = Modifier.size(18.dp),
                )
            }
            if (expanded) {
                dates.forEach { date ->
                    val dayRows = rows.filter { it.date == date }
                    val highlighted = highlightedDate == date
                    Column(
                        Modifier
                            .fillMaxWidth()
                            .background(if (highlighted) TealSoft else Color.Transparent, RoundedCornerShape(8.dp))
                            .clickable(
                                onClickLabel = stringResource(R.string.ledger_daily_show_day, formatLedgerDayHeader(date, locale)),
                                role = Role.Button,
                                onClick = { onDayClick(date) },
                            )
                            .padding(vertical = 6.dp, horizontal = 4.dp),
                    ) {
                        Text(
                            formatLedgerDayHeader(date, locale),
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = if (highlighted) FontWeight.SemiBold else FontWeight.Normal,
                            color = if (highlighted) DeepTeal else TextStrong,
                        )
                        dayRows.forEach { row ->
                            Text(
                                stringResource(
                                    R.string.ledger_daily_amounts,
                                    row.currency,
                                    formatCents(row.incomeCents),
                                    formatCents(row.expenseCents),
                                ),
                                color = TextMuted,
                                style = MaterialTheme.typography.bodySmall,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun LedgerSummaryMetric(
    label: String,
    amount: String,
    amountColor: Color,
    modifier: Modifier = Modifier,
) {
    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(label, style = MaterialTheme.typography.bodySmall, color = TextMuted)
        Text(
            amount,
            style = MaterialTheme.typography.titleSmall,
            color = amountColor,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun LedgerEntryRow(
    entry: LedgerEntry,
    isFirst: Boolean,
    isLast: Boolean,
    onClick: () -> Unit,
) {
    val income = entry.data.kind == "income"
    val subtitle = ledgerEntrySubtitle(entry.data)
    val initial = entry.data.category.trim().firstOrNull()?.toString() ?: stringResource(R.string.ledger_avatar_fallback)
    val corners = ledgerEntryCardCorners(isFirst, isLast)
    val shape = RoundedCornerShape(
        topStart = corners.topRadius.dp,
        topEnd = corners.topRadius.dp,
        bottomStart = corners.bottomRadius.dp,
        bottomEnd = corners.bottomRadius.dp,
    )
    // drawBehind 不在 Composable 上下文里，先读出当前配色的边框色。
    val borderColor = Border
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(bottom = if (isLast) 12.dp else 0.dp)
            .clip(shape)
            .background(SurfaceWhite)
            .then(
                if (isFirst && isLast) {
                    Modifier.border(1.dp, borderColor, shape)
                } else {
                    Modifier.drawBehind {
                        val stroke = 1.dp.toPx()
                        val half = stroke / 2f
                        drawLine(borderColor, Offset(half, 0f), Offset(half, size.height), strokeWidth = stroke)
                        drawLine(borderColor, Offset(size.width - half, 0f), Offset(size.width - half, size.height), strokeWidth = stroke)
                        if (isFirst) drawLine(borderColor, Offset(0f, half), Offset(size.width, half), strokeWidth = stroke)
                        if (isLast) drawLine(borderColor, Offset(0f, size.height - half), Offset(size.width, size.height - half), strokeWidth = stroke)
                    }
                },
            )
            .clickable(role = Role.Button, onClick = onClick),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                modifier = Modifier
                    .size(40.dp)
                    .background(if (income) TealSoft else SurfaceSubtle, RoundedCornerShape(12.dp)),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    initial,
                    color = if (income) DeepTeal else TextStrong,
                    style = MaterialTheme.typography.titleSmall,
                )
            }
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text(
                    entry.data.category,
                    style = MaterialTheme.typography.titleSmall,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (subtitle.isNotBlank()) {
                    Spacer(Modifier.height(2.dp))
                    Text(
                        subtitle,
                        color = TextMuted,
                        style = MaterialTheme.typography.bodySmall,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            Spacer(Modifier.width(8.dp))
            Text(
                formatLedgerSigned(entry.data.kind, entry.data.amountCents),
                color = if (income) DeepTeal else TextStrong,
                style = MaterialTheme.typography.titleSmall,
                textAlign = TextAlign.End,
                maxLines = 1,
            )
        }
        if (entry.data.tags.isNotEmpty()) {
            FlowRow(
                modifier = Modifier.padding(start = 66.dp, end = 14.dp, bottom = 10.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                entry.data.tags.forEach { tag ->
                    Text(
                        "#$tag",
                        modifier = Modifier
                            .background(TealSoft, RoundedCornerShape(8.dp))
                            .padding(horizontal = 8.dp, vertical = 2.dp),
                        color = DeepTeal,
                        style = MaterialTheme.typography.labelSmall,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
        if (!isLast) {
            HorizontalDivider(modifier = Modifier.padding(start = 66.dp), color = Border)
        }
    }
}

@OptIn(ExperimentalLayoutApi::class, ExperimentalMaterial3Api::class)
@Composable
private fun LedgerEditor(
    entry: LedgerEntry?,
    draft: LedgerEntryInput?,
    parsedBy: String?,
    month: String,
    busy: Boolean,
    serverError: UiText?,
    usedCategories: List<Pair<String, String>>,
    usedTags: List<String> = emptyList(),
    onDismiss: () -> Unit,
    onSave: (LedgerEntryInput) -> Unit,
    onDelete: (() -> Unit)? = null,
) {
    val seed = entry?.data ?: draft
    // 预置分类按当前界面语言显示，选中后按显示的文字保存（分类是自由文本）。
    val defaultExpenseCategory = stringResource(R.string.ledger_category_food)
    val defaultIncomeCategory = stringResource(R.string.ledger_category_salary)
    var kind by rememberSaveable { mutableStateOf(seed?.kind ?: "expense") }
    var amount by rememberSaveable { mutableStateOf(seed?.let { centsToAmountInput(it.amountCents) }.orEmpty()) }
    var currency by rememberSaveable { mutableStateOf(seed?.currency ?: "CNY") }
    var date by rememberSaveable { mutableStateOf(seed?.occurredOn ?: if (month == currentLedgerMonth()) LocalDate.now().toString() else "$month-01") }
    var category by rememberSaveable { mutableStateOf(seed?.category ?: defaultExpenseCategory) }
    var account by rememberSaveable { mutableStateOf(seed?.account.orEmpty()) }
    var tagsText by rememberSaveable { mutableStateOf(formatLedgerTags(seed?.tags.orEmpty())) }
    var note by rememberSaveable { mutableStateOf(seed?.note.orEmpty()) }
    var error by remember { mutableStateOf<UiText?>(null) }
    var showDatePicker by remember { mutableStateOf(false) }
    val presetLabels = (if (kind == "income") ledgerIncomeCategories else ledgerExpenseCategories).map { stringResource(it) }
    val categoryChips = (presetLabels + usedCategories.filter { it.first == kind }.map { it.second }).distinct()

    fun submit() {
        val cents = parseAmountToCents(amount)
        if (cents == null) error = UiText.res(R.string.ledger_error_amount_input)
        else {
            val data = LedgerEntryInput(kind, cents, normalizeLedgerCurrency(currency), date.trim(), category.trim(),
                account.trim().ifBlank { null }, note.trim().ifBlank { null }, parseLedgerTags(tagsText))
            error = ledgerValidationError(data)
            if (error == null) onSave(data)
        }
    }

    DetailScreen(
        kind = MemoKindStyle(
            Icons.AutoMirrored.Outlined.ReceiptLong,
            R.string.ledger_title,
            DeepTeal,
            TealSoft,
        ),
        onClose = { if (!busy) onDismiss() },
        closeEnabled = !busy,
        bottomBar = {
            if (onDelete != null) {
                TextButton(
                    enabled = !busy,
                    onClick = onDelete,
                    colors = ButtonDefaults.textButtonColors(contentColor = DangerRed),
                ) { Text(stringResource(R.string.common_delete)) }
            }
            Spacer(Modifier.weight(1f))
            TextButton(enabled = !busy, onClick = onDismiss) { Text(stringResource(R.string.common_cancel)) }
            Button(
                onClick = ::submit,
                enabled = !busy,
                modifier = Modifier.height(48.dp),
                shape = RoundedCornerShape(14.dp),
                colors = ButtonDefaults.buttonColors(containerColor = DeepTeal),
            ) { Text(if (busy) stringResource(R.string.relay_ui_saving) else stringResource(R.string.common_save), style = MaterialTheme.typography.titleSmall) }
        },
    ) {
        Text(
            if (entry == null) stringResource(R.string.ledger_add) else stringResource(R.string.ledger_edit_entry),
            style = MaterialTheme.typography.headlineSmall,
        )
        parsedBy?.let { source ->
            val label = when (source) {
                "vision" -> stringResource(R.string.ledger_source_vision)
                "llm" -> stringResource(R.string.ledger_source_llm)
                "rule" -> stringResource(R.string.ledger_source_rule)
                else -> source
            }
            Text(stringResource(R.string.ledger_source_hint, label), color = TextMuted, style = MaterialTheme.typography.bodySmall)
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf("expense", "income").forEach { value ->
                MemoFilterChip(
                    label = stringResource(ledgerKindLabel(value)),
                    selected = kind == value,
                    onClick = {
                        if (!busy) {
                            kind = value
                            category = if (value == "income") defaultIncomeCategory else defaultExpenseCategory
                        }
                    },
                )
            }
        }
        OutlinedTextField(
            value = amount,
            onValueChange = { amount = it },
            label = { Text(stringResource(R.string.ledger_amount)) },
            enabled = !busy,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
            singleLine = true,
            textStyle = MaterialTheme.typography.headlineSmall,
            modifier = Modifier.fillMaxWidth(),
        )
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.Top) {
            OutlinedTextField(
                value = currency,
                onValueChange = { currency = normalizeLedgerCurrency(it) },
                label = { Text(stringResource(R.string.ledger_currency_label), maxLines = 1, overflow = TextOverflow.Ellipsis) },
                enabled = !busy,
                singleLine = true,
                modifier = Modifier.weight(1f),
            )
            OutlinedTextField(
                value = date,
                onValueChange = { date = it },
                label = { Text(stringResource(R.string.ledger_date_label), maxLines = 1, overflow = TextOverflow.Ellipsis) },
                enabled = !busy,
                singleLine = true,
                modifier = Modifier.weight(1.2f),
                trailingIcon = {
                    IconButton(enabled = !busy, onClick = { showDatePicker = true }) {
                        Icon(Icons.Outlined.CalendarMonth, contentDescription = stringResource(R.string.ledger_date_label))
                    }
                },
            )
        }
        DetailField(stringResource(R.string.ledger_category_label)) {
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                categoryChips.forEach { value ->
                    MemoFilterChip(
                        label = value,
                        selected = category == value,
                        onClick = { if (!busy) category = value },
                    )
                }
            }
            OutlinedTextField(
                value = category,
                onValueChange = { category = it },
                enabled = !busy,
                singleLine = true,
                placeholder = { Text(stringResource(R.string.ledger_choose_category)) },
                modifier = Modifier.fillMaxWidth(),
            )
        }
        OutlinedTextField(
            value = account,
            onValueChange = { account = it },
            label = { Text(stringResource(R.string.ledger_account_label)) },
            enabled = !busy,
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
            value = tagsText,
            onValueChange = { tagsText = it },
            label = { Text(stringResource(R.string.ledger_tag_label)) },
            placeholder = { Text(stringResource(R.string.ledger_tag_hint)) },
            enabled = !busy,
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        if (usedTags.isNotEmpty()) {
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                val selectedTags = parseLedgerTags(tagsText)
                usedTags.distinct().forEach { tag ->
                    MemoFilterChip(
                        label = tag,
                        selected = tag in selectedTags,
                        onClick = {
                            if (busy) return@MemoFilterChip
                            val current = parseLedgerTags(tagsText).toMutableList()
                            if (tag in current) current.remove(tag) else current.add(tag)
                            tagsText = formatLedgerTags(current)
                        },
                    )
                }
            }
        }
        OutlinedTextField(
            value = note,
            onValueChange = { note = it },
            label = { Text(stringResource(R.string.ledger_note_label)) },
            enabled = !busy,
            minLines = 2,
            modifier = Modifier.fillMaxWidth(),
        )
        (error ?: serverError)?.let { Text(it.asString(), color = MaterialTheme.colorScheme.error) }
    }
    if (showDatePicker) {
        val datePickerState = rememberDatePickerState(
            initialSelectedDateMillis = ledgerIsoDateToUtcMillis(date),
            yearRange = 1900..2100,
        )
        DatePickerDialog(
            onDismissRequest = { if (!busy) showDatePicker = false },
            confirmButton = {
                TextButton(
                    onClick = {
                        datePickerState.selectedDateMillis?.let { date = ledgerUtcMillisToIsoDate(it) }
                        showDatePicker = false
                    },
                ) { Text(stringResource(android.R.string.ok)) }
            },
            dismissButton = {
                TextButton(onClick = { showDatePicker = false }) { Text(stringResource(R.string.common_cancel)) }
            },
        ) {
            DatePicker(state = datePickerState)
        }
    }
}

/** 按界面语言显示年月，如中文「2026年11月」、英文「November 2026」。 */
private fun formatLedgerMonthTitle(month: String, locale: Locale): String {
    val parsed = YearMonth.parse(month)
    val pattern = DateFormat.getBestDateTimePattern(locale, "yMMMM")
    return parsed.format(DateTimeFormatter.ofPattern(pattern, locale))
}
