import { useCallback, useEffect, useState, type FormEvent } from "react";

import "./styles/vehicle.css";

import {
  ApiError,
  createVehicle,
  createVehicleMaintenance,
  deleteVehicle,
  deleteVehicleMaintenance,
  listVehicleMaintenance,
  listVehicles,
  updateVehicle,
} from "./api";
import Icon from "./Icon";
import { t } from "./i18n";
import { useI18n } from "./I18nProvider";
import {
  VEHICLE_ITEMS_MAX,
  VEHICLE_NAME_MAX,
  VEHICLE_NOTE_MAX,
  VEHICLE_PLATE_MAX,
  dueStatusLabel,
  formatKm,
  formatVehicleDue,
  formatYuanFromCents,
  localIsoDate,
  notifyVehicleChanged,
  parseCostToCents,
  parseMileage,
  parseOptionalMileage,
  sortVehicles,
  vehicleNameError,
  type Vehicle,
  type VehicleInput,
  type VehicleMaintenance,
} from "./vehicle";

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : t("操作失败，请重试。");

function vehiclePayload(
  name: string,
  plate: string,
  mileage: number,
  intervalDays: string,
  intervalKm: string,
): VehicleInput {
  return {
    name: name.trim(),
    plate: plate.trim() || null,
    current_mileage: mileage,
    interval_days: parseOptionalMileage(intervalDays) ?? null,
    interval_km: parseOptionalMileage(intervalKm) ?? null,
  };
}

export default function VehiclePanel() {
  const { t } = useI18n();
  const today = localIsoDate();
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [records, setRecords] = useState<VehicleMaintenance[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [version, setVersion] = useState<number | null>(null);
  const [name, setName] = useState("");
  const [plate, setPlate] = useState("");
  const [mileage, setMileage] = useState("0");
  const [intervalDays, setIntervalDays] = useState("");
  const [intervalKm, setIntervalKm] = useState("");
  const [servicedOn, setServicedOn] = useState(today);
  const [serviceMileage, setServiceMileage] = useState("");
  const [items, setItems] = useState("");
  const [cost, setCost] = useState("");
  const [note, setNote] = useState("");
  const [nextDueOn, setNextDueOn] = useState("");
  const [nextDueMileage, setNextDueMileage] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState(false);
  const [pendingRecord, setPendingRecord] = useState<VehicleMaintenance | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const rows = sortVehicles(await listVehicles(today));
      setVehicles(rows);
      setError(null);
      notifyVehicleChanged();
      return rows;
    } catch (reason) {
      setError(t("无法读取车辆保养：{value}", { value: describe(reason) }));
      return [];
    } finally {
      setLoading(false);
    }
  }, [t, today]);

  useEffect(() => {
    void reload();
  }, [reload]);

  function applyVehicle(next: Vehicle, syncForm: boolean) {
    setVehicles((current) => sortVehicles(
      current.some((item) => item.id === next.id)
        ? current.map((item) => (item.id === next.id ? next : item))
        : [next, ...current],
    ));
    setSelectedId(next.id);
    setVersion(next.version);
    if (syncForm) {
      setName(next.name);
      setPlate(next.plate ?? "");
      setMileage(String(next.current_mileage));
      setIntervalDays(next.interval_days === null ? "" : String(next.interval_days));
      setIntervalKm(next.interval_km === null ? "" : String(next.interval_km));
    }
  }

  function startNew() {
    setSelectedId(null);
    setVersion(null);
    setName("");
    setPlate("");
    setMileage("0");
    setIntervalDays("");
    setIntervalKm("");
    setRecords([]);
    setPendingDelete(false);
    setPendingRecord(null);
    setError(null);
    setMessage(null);
  }

  async function selectVehicle(item: Vehicle) {
    setPendingDelete(false);
    setPendingRecord(null);
    setError(null);
    setMessage(null);
    applyVehicle(item, true);
    setServiceMileage(String(item.current_mileage));
    try {
      setRecords(await listVehicleMaintenance(item.id));
    } catch (reason) {
      setError(describe(reason));
    }
  }

  async function saveVehicle(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nameProblem = vehicleNameError(name);
    if (nameProblem) {
      setError(nameProblem);
      return;
    }
    const parsedMileage = parseMileage(mileage);
    if (parsedMileage === null) {
      setError(t("请输入 0 或更大的整数里程。"));
      return;
    }
    if (intervalDays.trim() && parseMileage(intervalDays) === null) {
      setError(t("保养间隔天数必须是大于 0 的整数。"));
      return;
    }
    if (intervalKm.trim() && parseMileage(intervalKm) === null) {
      setError(t("保养间隔里程必须是大于 0 的整数。"));
      return;
    }
    if ((intervalDays.trim() && parseMileage(intervalDays) === 0)
      || (intervalKm.trim() && parseMileage(intervalKm) === 0)) {
      setError(t("保养间隔必须大于 0。"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const payload = vehiclePayload(name, plate, parsedMileage, intervalDays, intervalKm);
      const saved = selectedId === null || version === null
        ? await createVehicle(payload, today)
        : await updateVehicle(selectedId, payload, version, today);
      applyVehicle(saved, true);
      notifyVehicleChanged();
      setMessage(selectedId === null || version === null ? t("已保存车辆。") : t("已保存。"));
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 409) {
        setError(t("已在其他设备修改，正在重新读取。"));
        await reload();
      } else {
        setError(describe(reason));
      }
    } finally {
      setBusy(false);
    }
  }

  async function saveMaintenance(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (selectedId === null) return;
    const parsedMileage = parseMileage(serviceMileage);
    if (parsedMileage === null) {
      setError(t("请输入 0 或更大的整数里程。"));
      return;
    }
    if (!items.trim()) {
      setError(t("请填写保养项目。"));
      return;
    }
    if ([...items.trim()].length > VEHICLE_ITEMS_MAX) {
      setError(t("保养项目最多 {VEHICLE_ITEMS_MAX} 个字", { VEHICLE_ITEMS_MAX }));
      return;
    }
    const parsedCost = parseCostToCents(cost);
    if (parsedCost === undefined) {
      setError(t("费用请输入 0 或更大的金额，最多两位小数。"));
      return;
    }
    const parsedNextMileage = parseOptionalMileage(nextDueMileage);
    if (parsedNextMileage === undefined) {
      setError(t("请输入 0 或更大的整数里程。"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const saved = await createVehicleMaintenance(selectedId, {
        serviced_on: servicedOn,
        mileage: parsedMileage,
        items: items.trim(),
        cost_cents: parsedCost,
        note: note.trim() || null,
        next_due_on: nextDueOn || null,
        next_due_mileage: parsedNextMileage,
      }, today);
      setRecords((current) => [saved, ...current]);
      setItems("");
      setCost("");
      setNote("");
      setNextDueOn("");
      setNextDueMileage("");
      const rows = await reload();
      const latest = rows.find((item) => item.id === selectedId);
      if (latest) applyVehicle(latest, true);
      setMessage(t("已记下这次保养。"));
    } catch (reason) {
      setError(describe(reason));
    } finally {
      setBusy(false);
    }
  }

  async function confirmDeleteVehicle() {
    if (selectedId === null || version === null) return;
    setBusy(true);
    try {
      await deleteVehicle(selectedId, version);
      setVehicles((current) => current.filter((item) => item.id !== selectedId));
      notifyVehicleChanged();
      startNew();
      setMessage(t("已删除这辆车。"));
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 409) {
        setError(t("已在其他设备修改，正在重新读取。"));
        setPendingDelete(false);
        await reload();
      } else {
        setError(describe(reason));
      }
    } finally {
      setBusy(false);
    }
  }

  async function confirmDeleteRecord() {
    if (selectedId === null || pendingRecord === null) return;
    const record = pendingRecord;
    setBusy(true);
    try {
      await deleteVehicleMaintenance(selectedId, record.id);
      setRecords((current) => current.filter((item) => item.id !== record.id));
      setPendingRecord(null);
      const rows = await reload();
      const latest = rows.find((item) => item.id === selectedId);
      if (latest) applyVehicle(latest, true);
      setMessage(t("已删除这条保养记录。"));
    } catch (reason) {
      setError(describe(reason));
    } finally {
      setBusy(false);
    }
  }

  const selected = vehicles.find((item) => item.id === selectedId) ?? null;

  return (
    <section className="vehicle-panel">
      <div className="page-heading">
        <div>
          <h1>{t("车辆保养")}</h1>
          <p className="page-subtitle">{t("记录保养时间和公里，到点提醒下次保养。")}</p>
        </div>
        <button className="primary" type="button" onClick={startNew} disabled={busy}>
          <Icon name="plus" size={16} />{t(" 新建")}
        </button>
      </div>
      {message && <p className="vehicle-notice" role="status">{message}</p>}
      {error && <p className="vehicle-error" role="alert">{error}</p>}
      <div className="vehicle-layout">
        <div className="vehicle-list-pane">
          {loading && vehicles.length === 0 ? (
            <p className="vehicle-empty" role="status">{t("正在读取…")}</p>
          ) : vehicles.length === 0 ? (
            <p className="vehicle-empty">{t("还没有车辆。先添加一辆车，再记下保养。")}</p>
          ) : (
            <ul className="vehicle-list">
              {vehicles.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    className={item.id === selectedId ? "active" : ""}
                    onClick={() => void selectVehicle(item)}
                  >
                    <strong>{item.name}</strong>
                    <small>
                      {item.plate ? t("车牌 {plate}", { plate: item.plate }) : t("未填车牌")}
                      {` · ${formatKm(item.current_mileage)}`}
                    </small>
                    <small>{formatVehicleDue(item)}</small>
                    <span className={`vehicle-status vehicle-status-${item.due_status}`}>
                      {dueStatusLabel(item.due_status)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="vehicle-detail">
          <form className="vehicle-editor" onSubmit={(event) => void saveVehicle(event)}>
            <label>
              {t("名称")}
              <input
                aria-label={t("车辆名称")}
                value={name}
                maxLength={VEHICLE_NAME_MAX + 20}
                onChange={(event) => setName(event.target.value)}
                required
              />
            </label>
            <label>
              {t("车牌（选填）")}
              <input
                aria-label={t("车牌")}
                value={plate}
                maxLength={VEHICLE_PLATE_MAX + 8}
                placeholder={t("如 京A12345")}
                onChange={(event) => setPlate(event.target.value)}
              />
            </label>
            <label>
              {t("当前里程（公里）")}
              <input
                aria-label={t("当前里程")}
                inputMode="numeric"
                value={mileage}
                onChange={(event) => setMileage(event.target.value)}
                required
              />
            </label>
            <label>
              {t("保养间隔（天，选填）")}
              <input
                aria-label={t("保养间隔天数")}
                inputMode="numeric"
                value={intervalDays}
                onChange={(event) => setIntervalDays(event.target.value)}
              />
            </label>
            <label>
              {t("保养间隔（公里，选填）")}
              <input
                aria-label={t("保养间隔里程")}
                inputMode="numeric"
                value={intervalKm}
                onChange={(event) => setIntervalKm(event.target.value)}
              />
            </label>
            <div className="vehicle-actions">
              <button className="primary" type="submit" disabled={busy}>
                {selectedId === null ? t("保存车辆") : t("保存")}
              </button>
              {selectedId !== null && (
                <button
                  className="danger-text"
                  type="button"
                  disabled={busy}
                  onClick={() => setPendingDelete(true)}
                >
                  {t("删除这辆车")}
                </button>
              )}
            </div>
          </form>
          {selectedId !== null && selected && (
            <>
              <form className="vehicle-record-form" onSubmit={(event) => void saveMaintenance(event)}>
                <h2>{t("记录一次保养")}</h2>
                <label>
                  {t("保养日期")}
                  <input
                    type="date"
                    min="1900-01-01"
                    max="2100-12-31"
                    value={servicedOn}
                    onChange={(event) => setServicedOn(event.target.value)}
                    required
                  />
                </label>
                <label>
                  {t("保养里程（公里）")}
                  <input
                    aria-label={t("保养里程")}
                    inputMode="numeric"
                    value={serviceMileage}
                    onChange={(event) => setServiceMileage(event.target.value)}
                    required
                  />
                </label>
                <label>
                  {t("保养项目")}
                  <input
                    aria-label={t("保养项目")}
                    value={items}
                    maxLength={VEHICLE_ITEMS_MAX + 20}
                    placeholder={t("如 机油、机滤")}
                    onChange={(event) => setItems(event.target.value)}
                    required
                  />
                </label>
                <label>
                  {t("费用（选填）")}
                  <input
                    aria-label={t("费用")}
                    inputMode="decimal"
                    value={cost}
                    placeholder="0.00"
                    onChange={(event) => setCost(event.target.value)}
                  />
                </label>
                <label>
                  {t("备注（选填）")}
                  <textarea
                    value={note}
                    maxLength={VEHICLE_NOTE_MAX}
                    rows={2}
                    onChange={(event) => setNote(event.target.value)}
                  />
                </label>
                <label>
                  {t("下次保养日期（选填）")}
                  <input
                    type="date"
                    min="1900-01-01"
                    max="2100-12-31"
                    value={nextDueOn}
                    onChange={(event) => setNextDueOn(event.target.value)}
                  />
                  <small>{t("不填则按间隔自动计算")}</small>
                </label>
                <label>
                  {t("下次保养里程（选填）")}
                  <input
                    aria-label={t("下次保养里程")}
                    inputMode="numeric"
                    value={nextDueMileage}
                    onChange={(event) => setNextDueMileage(event.target.value)}
                  />
                </label>
                <div className="vehicle-actions">
                  <button className="primary" type="submit" disabled={busy}>
                    {t("记下保养")}
                  </button>
                </div>
              </form>
              <div className="vehicle-history">
                <h2>{t("保养记录")}</h2>
                {records.length === 0 ? (
                  <p className="vehicle-empty">{t("还没有保养记录。")}</p>
                ) : (
                  <ul>
                    {records.map((record) => (
                      <li key={record.id}>
                        <strong>{record.serviced_on} · {formatKm(record.mileage)}</strong>
                        <small>{record.items}</small>
                        {record.cost_cents !== null && (
                          <small>{t("费用 {cost}", { cost: formatYuanFromCents(record.cost_cents) })}</small>
                        )}
                        {record.note && <p>{t("备注：{note}", { note: record.note })}</p>}
                        {(record.next_due_on || record.next_due_mileage !== null) && (
                          <small>
                            {record.next_due_on && record.next_due_mileage !== null
                              ? t("指定下次 {date} · {km}", {
                                date: record.next_due_on,
                                km: formatKm(record.next_due_mileage),
                              })
                              : record.next_due_on
                                ? t("指定下次 {date}", { date: record.next_due_on })
                                : t("指定下次 {km}", { km: formatKm(record.next_due_mileage ?? 0) })}
                          </small>
                        )}
                        <button
                          className="danger-text"
                          type="button"
                          disabled={busy}
                          onClick={() => setPendingRecord(record)}
                        >
                          {t("删除记录")}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </div>
      </div>
      {pendingDelete && (
        <div className="vehicle-confirm" role="dialog" aria-modal="true" aria-labelledby="vehicle-delete-title">
          <div>
            <h2 id="vehicle-delete-title">{t("删除这辆车？")}</h2>
            <p>{t("车辆档案和全部保养记录都会删掉。这不会进回收站。")}</p>
            <div className="vehicle-actions">
              <button type="button" onClick={() => setPendingDelete(false)} disabled={busy}>{t("取消")}</button>
              <button className="primary" type="button" onClick={() => void confirmDeleteVehicle()} disabled={busy}>
                {t("确认删除")}
              </button>
            </div>
          </div>
        </div>
      )}
      {pendingRecord && (
        <div className="vehicle-confirm" role="dialog" aria-modal="true" aria-labelledby="vehicle-record-delete-title">
          <div>
            <h2 id="vehicle-record-delete-title">{t("删除这条保养记录？")}</h2>
            <p>{t("「{items}」这次保养会从记录里删掉。", { items: pendingRecord.items })}</p>
            <div className="vehicle-actions">
              <button type="button" onClick={() => setPendingRecord(null)} disabled={busy}>{t("取消")}</button>
              <button className="primary" type="button" onClick={() => void confirmDeleteRecord()} disabled={busy}>
                {t("确认删除")}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
