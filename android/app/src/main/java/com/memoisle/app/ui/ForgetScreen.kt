package com.memoisle.app.ui

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.BitmapFactory
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContract
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.InsertDriveFile
import androidx.compose.material.icons.automirrored.outlined.StickyNote2
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.AttachFile
import androidx.compose.material.icons.outlined.Attachment
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.SaveAlt
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.memoisle.app.ForgetViewModel
import com.memoisle.app.R
import com.memoisle.app.data.ForgetAttachment
import com.memoisle.app.data.ForgetItem
import com.memoisle.app.data.forgetDisplayTitle
import com.memoisle.app.data.forgetSaveName
import com.memoisle.app.data.forgetSaveType
import com.memoisle.app.data.forgetTextLength
import com.memoisle.app.data.forgetUpdatedDate
import com.memoisle.app.data.formatForgetBytes
import com.memoisle.app.data.isForgetImage
import kotlinx.coroutines.delay

private val ForgetKindStyle: MemoKindStyle
    @Composable @ReadOnlyComposable
    get() = MemoKindStyle(
        Icons.AutoMirrored.Outlined.StickyNote2,
        R.string.forget_title,
        DeepTeal,
        TealSoft,
    )

/** 系统「另存为」。文件名和类型按附件设置，非图片用二进制类型。 */
private class CreateForgetDocument : ActivityResultContract<Pair<String, String>, Uri?>() {
    override fun createIntent(context: Context, input: Pair<String, String>): Intent =
        Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType(input.second.ifBlank { "application/octet-stream" })
            .putExtra(Intent.EXTRA_TITLE, input.first)

    override fun parseResult(resultCode: Int, intent: Intent?): Uri? =
        if (resultCode == Activity.RESULT_OK) intent?.data else null
}

/**
 * 在线易忘事项：文字、多张图片和多个文件。不缓存到本地数据库。
 */
@Composable
fun ForgetScreen(
    viewModel: ForgetViewModel,
    onClose: () -> Unit,
    relayAction: @Composable () -> Unit = {},
) {
    val state = viewModel.uiState
    val context = LocalContext.current
    var query by rememberSaveable { mutableStateOf("") }
    var editorOpen by rememberSaveable { mutableStateOf(false) }
    var editingId by rememberSaveable { mutableStateOf<String?>(null) }
    var version by rememberSaveable { mutableIntStateOf(0) }
    var title by rememberSaveable { mutableStateOf("") }
    var content by rememberSaveable { mutableStateOf("") }
    var pinned by rememberSaveable { mutableStateOf(false) }
    var pendingDelete by rememberSaveable { mutableStateOf(false) }
    var pendingAttachmentId by rememberSaveable { mutableStateOf<String?>(null) }
    var pendingSaveId by remember { mutableStateOf<String?>(null) }

    val selected = state.items.find { it.id == editingId }
    val attachments = selected?.attachments.orEmpty()
    val pendingAttachment = attachments.find { it.id == pendingAttachmentId }

    val filePicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        if (uris.isEmpty()) return@rememberLauncherForActivityResult
        viewModel.uploadFiles(editingId, title, content, pinned, uris, context.contentResolver) { saved ->
            editingId = saved.id
            version = saved.version
        }
    }
    val saveLauncher = rememberLauncherForActivityResult(CreateForgetDocument()) { uri ->
        val attachment = attachments.find { it.id == pendingSaveId }
        val itemId = editingId
        pendingSaveId = null
        if (uri == null || attachment == null || itemId == null) return@rememberLauncherForActivityResult
        viewModel.saveAttachment(itemId, attachment.id, attachment.originalName, uri, context.contentResolver)
    }

    LaunchedEffect(query) {
        delay(300)
        viewModel.load(query)
    }
    LaunchedEffect(state.textEpoch) {
        if (state.textEpoch == 0) return@LaunchedEffect
        val current = state.items.find { it.id == editingId } ?: return@LaunchedEffect
        version = current.version
        title = current.title
        content = current.content
        pinned = current.pinned
        viewModel.refreshPreviews(current)
    }
    BackHandler(onBack = onClose)

    fun select(item: ForgetItem) {
        pendingDelete = false
        pendingAttachmentId = null
        editingId = item.id
        version = item.version
        title = item.title
        content = item.content
        pinned = item.pinned
        viewModel.refreshPreviews(item)
        editorOpen = true
    }

    fun startNew() {
        pendingDelete = false
        pendingAttachmentId = null
        editingId = null
        version = 0
        title = ""
        content = ""
        pinned = false
        viewModel.clearPreviews()
    }

    fun saveAttachment(attachment: ForgetAttachment) {
        pendingSaveId = attachment.id
        val launched = runCatching {
            saveLauncher.launch(forgetSaveName(attachment.originalName) to forgetSaveType(attachment))
        }
        if (launched.isFailure) {
            pendingSaveId = null
            viewModel.showError(UiText.res(R.string.relay_ui_no_file_manager))
        }
    }

    Scaffold(
        modifier = Modifier.fillMaxSize(),
        containerColor = WarmMist,
        topBar = {
            MemoTopBar(
                title = stringResource(R.string.forget_title),
                subtitle = stringResource(R.string.forget_online_only),
                navigationIcon = {
                    IconButton(onClick = onClose) {
                        Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = stringResource(R.string.common_back))
                    }
                },
            ) {
                relayAction()
                IconButton(enabled = !state.busy, onClick = { viewModel.load(query) }) {
                    Icon(Icons.Outlined.Refresh, contentDescription = stringResource(R.string.common_refresh))
                }
            }
        },
        floatingActionButton = {
            FloatingActionButton(
                onClick = {
                    if (!state.busy) {
                        startNew()
                        editorOpen = true
                    }
                },
                containerColor = DeepTeal,
                contentColor = OnPrimary,
                shape = RoundedCornerShape(18.dp),
            ) { Icon(Icons.Outlined.Add, contentDescription = stringResource(R.string.forget_new), modifier = Modifier.size(26.dp)) }
        },
    ) { padding ->
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .imePadding(),
            contentPadding = PaddingValues(start = 16.dp, top = 4.dp, end = 16.dp, bottom = 104.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item {
                OutlinedTextField(
                    value = query,
                    onValueChange = { query = it },
                    modifier = Modifier.fillMaxWidth(),
                    singleLine = true,
                    enabled = !state.busy,
                    placeholder = { Text(stringResource(R.string.forget_search)) },
                    leadingIcon = { Icon(Icons.Outlined.Search, contentDescription = null, tint = TextMuted) },
                    trailingIcon = if (query.isNotEmpty()) {
                        {
                            IconButton(onClick = { query = "" }) {
                                Icon(Icons.Outlined.Close, contentDescription = stringResource(R.string.home_clear_search))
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
            state.message?.let { message ->
                item {
                    Text(
                        message.asString(),
                        color = DeepTeal,
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
            }
            state.error?.let { error ->
                item {
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            error.asString(),
                            modifier = Modifier.weight(1f),
                            color = MaterialTheme.colorScheme.error,
                            style = MaterialTheme.typography.bodySmall,
                        )
                        TextButton(enabled = !state.busy, onClick = { viewModel.load(query) }) {
                            Text(stringResource(R.string.ledger_reload))
                        }
                    }
                }
            }
            if (state.loading && state.items.isEmpty()) {
                item {
                    Box(
                        Modifier.fillMaxWidth().padding(vertical = 24.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = DeepTeal)
                    }
                }
            } else if (!state.loading && state.error == null && state.items.isEmpty()) {
                item {
                    EmptyState(
                        icon = Icons.AutoMirrored.Outlined.StickyNote2,
                        title = stringResource(
                            if (query.isBlank()) R.string.forget_empty else R.string.forget_search_empty,
                        ),
                        message = stringResource(R.string.forget_intro),
                    )
                }
            } else {
                items(state.items, key = { it.id }) { item ->
                    ForgetItemRow(item = item, onClick = { if (!state.busy) select(item) })
                }
            }
        }
    }

    if (editorOpen) {
        ForgetEditor(
            editingId = editingId,
            title = title,
            onTitleChange = { title = it },
            content = content,
            onContentChange = { content = it },
            pinned = pinned,
            onPinnedChange = { pinned = it },
            attachments = attachments,
            previews = state.previews,
            previewNotes = state.previewNotes,
            busy = state.busy,
            message = state.message,
            error = state.error,
            onClose = { if (!state.busy) editorOpen = false },
            onSave = {
                viewModel.save(editingId, version, title, content, pinned) { saved ->
                    editingId = saved.id
                    version = saved.version
                    title = saved.title
                    content = saved.content
                    pinned = saved.pinned
                }
            },
            onDelete = if (editingId != null) {
                { pendingDelete = true }
            } else {
                null
            },
            onChooseFiles = { filePicker.launch(arrayOf("*/*")) },
            onSaveAttachment = ::saveAttachment,
            onDeleteAttachment = { pendingAttachmentId = it.id },
        )
    }
    if (pendingDelete && editingId != null) {
        AlertDialog(
            onDismissRequest = { if (!state.busy) pendingDelete = false },
            title = { Text(stringResource(R.string.forget_delete_title)) },
            text = { Text(stringResource(R.string.forget_delete_text)) },
            confirmButton = {
                TextButton(
                    onClick = {
                        val id = editingId ?: return@TextButton
                        viewModel.deleteItem(id, version) {
                            pendingDelete = false
                            startNew()
                            editorOpen = false
                        }
                    },
                    enabled = !state.busy,
                ) { Text(stringResource(R.string.forget_confirm_delete)) }
            },
            dismissButton = {
                TextButton(onClick = { pendingDelete = false }, enabled = !state.busy) { Text(stringResource(R.string.common_cancel)) }
            },
        )
    }
    if (pendingAttachment != null && editingId != null) {
        AlertDialog(
            onDismissRequest = { if (!state.busy) pendingAttachmentId = null },
            title = { Text(stringResource(R.string.forget_delete_attachment_title)) },
            text = { Text(stringResource(R.string.forget_delete_attachment_text, pendingAttachment.originalName)) },
            confirmButton = {
                TextButton(
                    onClick = {
                        val id = editingId ?: return@TextButton
                        viewModel.deleteAttachment(id, pendingAttachment.id)
                        pendingAttachmentId = null
                    },
                    enabled = !state.busy,
                ) { Text(stringResource(R.string.forget_confirm_delete)) }
            },
            dismissButton = {
                TextButton(onClick = { pendingAttachmentId = null }, enabled = !state.busy) { Text(stringResource(R.string.common_cancel)) }
            },
        )
    }
}

@Composable
private fun ForgetItemRow(item: ForgetItem, onClick: () -> Unit) {
    val summary = item.content.trim()
    val updated = forgetUpdatedDate(item.updatedAt)
    Card(
        modifier = Modifier.fillMaxWidth(),
        onClick = onClick,
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = SurfaceWhite),
        border = BorderStroke(1.dp, Border),
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    forgetDisplayTitle(item.title),
                    modifier = Modifier.weight(1f),
                    style = MaterialTheme.typography.titleMedium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (item.pinned) {
                    Spacer(Modifier.width(8.dp))
                    InfoPill(
                        text = stringResource(R.string.forget_pin),
                        color = DeepTeal,
                        background = TealSoft,
                    )
                }
            }
            if (summary.isNotEmpty()) {
                Text(
                    summary,
                    color = TextMuted,
                    style = MaterialTheme.typography.bodyMedium,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (item.attachments.isNotEmpty() || updated.isNotEmpty()) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (item.attachments.isNotEmpty()) {
                        InfoPill(
                            text = pluralStringResource(
                                R.plurals.forget_attachment_count,
                                item.attachments.size,
                                item.attachments.size,
                            ),
                            icon = Icons.Outlined.Attachment,
                        )
                    }
                    if (updated.isNotEmpty()) {
                        Text(
                            stringResource(R.string.forget_updated, updated),
                            color = TextMuted,
                            style = MaterialTheme.typography.bodySmall,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ForgetEditor(
    editingId: String?,
    title: String,
    onTitleChange: (String) -> Unit,
    content: String,
    onContentChange: (String) -> Unit,
    pinned: Boolean,
    onPinnedChange: (Boolean) -> Unit,
    attachments: List<ForgetAttachment>,
    previews: Map<String, ByteArray>,
    previewNotes: Map<String, UiText>,
    busy: Boolean,
    message: UiText?,
    error: UiText?,
    onClose: () -> Unit,
    onSave: () -> Unit,
    onDelete: (() -> Unit)?,
    onChooseFiles: () -> Unit,
    onSaveAttachment: (ForgetAttachment) -> Unit,
    onDeleteAttachment: (ForgetAttachment) -> Unit,
) {
    DetailScreen(
        kind = ForgetKindStyle,
        onClose = onClose,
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
            TextButton(enabled = !busy, onClick = onClose) { Text(stringResource(R.string.common_cancel)) }
            Button(
                onClick = onSave,
                enabled = !busy,
                modifier = Modifier.height(48.dp),
                shape = RoundedCornerShape(14.dp),
                colors = ButtonDefaults.buttonColors(containerColor = DeepTeal),
            ) {
                Text(
                    when {
                        busy -> stringResource(R.string.relay_ui_saving)
                        editingId == null -> stringResource(R.string.forget_record)
                        else -> stringResource(R.string.forget_save_text)
                    },
                    style = MaterialTheme.typography.titleSmall,
                )
            }
        },
    ) {
        Text(
            if (editingId == null) stringResource(R.string.forget_new_item) else stringResource(R.string.common_edit),
            style = MaterialTheme.typography.headlineSmall,
        )
        OutlinedTextField(
            value = title,
            onValueChange = onTitleChange,
            modifier = Modifier.fillMaxWidth(),
            enabled = !busy,
            singleLine = true,
            label = { Text(stringResource(R.string.forget_title_counter, forgetTextLength(title.trim()))) },
        )
        OutlinedTextField(
            value = content,
            onValueChange = onContentChange,
            modifier = Modifier.fillMaxWidth(),
            enabled = !busy,
            minLines = 6,
            label = { Text(stringResource(R.string.forget_content_counter, forgetTextLength(content.trim()))) },
        )
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                stringResource(R.string.forget_pin),
                modifier = Modifier.weight(1f),
                style = MaterialTheme.typography.bodyLarge,
            )
            Switch(
                checked = pinned,
                onCheckedChange = onPinnedChange,
                enabled = !busy,
                colors = SwitchDefaults.colors(checkedTrackColor = DeepTeal, checkedThumbColor = OnPrimary),
            )
        }
        DetailField(stringResource(R.string.forget_attachments)) {
            OutlinedButton(
                onClick = onChooseFiles,
                enabled = !busy,
                shape = RoundedCornerShape(12.dp),
            ) {
                Icon(Icons.Outlined.AttachFile, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Text(stringResource(R.string.forget_choose_files))
            }
            Text(
                stringResource(R.string.forget_files_hint),
                color = TextMuted,
                style = MaterialTheme.typography.bodySmall,
            )
            attachments.forEach { attachment ->
                AttachmentRow(
                    attachment = attachment,
                    preview = previews[attachment.id],
                    note = previewNotes[attachment.id]?.asString(),
                    enabled = !busy,
                    onSave = { onSaveAttachment(attachment) },
                    onDelete = { onDeleteAttachment(attachment) },
                )
            }
        }
        message?.let {
            Text(it.asString(), color = DeepTeal, style = MaterialTheme.typography.bodySmall)
        }
        error?.let {
            Text(it.asString(), color = MaterialTheme.colorScheme.error)
        }
    }
}

@Composable
private fun AttachmentRow(
    attachment: ForgetAttachment,
    preview: ByteArray?,
    note: String?,
    enabled: Boolean,
    onSave: () -> Unit,
    onDelete: () -> Unit,
) {
    val image = remember(preview) { preview?.let(::decodeForgetPreview) }
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(14.dp),
        colors = CardDefaults.cardColors(containerColor = SurfaceWhite),
        border = BorderStroke(1.dp, Border),
    ) {
        Row(
            modifier = Modifier.padding(10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(56.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(SurfaceSubtle),
                contentAlignment = Alignment.Center,
            ) {
                when {
                    image != null -> Image(
                        bitmap = image,
                        contentDescription = attachment.originalName,
                        modifier = Modifier.fillMaxSize(),
                        contentScale = ContentScale.Crop,
                    )
                    isForgetImage(attachment) -> Icon(
                        Icons.Outlined.Image,
                        contentDescription = null,
                        tint = TextMuted,
                        modifier = Modifier.size(24.dp),
                    )
                    else -> Icon(
                        Icons.AutoMirrored.Outlined.InsertDriveFile,
                        contentDescription = null,
                        tint = TextMuted,
                        modifier = Modifier.size(24.dp),
                    )
                }
            }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    attachment.originalName.ifBlank { "file" },
                    style = MaterialTheme.typography.bodyMedium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    stringResource(
                        R.string.forget_attachment_meta,
                        stringResource(if (isForgetImage(attachment)) R.string.kind_image else R.string.forget_kind_file),
                        formatForgetBytes(attachment.size),
                    ),
                    color = TextMuted,
                    style = MaterialTheme.typography.bodySmall,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (note != null) {
                    Text(
                        note,
                        color = TextMuted,
                        style = MaterialTheme.typography.bodySmall,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            IconButton(onClick = onSave, enabled = enabled) {
                Icon(Icons.Outlined.SaveAlt, contentDescription = stringResource(R.string.forget_save_as))
            }
            IconButton(onClick = onDelete, enabled = enabled) {
                Icon(Icons.Outlined.Delete, contentDescription = stringResource(R.string.common_delete), tint = if (enabled) DangerRed else TextMuted)
            }
        }
    }
}

private fun decodeForgetPreview(bytes: ByteArray): ImageBitmap? = runCatching {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return@runCatching null
    var sample = 1
    while (bounds.outWidth / sample > 720 || bounds.outHeight / sample > 720) sample *= 2
    val options = BitmapFactory.Options().apply { inSampleSize = sample }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)?.asImageBitmap()
}.getOrNull()
