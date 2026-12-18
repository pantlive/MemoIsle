package com.memoisle.app.data

import com.memoisle.app.R
import com.memoisle.app.ui.UiText
import java.text.Collator
import java.time.LocalDate
import java.util.Locale
import org.json.JSONObject

private const val MAX_MILEAGE = 10_000_000
private const val MAX_COST_CENTS = 100_000_000_000L

// 服务端返回完整档案。显式 null 表示未设置，缺键则交给 get 报错，避免误清空已有值。
private fun JSONObject.nullableText(key: String) = if (get(key) === JSONObject.NULL) null else getString(key)
private fun JSONObject.nullableInt(key: String) = if (get(key) === JSONObject.NULL) null else getInt(key)

data class VehicleInput(
    val name: String,
    val plate: String? = null,
    val currentMileage: Int = 0,
    val intervalDays: Int? = null,
    val intervalKm: Int? = null,
) {
    fun toJson(): JSONObject = JSONObject()
        .put("name", name)
        .put("plate", plate ?: JSONObject.NULL)
        .put("current_mileage", currentMileage)
        .put("interval_days", intervalDays ?: JSONObject.NULL)
        .put("interval_km", intervalKm ?: JSONObject.NULL)

    companion object {
        fun fromJson(json: JSONObject) = VehicleInput(
            name = json.getString("name"),
            plate = json.nullableText("plate"),
            currentMileage = json.getInt("current_mileage"),
            intervalDays = json.nullableInt("interval_days"),
            intervalKm = json.nullableInt("interval_km"),
        )
    }
}

/** 复用可编辑字段，版本和提醒只从服务端读取。 */
data class Vehicle(
    val id: String,
    val profile: VehicleInput,
    val mileageUpdatedOn: String?,
    val version: Int,
    val createdAt: String,
    val updatedAt: String,
    val nextDueOn: String?,
    val nextDueMileage: Int?,
    val dueStatus: String,
    val daysLeft: Int?,
    val kmLeft: Int?,
) {
    fun toJson(): JSONObject = profile.toJson()
        .put("id", id)
        .put("mileage_updated_on", mileageUpdatedOn ?: JSONObject.NULL)
        .put("version", version)
        .put("created_at", createdAt)
        .put("updated_at", updatedAt)
        .put("next_due_on", nextDueOn ?: JSONObject.NULL)
        .put("next_due_mileage", nextDueMileage ?: JSONObject.NULL)
        .put("due_status", dueStatus)
        .put("days_left", daysLeft ?: JSONObject.NULL)
        .put("km_left", kmLeft ?: JSONObject.NULL)

    companion object {
        fun fromJson(json: JSONObject) = Vehicle(
            id = json.getString("id"),
            profile = VehicleInput.fromJson(json),
            mileageUpdatedOn = json.nullableText("mileage_updated_on"),
            version = json.getInt("version"),
            createdAt = json.getString("created_at"),
            updatedAt = json.getString("updated_at"),
            nextDueOn = json.nullableText("next_due_on"),
            nextDueMileage = json.nullableInt("next_due_mileage"),
            dueStatus = json.getString("due_status"),
            daysLeft = json.nullableInt("days_left"),
            kmLeft = json.nullableInt("km_left"),
        )
    }
}

data class VehicleMaintenanceInput(
    val servicedOn: String,
    val mileage: Int,
    val items: String,
    val costCents: Long? = null,
    val note: String? = null,
    val nextDueOn: String? = null,
    val nextDueMileage: Int? = null,
) {
    fun toJson(): JSONObject = JSONObject()
        .put("serviced_on", servicedOn)
        .put("mileage", mileage)
        .put("items", items)
        .put("cost_cents", costCents ?: JSONObject.NULL)
        .put("note", note ?: JSONObject.NULL)
        .put("next_due_on", nextDueOn ?: JSONObject.NULL)
        .put("next_due_mileage", nextDueMileage ?: JSONObject.NULL)

    companion object {
        fun fromJson(json: JSONObject) = VehicleMaintenanceInput(
            servicedOn = json.getString("serviced_on"),
            mileage = json.getInt("mileage"),
            items = json.getString("items"),
            costCents = if (json.get("cost_cents") === JSONObject.NULL) null else json.getLong("cost_cents"),
            note = json.nullableText("note"),
            nextDueOn = json.nullableText("next_due_on"),
            nextDueMileage = json.nullableInt("next_due_mileage"),
        )
    }
}

data class VehicleMaintenance(
    val id: String,
    val vehicleId: String,
    val service: VehicleMaintenanceInput,
    val createdAt: String,
) {
    fun toJson(): JSONObject = service.toJson()
        .put("id", id)
        .put("vehicle_id", vehicleId)
        .put("created_at", createdAt)

    companion object {
        fun fromJson(json: JSONObject) = VehicleMaintenance(
            id = json.getString("id"),
            vehicleId = json.getString("vehicle_id"),
            service = VehicleMaintenanceInput.fromJson(json),
            createdAt = json.getString("created_at"),
        )
    }
}

fun vehicleReminderCount(vehicles: List<Vehicle>): Int =
    vehicles.count { it.dueStatus == "overdue" || it.dueStatus == "soon" }

fun sortVehicles(vehicles: List<Vehicle>): List<Vehicle> {
    // 与 Web 一样，同状态下先按日期，再按中文名称和编号排序。
    val order = mapOf("overdue" to 0, "soon" to 1, "ok" to 2)
    val names = Collator.getInstance(Locale.CHINA)
    return vehicles.sortedWith(
        compareBy<Vehicle> { order[it.dueStatus] ?: 3 }
            .thenBy { it.nextDueOn ?: "9999-12-31" }
            .thenComparator { a, b -> names.compare(a.profile.name, b.profile.name) }
            .thenBy { it.id },
    )
}

private fun String.trimmedLength(): Int = trim().run { codePointCount(0, length) }

fun vehicleTextError(input: VehicleInput): UiText? = when {
    input.name.isBlank() || input.name.trimmedLength() > 40 -> UiText.res(R.string.vehicle_error_name)
    input.plate.orEmpty().trimmedLength() > 20 -> UiText.res(R.string.vehicle_error_plate)
    input.currentMileage !in 0..MAX_MILEAGE -> UiText.res(R.string.vehicle_error_mileage)
    input.intervalDays != null && input.intervalDays !in 1..3650 -> UiText.res(R.string.vehicle_error_days)
    input.intervalKm != null && input.intervalKm !in 1..1_000_000 -> UiText.res(R.string.vehicle_error_km)
    else -> null
}

private fun validDate(text: String): Boolean =
    text.length == 10 && runCatching { LocalDate.parse(text).year in 1900..2100 }.getOrDefault(false)

fun maintenanceInputError(input: VehicleMaintenanceInput): UiText? = when {
    !validDate(input.servicedOn) || (input.nextDueOn != null && !validDate(input.nextDueOn)) ->
        UiText.res(R.string.vehicle_error_date)
    input.mileage !in 0..MAX_MILEAGE || (input.nextDueMileage != null && input.nextDueMileage !in 0..MAX_MILEAGE) ->
        UiText.res(R.string.vehicle_error_mileage)
    input.items.isBlank() || input.items.trimmedLength() > 200 -> UiText.res(R.string.vehicle_error_items)
    input.note.orEmpty().trimmedLength() > 500 -> UiText.res(R.string.vehicle_error_note)
    input.costCents != null && input.costCents !in 0..MAX_COST_CENTS -> UiText.res(R.string.vehicle_error_cost)
    else -> null
}

private val groupedCost = Regex("""[0-9]{1,3}(?:,[0-9]{3}){1,3}(?:\.[0-9]{1,2})?""")
private val costPattern = Regex("""([0-9]{1,10})(?:\.([0-9]{1,2}))?""")

/** 全程用整数分，避免浮点金额舍入。 */
fun vehicleCostCents(text: String): Long? {
    // 只接受完整千分位，避免把误输入的 1,5 解析成 15 元。
    val trimmed = text.trim()
    if (',' in trimmed && !groupedCost.matches(trimmed)) return null
    val amount = trimmed.replace(",", "")
    val match = costPattern.matchEntire(if (amount.startsWith('.')) "0$amount" else amount) ?: return null
    val cents = match.groupValues[1].toLong() * 100 + match.groupValues[2].padEnd(2, '0').toLong()
    return cents.takeIf { it <= MAX_COST_CENTS }
}

fun vehicleCostYuan(cents: Long): String {
    val fraction = cents % 100
    return if (fraction == 0L) (cents / 100).toString()
    else "${cents / 100}.${fraction.toString().padStart(2, '0')}"
}
