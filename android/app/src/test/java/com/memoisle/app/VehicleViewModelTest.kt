package com.memoisle.app

import androidx.lifecycle.viewModelScope
import com.memoisle.app.data.Vehicle
import com.memoisle.app.data.VehicleInput
import com.memoisle.app.data.VehicleMaintenance
import com.memoisle.app.data.VehicleMaintenanceInput
import com.memoisle.app.network.MemoApiClient
import com.memoisle.app.ui.UiText
import com.sun.net.httpserver.HttpServer
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.URI
import java.time.LocalDate
import java.util.concurrent.ConcurrentLinkedQueue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.job
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** 通过临时回环端口验证实际 HTTP 请求与页面状态，不连接真实账号。 */
class VehicleViewModelTest {
    private val server = HttpServer.create(InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0)
    private val replies = ConcurrentLinkedQueue<Pair<Int, String>>()
    private val requests = ConcurrentLinkedQueue<Pair<String, String>>()
    private val viewModel: VehicleViewModel
    private val time = "2026-04-01T00:00:00Z"
    private val car = Vehicle("v1", VehicleInput("A"), null, 1, time, time, null, null, "unknown", null, null)
    private val today = LocalDate.now().toString()

    init {
        server.createContext("/") { exchange ->
            exchange.use {
                val body = it.requestBody.bufferedReader().readText()
                requests.add("${it.requestMethod} ${it.requestURI}" to body)
                val (status, reply) = replies.poll() ?: (500 to "")
                val bytes = reply.toByteArray()
                it.sendResponseHeaders(status, if (bytes.isEmpty()) -1L else bytes.size.toLong())
                if (bytes.isNotEmpty()) it.responseBody.write(bytes)
            }
        }
        server.start()
        val url = URI("http", null, server.address.address.hostAddress, server.address.port, "/", null, null)
        viewModel = VehicleViewModel(MemoApiClient(url.toString()), Dispatchers.Unconfined)
    }

    @After
    fun close() {
        viewModel.reset()
        server.stop(0)
    }

    private fun awaitAction() = runBlocking {
        viewModel.viewModelScope.coroutineContext.job.children.toList().joinAll()
    }

    @Test
    fun conflictRefreshesProfileAndReminderWithoutOverwriting() {
        val current = car.copy(version = 2, nextDueMileage = 200, kmLeft = 200, dueStatus = "soon")
        replies.add(409 to """{"detail":{"code":"version_conflict","current":${current.toJson()}}}""")
        replies.add(200 to "[${current.toJson()}]")
        viewModel.showDialog(VehicleDialog.Edit(car))
        viewModel.save(car, car.profile.copy(name = "B"))
        awaitAction()

        val (path, body) = requests.remove()
        assertEquals("PUT /vehicles/v1?today=$today", path)
        assertEquals(1, JSONObject(body).getInt("expected_version"))
        assertEquals("GET /vehicles?today=$today", requests.remove().first)
        assertEquals(UiText.res(R.string.vehicle_conflict), viewModel.uiState.error)
        assertNull(viewModel.uiState.dialog)
        assertEquals(listOf(current), viewModel.uiState.vehicles)
        assertEquals(1, viewModel.uiState.reminderCount)
        viewModel.reset()
        assertEquals(VehicleUiState(), viewModel.uiState)
    }

    @Test
    fun failedWriteKeepsFormButFailedRefreshAfterSaveClosesIt() {
        val dialog = VehicleDialog.LogService(car)
        val input = VehicleMaintenanceInput(today, 500, "轮胎")
        viewModel.showDialog(dialog)
        replies.add(503 to "{}")
        viewModel.addMaintenance(car.id, input)
        awaitAction()
        assertEquals(dialog, viewModel.uiState.dialog)
        assertNull(viewModel.uiState.message)

        val record = VehicleMaintenance("r1", car.id, input, time)
        replies.add(201 to record.toJson().toString())
        replies.add(503 to "{}")
        viewModel.addMaintenance(car.id, input)
        awaitAction()
        assertNull(viewModel.uiState.dialog)
        assertEquals(UiText.res(R.string.vehicle_saved), viewModel.uiState.message)
        assertEquals(UiText.res(R.string.vehicle_refresh_failed), viewModel.uiState.error)
    }

    @Test
    fun changesReloadMileageAndHistoryAndUseLatestVersionForDeletion() {
        replies.add(201 to car.toJson().toString())
        viewModel.save(null, car.profile)
        awaitAction()
        assertEquals("POST /vehicles?today=$today", requests.remove().first)
        val saved = viewModel.uiState.vehicles.single()
        replies.add(200 to "[${saved.toJson()}]")
        replies.add(200 to "[]")
        viewModel.select(saved)
        awaitAction()
        assertEquals("GET /vehicles?today=$today", requests.remove().first)
        assertEquals("GET /vehicles/v1/maintenance", requests.remove().first)

        val input = VehicleMaintenanceInput(today, 600, "换机油", nextDueMileage = 800)
        val record = VehicleMaintenance("r1", saved.id, input, time)
        val updated = saved.copy(profile = saved.profile.copy(currentMileage = 600), version = 2)
        val soon = updated.copy(nextDueMileage = 800, kmLeft = 200, dueStatus = "soon")
        replies.add(201 to record.toJson().toString())
        replies.add(200 to "[${soon.toJson()}]")
        replies.add(200 to "[${record.toJson()}]")
        viewModel.addMaintenance(saved.id, input)
        awaitAction()
        val (path, body) = requests.remove()
        assertEquals("POST /vehicles/v1/maintenance?today=$today", path)
        assertEquals(input, VehicleMaintenanceInput.fromJson(JSONObject(body)))
        assertEquals(soon, viewModel.uiState.selected)
        assertEquals(listOf(record), viewModel.uiState.records)
        assertEquals(1, viewModel.uiState.reminderCount)
        requests.clear()

        replies.add(204 to "")
        replies.add(200 to "[${updated.toJson()}]")
        replies.add(200 to "[]")
        viewModel.deleteMaintenance(record)
        awaitAction()
        assertEquals("DELETE /vehicles/v1/maintenance/r1", requests.remove().first)
        assertEquals(0, viewModel.uiState.reminderCount)
        assertEquals(emptyList<VehicleMaintenance>(), viewModel.uiState.records)
        requests.clear()

        replies.add(204 to "")
        viewModel.delete(viewModel.uiState.selected!!)
        awaitAction()
        assertEquals("DELETE /vehicles/v1?expected_version=2&today=$today", requests.remove().first)
        assertNull(viewModel.uiState.selected)
        assertEquals(emptyList<Vehicle>(), viewModel.uiState.vehicles)
    }
}
