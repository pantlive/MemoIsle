package com.memoisle.app

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.memoisle.app.data.Vehicle
import com.memoisle.app.data.VehicleInput
import com.memoisle.app.data.VehicleMaintenance
import com.memoisle.app.data.VehicleMaintenanceInput
import com.memoisle.app.data.maintenanceInputError
import com.memoisle.app.data.sortVehicles
import com.memoisle.app.data.vehicleReminderCount
import com.memoisle.app.data.vehicleTextError
import com.memoisle.app.network.ApiException
import com.memoisle.app.network.MemoApiClient
import com.memoisle.app.ui.UiText
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** 编辑和删除始终使用打开弹窗时的版本，避免用新版本号提交旧内容。 */
sealed interface VehicleDialog {
    data class Edit(val vehicle: Vehicle?) : VehicleDialog
    data class Delete(val vehicle: Vehicle) : VehicleDialog
    data class LogService(val vehicle: Vehicle) : VehicleDialog
    data class DeleteRecord(val record: VehicleMaintenance) : VehicleDialog
}

data class VehicleUiState(
    val vehicles: List<Vehicle> = emptyList(),
    val selectedId: String? = null,
    val records: List<VehicleMaintenance> = emptyList(),
    val loading: Boolean = false,
    val busy: Boolean = false,
    val dialog: VehicleDialog? = null,
    val error: UiText? = null,
    val message: UiText? = null,
) {
    val reminderCount get() = vehicleReminderCount(vehicles)
    val selected get() = vehicles.find { it.id == selectedId }
}

/** 车辆与保养历史只在线读写，退出登录即清空。 */
class VehicleViewModel(
    private val api: MemoApiClient,
    private val mainDispatcher: CoroutineDispatcher = Dispatchers.Main.immediate,
) : ViewModel() {
    var uiState by mutableStateOf(VehicleUiState())
        private set
    private var job: Job? = null

    fun reset() {
        job?.cancel()
        uiState = VehicleUiState()
    }

    fun showDialog(dialog: VehicleDialog?) {
        if (!uiState.busy) uiState = uiState.copy(dialog = dialog, error = null, message = null)
    }

    fun select(vehicle: Vehicle?) {
        if (uiState.busy) return
        job?.cancel()
        uiState = uiState.copy(
            selectedId = vehicle?.id, records = emptyList(), loading = false, error = null, message = null,
        )
        if (vehicle != null) load()
    }

    fun load() {
        if (uiState.busy || uiState.loading || uiState.dialog != null) return
        runAction(writing = false) { refresh() }
    }

    private suspend fun refresh() {
        val vehicles = withContext(Dispatchers.IO) { sortVehicles(api.listVehicles()) }
        val id = uiState.selectedId?.takeIf { id -> vehicles.any { it.id == id } }
        uiState = uiState.copy(
            vehicles = vehicles, selectedId = id, records = if (id == null) emptyList() else uiState.records,
        )
        if (id != null) {
            val records = withContext(Dispatchers.IO) { api.listMaintenance(id) }
            uiState = uiState.copy(records = records)
        }
    }

    fun save(vehicle: Vehicle?, input: VehicleInput) {
        vehicleTextError(input)?.let {
            uiState = uiState.copy(error = it)
            return
        }
        runAction {
            val saved = withContext(Dispatchers.IO) {
                if (vehicle == null) api.createVehicle(input)
                else api.updateVehicle(vehicle.id, input, vehicle.version)
            }
            val vehicles = uiState.vehicles.filterNot { it.id == saved.id } + saved
            uiState = uiState.copy(vehicles = sortVehicles(vehicles))
            finishWrite()
        }
    }

    fun delete(vehicle: Vehicle) {
        runAction {
            withContext(Dispatchers.IO) { api.deleteVehicle(vehicle.id, vehicle.version) }
            uiState = uiState.copy(
                vehicles = uiState.vehicles.filterNot { it.id == vehicle.id },
                selectedId = null, records = emptyList(),
            )
            finishWrite(deleted = true)
        }
    }

    fun addMaintenance(vehicleId: String, input: VehicleMaintenanceInput) {
        maintenanceInputError(input)?.let {
            uiState = uiState.copy(error = it)
            return
        }
        runAction {
            withContext(Dispatchers.IO) { api.addMaintenance(vehicleId, input) }
            finishWrite()
            // 写入已成功，先关弹窗再刷新，避免刷新失败后重复提交。
            refresh()
        }
    }

    fun deleteMaintenance(record: VehicleMaintenance) {
        runAction {
            withContext(Dispatchers.IO) { api.deleteMaintenance(record.vehicleId, record.id) }
            uiState = uiState.copy(records = uiState.records.filterNot { it.id == record.id })
            finishWrite(deleted = true)
            // 删掉最近一次保养会改变下次到期时间和里程。
            refresh()
        }
    }

    private fun finishWrite(deleted: Boolean = false) {
        uiState = uiState.copy(
            dialog = null,
            message = UiText.res(if (deleted) R.string.vehicle_deleted else R.string.vehicle_saved),
        )
    }

    private suspend fun syncAfterConflict() {
        uiState = uiState.copy(dialog = null, error = UiText.res(R.string.vehicle_conflict))
        try {
            refresh()
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            // 冲突和刷新失败都要明确提示，不能让用户误以为已拿到最新版本。
            currentCoroutineContext().ensureActive()
            uiState = uiState.copy(error = UiText.res(R.string.vehicle_conflict_refresh_failed))
        }
    }

    private fun runAction(writing: Boolean = true, block: suspend () -> Unit) {
        if (uiState.busy || uiState.loading) return
        uiState = uiState.copy(busy = writing, loading = !writing, error = null, message = null)
        job = viewModelScope.launch(mainDispatcher) {
            try {
                block()
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                ensureActive()
                when {
                    error is ApiException && error.statusCode == 409 -> syncAfterConflict()
                    uiState.message != null -> uiState = uiState.copy(error = UiText.res(R.string.vehicle_refresh_failed))
                    else -> uiState = uiState.copy(error = describe(error))
                }
            } finally {
                // 已取消的请求不能覆盖登出后的空状态或新账号的加载状态。
                if (isActive) uiState = uiState.copy(busy = false, loading = false)
            }
        }
    }

    private fun describe(error: Exception): UiText = when (error) {
        is ApiException -> error.detailMessage?.let(UiText::plain)
            ?: UiText.res(R.string.error_operation_failed_retry, error.statusCode)
        is IOException -> UiText.res(R.string.vehicle_offline)
        else -> UiText.res(R.string.error_operation_failed_later)
    }

    companion object {
        fun factory(api: MemoApiClient): ViewModelProvider.Factory = object : ViewModelProvider.Factory {
            @Suppress("UNCHECKED_CAST")
            override fun <T : ViewModel> create(modelClass: Class<T>): T = VehicleViewModel(api) as T
        }
    }
}
