package com.memoisle.app.data

import org.json.JSONException
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class VehicleTest {
    private val time = "2026-05-02T01:00:00Z"
    private val car = Vehicle(
        "v1", VehicleInput("A"), null, 2, time, time, null, null, "unknown", null, null,
    )
    private val service = VehicleMaintenanceInput("2026-05-02", 0, "换机油")

    @Test
    fun vehicleJsonPreservesNullAndZero() {
        val json = car.toJson()
        for (key in listOf("plate", "interval_days", "interval_km", "mileage_updated_on",
            "next_due_on", "next_due_mileage", "days_left", "km_left")) {
            assertTrue(json.has(key) && json.isNull(key))
        }
        assertEquals(0, json.getInt("current_mileage"))
        assertEquals(car, Vehicle.fromJson(JSONObject(json.toString())))
        val full = car.copy(
            profile = VehicleInput("B", "TEST", 400, 30, 500),
            mileageUpdatedOn = "2026-05-02", nextDueOn = "2026-06-01",
            nextDueMileage = 399, dueStatus = "overdue", daysLeft = 0, kmLeft = -1,
        )
        assertEquals(full, Vehicle.fromJson(full.toJson()))
        assertEquals(full.profile, VehicleInput.fromJson(full.profile.toJson()))
        // 缺键不是明确清空，不能当作正常档案继续编辑。
        json.remove("plate")
        assertThrows(JSONException::class.java) { Vehicle.fromJson(json) }
    }

    @Test
    fun maintenanceJsonPreservesOptionalValuesAndLongCost() {
        val record = VehicleMaintenance("r1", car.id, service, time)
        val json = record.toJson()
        for (key in listOf("note", "cost_cents", "next_due_on", "next_due_mileage")) {
            assertTrue(json.has(key) && json.isNull(key))
        }
        assertEquals(record, VehicleMaintenance.fromJson(json))
        val full = service.copy(costCents = 100_000_000_000L, note = "备注",
            nextDueOn = "2026-06-02", nextDueMileage = 0)
        assertEquals(full, VehicleMaintenanceInput.fromJson(JSONObject(full.toJson().toString())))
        assertEquals(record.copy(service = full), VehicleMaintenance.fromJson(record.copy(service = full).toJson()))
    }

    @Test
    fun remindersAndOrderingMatchWeb() {
        val soon = car.copy(id = "b", dueStatus = "soon", nextDueOn = "2026-06-01")
        val vehicles = listOf(
            car, car.copy(id = "ok", dueStatus = "ok"),
            soon.copy(id = "later", nextDueOn = "2026-06-02"),
            soon.copy(id = "noDate", nextDueOn = null),
            soon.copy(id = "other", profile = VehicleInput("B")),
            soon, soon.copy(id = "a"), car.copy(id = "late", dueStatus = "overdue"),
        )
        assertEquals(6, vehicleReminderCount(vehicles))
        assertEquals(0, vehicleReminderCount(emptyList()))
        assertEquals(listOf("late", "a", "b", "other", "later", "noDate", "ok", "v1"),
            sortVehicles(vehicles).map { it.id })
    }

    @Test
    fun vehicleLimitsCountUnicodeCodePoints() {
        val max = VehicleInput("🚗".repeat(40), "A".repeat(20), 10_000_000, 3650, 1_000_000)
        assertNull(vehicleTextError(max))
        assertNull(vehicleTextError(car.profile))
        for (bad in listOf(
            max.copy(name = " "), max.copy(name = max.name + "a"), max.copy(plate = "B".repeat(21)),
            max.copy(currentMileage = -1), max.copy(currentMileage = 10_000_001),
            max.copy(intervalDays = 0), max.copy(intervalDays = 3651),
            max.copy(intervalKm = -1), max.copy(intervalKm = 1_000_001),
        )) assertNotNull(vehicleTextError(bad))
    }

    @Test
    fun serviceLimitsAndStrictCalendarDates() {
        val max = VehicleMaintenanceInput("1900-01-01", 10_000_000, "a".repeat(200),
            100_000_000_000L, "b".repeat(500), "2100-12-31", 10_000_000)
        assertNull(maintenanceInputError(max))
        assertNull(maintenanceInputError(service.copy(servicedOn = "2024-02-29", costCents = 0)))
        for (bad in listOf(
            max.copy(items = " "), max.copy(items = max.items + "a"), max.copy(note = "a".repeat(501)),
            max.copy(mileage = -1), max.copy(mileage = 10_000_001), max.copy(nextDueMileage = -1),
            max.copy(nextDueMileage = 10_000_001), max.copy(costCents = -1),
            max.copy(costCents = 100_000_000_001L), max.copy(servicedOn = "1899-12-31"),
            max.copy(servicedOn = "2025-02-29"), max.copy(servicedOn = "2026-1-2"),
            max.copy(nextDueOn = "2101-01-01"), max.copy(nextDueOn = "2026-02-30"),
        )) assertNotNull(maintenanceInputError(bad))
    }

    @Test
    fun costUsesExactCents() {
        assertEquals(1L, vehicleCostCents(".01"))
        assertEquals(123450L, vehicleCostCents(" 1,234.5 "))
        assertEquals("1.20", vehicleCostYuan(120))
        assertEquals("32", vehicleCostYuan(3200))
        for (cents in listOf(0L, 1L, 29L, 100L, 100_000_000_000L)) {
            assertEquals(cents, vehicleCostCents(vehicleCostYuan(cents)))
        }
        for (bad in listOf("", "-1", "1.001", "1e3", "1.", "1,5", "1,,234", "1000000000.01")) {
            assertNull(vehicleCostCents(bad))
        }
    }
}
