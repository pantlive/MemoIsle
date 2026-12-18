package com.memoisle.app.ui

import androidx.activity.compose.BackHandler
import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.memoisle.app.R
import com.memoisle.app.VehicleDialog
import com.memoisle.app.VehicleViewModel
import com.memoisle.app.data.Vehicle
import com.memoisle.app.data.VehicleInput
import com.memoisle.app.data.VehicleMaintenance
import com.memoisle.app.data.VehicleMaintenanceInput
import com.memoisle.app.data.vehicleCostCents
import com.memoisle.app.data.vehicleCostYuan
import java.time.LocalDate
import kotlin.math.abs

@Composable
fun VehicleScreen(
    viewModel: VehicleViewModel,
    onClose: () -> Unit,
    relayAction: @Composable () -> Unit = {},
) {
    val state = viewModel.uiState
    val selected = state.selected
    val enabled = !state.busy && !state.loading
    val back = {
        if (selected == null) onClose() else viewModel.select(null)
    }
    BackHandler(onBack = back)
    LaunchedEffect(Unit) { viewModel.load() }

    Scaffold(
        containerColor = WarmMist,
        topBar = {
            MemoTopBar(
                title = stringResource(R.string.vehicle_title),
                subtitle = selected?.profile?.name ?: stringResource(R.string.vehicle_online_only),
                navigationIcon = {
                    IconButton(onClick = back) {
                        Icon(Icons.AutoMirrored.Outlined.ArrowBack, stringResource(R.string.common_back))
                    }
                },
            ) {
                relayAction()
                IconButton(onClick = viewModel::load, enabled = enabled) {
                    Icon(Icons.Outlined.Refresh, stringResource(R.string.common_refresh))
                }
            }
        },
    ) { padding ->
        Column(Modifier.fillMaxSize().padding(padding)) {
            if (!enabled) LinearProgressIndicator(Modifier.fillMaxWidth())
            if (state.dialog == null) {
                state.message?.let { Text(it.asString(), Modifier.padding(horizontal = 16.dp), color = DeepTeal) }
                state.error?.let { Text(it.asString(), Modifier.padding(horizontal = 16.dp), color = DangerRed) }
            }
            // 列表和详情分别从顶部开始，避免沿用另一辆车的滚动位置。
            key(state.selectedId) {
                LazyColumn(
                    contentPadding = PaddingValues(16.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    if (selected == null) {
                        item {
                            Button(
                                onClick = { viewModel.showDialog(VehicleDialog.Edit(null)) },
                                enabled = enabled,
                            ) {
                                Icon(Icons.Outlined.Add, null)
                                Text(stringResource(R.string.vehicle_new))
                            }
                        }
                        if (state.vehicles.isEmpty() && enabled && state.error == null) {
                            item { Text(stringResource(R.string.vehicle_empty), color = TextMuted) }
                        }
                        items(state.vehicles, key = { it.id }) { vehicle ->
                            VehicleCard(vehicle, enabled, viewModel, onHistory = { viewModel.select(vehicle) })
                        }
                    } else {
                        item { VehicleCard(selected, enabled, viewModel) }
                        item { Text(stringResource(R.string.vehicle_history), style = MaterialTheme.typography.titleMedium) }
                        if (state.records.isEmpty() && enabled && state.error == null) {
                            item { Text(stringResource(R.string.vehicle_history_empty), color = TextMuted) }
                        }
                        items(state.records, key = { it.id }) { record ->
                            ServiceCard(record, enabled) { viewModel.showDialog(VehicleDialog.DeleteRecord(record)) }
                        }
                    }
                }
            }
        }
    }

    when (val dialog = state.dialog) {
        is VehicleDialog.Edit -> VehicleEditor(dialog.vehicle, viewModel)
        is VehicleDialog.LogService -> ServiceEditor(dialog.vehicle, viewModel)
        is VehicleDialog.Delete -> DeleteConfirmation(
            R.string.vehicle_delete,
            stringResource(R.string.vehicle_confirm_delete, dialog.vehicle.profile.name),
            viewModel,
        ) { viewModel.delete(dialog.vehicle) }
        is VehicleDialog.DeleteRecord -> DeleteConfirmation(
            R.string.vehicle_delete_record,
            stringResource(
                R.string.vehicle_confirm_record, dialog.record.service.servicedOn, dialog.record.service.items,
            ),
            viewModel,
        ) { viewModel.deleteMaintenance(dialog.record) }
        null -> Unit
    }
}

@Composable
private fun VehicleCard(
    vehicle: Vehicle,
    enabled: Boolean,
    viewModel: VehicleViewModel,
    onHistory: (() -> Unit)? = null,
) {
    Card(colors = CardDefaults.cardColors(containerColor = SurfaceWhite)) {
        Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(vehicle.profile.name, style = MaterialTheme.typography.titleMedium)
                    vehicle.profile.plate?.let { Text(it, color = TextMuted) }
                }
                VehicleStatus(vehicle.dueStatus)
                IconButton(onClick = { viewModel.showDialog(VehicleDialog.Edit(vehicle)) }, enabled = enabled) {
                    Icon(Icons.Outlined.Edit, stringResource(R.string.vehicle_edit))
                }
            }
            Text(stringResource(R.string.vehicle_reading, vehicle.profile.currentMileage), color = TextMuted)
            NextService(vehicle.nextDueOn, vehicle.nextDueMileage)
            // 剩余值由服务端给出，负数显示为超出的天数或公里数。
            val days = vehicle.daysLeft?.let {
                val label = if (it < 0) R.plurals.vehicle_days_over else R.plurals.vehicle_days_left
                pluralStringResource(label, abs(it), abs(it))
            }
            val km = vehicle.kmLeft?.let {
                stringResource(if (it < 0) R.string.vehicle_km_over else R.string.vehicle_km_left, abs(it))
            }
            if (days != null || km != null) {
                Text(listOfNotNull(days, km).joinToString(" · "), color = TextMuted)
            }
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                if (onHistory != null) {
                    TextButton(onClick = onHistory, enabled = enabled, modifier = Modifier.weight(1f)) {
                        Text(stringResource(R.string.vehicle_history))
                    }
                }
                Button(
                    onClick = { viewModel.showDialog(VehicleDialog.LogService(vehicle)) },
                    enabled = enabled,
                    modifier = Modifier.weight(1f),
                ) { Text(stringResource(R.string.vehicle_record)) }
            }
        }
    }
}

@Composable
private fun VehicleStatus(status: String) {
    val (label, background, foreground) = when (status) {
        "overdue" -> Triple(R.string.vehicle_overdue, DangerSoft, DangerRed)
        "soon" -> Triple(R.string.vehicle_soon, WarmAmberSoft, WarmAmberText)
        "ok" -> Triple(R.string.vehicle_ok, TealSoft, DeepTealHover)
        else -> Triple(R.string.vehicle_unknown, WarmMist, TextMuted)
    }
    Surface(shape = RoundedCornerShape(10.dp), color = background, contentColor = foreground) {
        Text(stringResource(label), Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
            style = MaterialTheme.typography.labelLarge)
    }
}

@Composable
private fun NextService(date: String?, mileage: Int?) {
    val km = mileage?.let { stringResource(R.string.vehicle_km, it) }
    if (date != null || km != null) {
        Text(stringResource(R.string.vehicle_next, listOfNotNull(date, km).joinToString(" · ")))
    }
}

@Composable
private fun ServiceCard(record: VehicleMaintenance, enabled: Boolean, onDelete: () -> Unit) {
    val service = record.service
    Card(colors = CardDefaults.cardColors(containerColor = SurfaceWhite)) {
        Row(Modifier.fillMaxWidth().padding(12.dp)) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(service.items, style = MaterialTheme.typography.titleMedium)
                val cost = service.costCents?.let { stringResource(R.string.vehicle_yuan, vehicleCostYuan(it)) }
                val km = stringResource(R.string.vehicle_km, service.mileage)
                Text(listOfNotNull(service.servicedOn, km, cost).joinToString(" · "), color = TextMuted)
                service.note?.let { Text(it) }
                NextService(service.nextDueOn, service.nextDueMileage)
            }
            IconButton(onClick = onDelete, enabled = enabled) {
                Icon(Icons.Outlined.DeleteOutline, stringResource(R.string.vehicle_delete_record), tint = DangerRed)
            }
        }
    }
}

@Composable
private fun VehicleEditor(vehicle: Vehicle?, viewModel: VehicleViewModel) {
    val profile = vehicle?.profile
    var name by rememberSaveable { mutableStateOf(profile?.name.orEmpty()) }
    var plate by rememberSaveable { mutableStateOf(profile?.plate.orEmpty()) }
    var mileage by rememberSaveable { mutableStateOf((profile?.currentMileage ?: 0).toString()) }
    var days by rememberSaveable { mutableStateOf(profile?.intervalDays?.toString().orEmpty()) }
    var km by rememberSaveable { mutableStateOf(profile?.intervalKm?.toString().orEmpty()) }

    VehicleForm(
        title = if (vehicle == null) R.string.vehicle_new else R.string.vehicle_edit,
        viewModel = viewModel,
        onSave = {
            val input = VehicleInput(
                name.trim(), plate.trim().ifEmpty { null }, mileage.trim().toIntOrNull() ?: -1,
                days.optionalNumber(), km.optionalNumber(),
            )
            viewModel.save(vehicle, input)
        },
    ) { enabled ->
        VehicleField(enabled, R.string.vehicle_name, name) { name = it }
        VehicleField(enabled, R.string.vehicle_plate, plate) { plate = it }
        VehicleField(enabled, R.string.vehicle_current, mileage, KeyboardType.Number) { mileage = it }
        VehicleField(enabled, R.string.vehicle_days, days, KeyboardType.Number) { days = it }
        VehicleField(enabled, R.string.vehicle_distance, km, KeyboardType.Number) { km = it }
        if (vehicle != null) {
            TextButton(
                enabled = enabled,
                onClick = { viewModel.showDialog(VehicleDialog.Delete(vehicle)) },
            ) { Text(stringResource(R.string.vehicle_delete), color = DangerRed) }
        }
    }
}

// 空白才表示不设置，格式错误和数字溢出必须由范围校验拦下。
private fun String.optionalNumber(): Int? = if (isBlank()) null else trim().toIntOrNull() ?: -1

@Composable
private fun ServiceEditor(vehicle: Vehicle, viewModel: VehicleViewModel) {
    var date by rememberSaveable { mutableStateOf(LocalDate.now().toString()) }
    var mileage by rememberSaveable { mutableStateOf(vehicle.profile.currentMileage.toString()) }
    var items by rememberSaveable { mutableStateOf("") }
    var cost by rememberSaveable { mutableStateOf("") }
    var note by rememberSaveable { mutableStateOf("") }
    var nextDate by rememberSaveable { mutableStateOf("") }
    var nextMileage by rememberSaveable { mutableStateOf("") }

    VehicleForm(
        title = R.string.vehicle_record,
        viewModel = viewModel,
        onSave = {
            val input = VehicleMaintenanceInput(
                servicedOn = date.trim(),
                mileage = mileage.trim().toIntOrNull() ?: -1,
                items = items.trim(),
                costCents = if (cost.isBlank()) null else vehicleCostCents(cost) ?: -1L,
                note = note.trim().ifEmpty { null },
                nextDueOn = nextDate.trim().ifEmpty { null },
                nextDueMileage = nextMileage.optionalNumber(),
            )
            viewModel.addMaintenance(vehicle.id, input)
        },
    ) { enabled ->
        Text(vehicle.profile.name, style = MaterialTheme.typography.titleMedium)
        VehicleField(enabled, R.string.vehicle_service_date, date) { date = it }
        VehicleField(enabled, R.string.vehicle_mileage, mileage, KeyboardType.Number) { mileage = it }
        VehicleField(enabled, R.string.vehicle_items, items, multiline = true) { items = it }
        VehicleField(enabled, R.string.vehicle_cost, cost, KeyboardType.Decimal) { cost = it }
        VehicleField(enabled, R.string.vehicle_note, note, multiline = true) { note = it }
        Text(stringResource(R.string.vehicle_override), color = TextMuted, style = MaterialTheme.typography.bodySmall)
        VehicleField(enabled, R.string.vehicle_next_date, nextDate) { nextDate = it }
        VehicleField(enabled, R.string.vehicle_next_mileage, nextMileage, KeyboardType.Number) { nextMileage = it }
    }
}

@Composable
private fun VehicleField(
    enabled: Boolean,
    @StringRes label: Int,
    value: String,
    keyboard: KeyboardType = KeyboardType.Text,
    multiline: Boolean = false,
    onChange: (String) -> Unit,
) {
    OutlinedTextField(
        value = value,
        onValueChange = onChange,
        enabled = enabled,
        label = { Text(stringResource(label)) },
        keyboardOptions = KeyboardOptions(keyboardType = keyboard),
        singleLine = !multiline,
        modifier = Modifier.fillMaxWidth(),
    )
}

@Composable
private fun VehicleForm(
    @StringRes title: Int,
    viewModel: VehicleViewModel,
    onSave: () -> Unit,
    deleting: Boolean = false,
    fields: @Composable (Boolean) -> Unit,
) {
    val state = viewModel.uiState
    val dismiss = { viewModel.showDialog(null) }
    AlertDialog(
        onDismissRequest = dismiss,
        title = { Text(stringResource(title)) },
        text = {
            Column {
                state.error?.let { Text(it.asString(), color = DangerRed) }
                if (state.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
                Column(
                    Modifier.verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) { fields(!state.busy) }
            }
        },
        confirmButton = {
            TextButton(onClick = onSave, enabled = !state.busy) {
                if (deleting) Text(stringResource(R.string.common_delete), color = DangerRed)
                else Text(stringResource(R.string.common_save))
            }
        },
        dismissButton = {
            TextButton(onClick = dismiss, enabled = !state.busy) { Text(stringResource(R.string.common_cancel)) }
        },
    )
}

@Composable
private fun DeleteConfirmation(
    @StringRes title: Int,
    message: String,
    viewModel: VehicleViewModel,
    onConfirm: () -> Unit,
) {
    VehicleForm(title, viewModel, onConfirm, deleting = true) { Text(message) }
}
