import { useEffect, useRef, useState, type FormEvent } from "react";
import Icon from "./Icon";

import {
  VAULT_ROTATE_OPTIONS,
  generatePassword,
  parseRecoveryCodes,
  serverCredentialIdentity,
  subscriptionProviderLabels,
  vaultKindLabels,
  type RecoveryCode,
  type SubscriptionProvider,
  type VaultItemData,
  type VaultLoginData,
  type VaultSecretData,
  type VaultServerData,
  type VaultSubscriptionData,
} from "./vault";
import { daysSince, daysUntilDate, isWeakPassword, reminderLabels, type VaultReminder } from "./vaultReminders";
import { currentLocale, t } from "./i18n";
import { useI18n } from "./I18nProvider";

// 敏感字段默认遮挡，点「显示」才露出明文。
function SecretInput({ label, value, onChange, onCopy, onGenerate, multiline = false }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onCopy: () => void;
  onGenerate?: () => void;
  multiline?: boolean;
}) {
  const { t } = useI18n();
  const [visible, setVisible] = useState(false);
  return (
    <div className="vault-field">
      <div className="vault-field-label">
        <span>{label}</span>
        <span className="vault-field-tools">
          <button type="button" onClick={() => setVisible((current) => !current)}>
            {visible ? t("隐藏") : t("显示")}
          </button>
          {onGenerate && <button type="button" onClick={onGenerate}>{t("生成")}</button>}
          <button type="button" onClick={onCopy} disabled={!value}>{t("复制")}</button>
        </span>
      </div>
      {multiline && visible && (
        <textarea
          aria-label={label}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          rows={6}
          spellCheck={false}
          autoComplete="off"
          className="vault-mono"
        />
      )}
      {multiline && !visible && (
        <button
          type="button"
          className="vault-masked-block"
          aria-label={t("{label}已隐藏，点按显示并编辑", { label })}
          onClick={() => setVisible(true)}
        >
          {value ? t("•••••• 已隐藏（{length} 个字符），点按显示", { length: value.length }) : t("点按输入")}
        </button>
      )}
      {!multiline && (
        <input
          aria-label={label}
          type={visible ? "text" : "password"}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          spellCheck={false}
          // 避免浏览器把这里当成 MemoIsle 自己的登录表单去保存或自动填充。
          autoComplete="new-password"
          className="vault-mono"
        />
      )}
    </div>
  );
}

function rotateLabel(days: number): string {
  if (days === 0) return t("不提醒");
  if (days === 365) return t("每年");
  return t("每 {days} 天", { days });
}

function describeAge(iso: string): string {
  const days = daysSince(iso);
  const date = new Date(iso).toLocaleDateString(currentLocale());
  return t("{date}（{value}）", { date, value: days === 0 ? t("今天") : t("{days} 天前", { days }) });
}

function subscriptionAmountError(value: string): string {
  return value && !/^\d{1,9}(\.\d{1,2})?$/.test(value)
    ? t("请输入非负数字，整数最多 9 位，小数最多 2 位。")
    : "";
}

// 账号密码、订阅和密钥共用的提醒设置。
function ReminderFields({ draft, changedLabel, secretChanged, onChange }: {
  draft: VaultLoginData | VaultSecretData | VaultServerData | VaultSubscriptionData;
  changedLabel: string;
  secretChanged: boolean;
  onChange: (field: "rotateDays" | "expiresOn" | "skipChecks", value: number | string | boolean) => void;
}) {
  const { t } = useI18n();
  const expiresIn = draft.expiresOn ? daysUntilDate(draft.expiresOn) : null;
  return (
    <fieldset className="vault-reminder-fields">
      <legend>{t("提醒")}</legend>
      {draft.kind !== "subscription" && (
        <p className="vault-hint">
          {t("{secret}上次更换：{changed}", {
            secret: draft.kind === "login"
              ? t("密码")
              : draft.kind === "server"
                ? t("登录凭据")
                : t("密钥"),
            changed: secretChanged ? t("保存后记为今天") : changedLabel,
          })}
        </p>
      )}
      <div className="vault-reminder-grid">
        {draft.kind !== "subscription" && (
          <label className="vault-field">
            <span className="vault-field-label"><span>{t("定期更换")}</span></span>
            <select
              value={draft.rotateDays}
              onChange={(event) => onChange("rotateDays", Number(event.target.value))}
            >
              {VAULT_ROTATE_OPTIONS.map((days) => (
                <option key={days} value={days}>{rotateLabel(days)}</option>
              ))}
            </select>
          </label>
        )}
        <label className="vault-field">
          <span className="vault-field-label">
            <span>{draft.kind === "subscription" ? t("到期 / 下次续费日期") : t("到期日")}</span>
            {draft.expiresOn && (
              <button type="button" onClick={() => onChange("expiresOn", "")}>{t("清除")}</button>
            )}
          </span>
          <input
            type="date"
            value={draft.expiresOn}
            onChange={(event) => onChange("expiresOn", event.target.value)}
          />
        </label>
      </div>
      {expiresIn !== null && (
        <small className={expiresIn <= 0 ? "vault-hint warn" : "vault-hint"}>
          {expiresIn < 0 ? t("已过期 {value} 天", { value: -expiresIn }) : expiresIn === 0 ? t("今天到期") : t("还有 {expiresIn} 天到期，到期前 14 天开始提醒", { expiresIn })}
        </small>
      )}
      {draft.kind === "login" && (
        <label className="vault-acknowledge">
          <input
            type="checkbox"
            checked={draft.skipChecks}
            onChange={(event) => onChange("skipChecks", event.target.checked)}
          />
          {t("不检查这条的密码强度和是否与其他条目重复")}
        </label>
      )}
    </fieldset>
  );
}

function RecoveryCodeEditor({ codes, onChange, onCopy }: {
  codes: RecoveryCode[];
  onChange: (codes: RecoveryCode[]) => void;
  onCopy: (code: string) => void;
}) {
  const { t } = useI18n();
  const [pasted, setPasted] = useState("");
  const remaining = codes.filter((item) => !item.used).length;
  return (
    <div className="vault-field">
      <div className="vault-field-label">
        <span>{t("恢复码")}</span>
        {codes.length > 0 && <small>{t("剩余 {remaining} / {length} 个可用", { remaining, length: codes.length })}</small>}
      </div>
      {codes.length > 0 && (
        <ul className="vault-code-list">
          {codes.map((item, index) => (
            <li key={item.code} className={item.used ? "used" : ""}>
              <label>
                <input
                  type="checkbox"
                  checked={item.used}
                  onChange={() => onChange(codes.map((code, current) => (
                    current === index ? { ...code, used: !code.used } : code
                  )))}
                />
                {t("已用")}
              </label>
              <code className="vault-mono">{item.code}</code>
              <button type="button" onClick={() => onCopy(item.code)} disabled={item.used}>{t("复制")}</button>
              <button
                type="button"
                className="danger-text"
                aria-label={t("删除恢复码 {code}", { code: item.code })}
                onClick={() => onChange(codes.filter((_, current) => current !== index))}
              ><Icon name="close" size={16} /></button>
            </li>
          ))}
        </ul>
      )}
      <textarea
        aria-label={t("添加恢复码")}
        value={pasted}
        onChange={(event) => setPasted(event.target.value)}
        rows={codes.length > 0 ? 2 : 5}
        placeholder={t("把网站给的恢复码整段粘贴进来，按换行或逗号拆分；「0648 3528」这类分组码会保留为一个")}
        spellCheck={false}
        autoComplete="off"
        className="vault-mono"
      />
      <button
        type="button"
        className="vault-add-codes"
        disabled={!pasted.trim()}
        onClick={() => {
          onChange(parseRecoveryCodes(pasted, codes));
          setPasted("");
        }}
      >
        {t("添加恢复码")}
      </button>
    </div>
  );
}

export default function VaultItemDialog({
  initial, isNew, changedAt, reminders, secretEntries, busy, error, onSave, onDelete, onClose, onCopy,
}: {
  initial: VaultItemData;
  isNew: boolean;
  // 已保存条目的上次更换时间；新建时为 null。
  changedAt: string | null;
  reminders: VaultReminder[];
  secretEntries: { id: string; title: string; secret: string }[];
  busy: boolean;
  error: string;
  onSave: (data: VaultItemData) => void;
  onDelete: () => void;
  onClose: () => void;
  onCopy: (value: string, label: string) => void;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState<VaultItemData>(initial);
  // 引用尚未选择目标时也保留来源模式，切换时不丢弃内联私钥草稿。
  const [useKeyReference, setUseKeyReference] = useState(initial.kind === "server" && Boolean(initial.privateKeyRef));
  const titleRef = useRef<HTMLInputElement>(null);
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  // 保留用户正在编辑的内容，校验失败时直接提示并阻止保存。
  const priceError = draft.kind === "subscription" ? subscriptionAmountError(draft.price) : "";
  const balanceError = draft.kind === "subscription" ? subscriptionAmountError(draft.balance) : "";
  const currencyError = draft.kind === "subscription" && draft.currency
    && (draft.currency.length !== 3 || !/^[A-Z]{3}$/.test(draft.currency))
    ? t("请输入 3 位英文字母，例如 USD 或 CNY；留空使用 USD。")
    : "";
  const hasSubscriptionErrors = Boolean(priceError || balanceError || currencyError);

  // 保存冲突时外部会换成最新内容。
  useEffect(() => {
    setDraft(initial);
    setUseKeyReference(initial.kind === "server" && Boolean(initial.privateKeyRef));
  }, [initial]);

  useEffect(() => {
    titleRef.current?.focus();
  }, []);

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || busy) return;
      if (dirtyRef.current && !window.confirm(t("有未保存的修改，确定放弃吗？"))) return;
      onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [busy, onClose]);

  // 各类型字段不同，按字段名写入当前类型的草稿。
  const update = (field: string, value: string | number | boolean | RecoveryCode[]) => {
    setDraft((current) => {
      // 跳过密码检查只属于登录条目，订阅草稿不能写入此字段。
      if (field === "skipChecks" && current.kind !== "login") return current;
      return { ...current, [field]: value } as VaultItemData;
    });
  };

  const updateProvider = (provider: SubscriptionProvider): void => {
    setDraft((current) => {
      if (current.kind !== "subscription") return current;
      return {
        ...current,
        provider,
      };
    });
  };

  const secretChanged = (draft.kind === "login" && initial.kind === "login" && draft.password !== initial.password && Boolean(draft.password))
    || (draft.kind === "secret" && initial.kind === "secret" && draft.secret !== initial.secret && Boolean(draft.secret))
    || (draft.kind === "server" && initial.kind === "server"
      && Boolean(serverCredentialIdentity(draft))
      && serverCredentialIdentity(draft) !== serverCredentialIdentity(initial));
  const changedLabel = changedAt ? describeAge(changedAt) : t("还没有填写");
  const referencedSecret = draft.kind === "server"
    ? secretEntries.find((entry) => entry.id === draft.privateKeyRef)
    : undefined;
  const needsKeySelection = draft.kind === "server" && draft.authMethod === "key"
    && useKeyReference && !draft.privateKeyRef;

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (hasSubscriptionErrors || needsKeySelection) return;
    if (!draft.title.trim() && draft.kind !== "subscription") return;
    if (draft.kind === "server" && !draft.host.trim()) return;
    // 订阅名称可留空，新建时按服务商和套餐生成，编辑时回落为「未命名」。
    const title = draft.title.trim() || (draft.kind === "subscription" && isNew
      ? `${subscriptionProviderLabels[draft.provider]} ${draft.plan.trim()}`.trim()
      : t("未命名"));
    onSave(draft.kind === "subscription"
      ? { ...draft, title, currency: draft.currency || "USD" }
      : { ...draft, title });
  };

  return (
    <div className="dialog-backdrop vault-item-backdrop" role="presentation">
      <form
        className="vault-item-dialog dialog-shell"
        onSubmit={handleSubmit}
        autoComplete="off"
        role="dialog"
        aria-modal="true"
        aria-labelledby="vault-item-title"
      >
        <div className="dialog-header">
          <div>
            <span className="type-label">{vaultKindLabels[draft.kind]}</span>
            <h2 id="vault-item-title">{isNew ? t("新建{value}", { value: vaultKindLabels[draft.kind] }) : draft.title || t("未命名")}</h2>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label={t("关闭")}
            disabled={busy}
            onClick={() => {
              if (!dirty || window.confirm(t("有未保存的修改，确定放弃吗？"))) onClose();
            }}
          ><Icon name="close" size={16} /></button>
        </div>
        <div className="dialog-body vault-form">
          {reminders.length > 0 && (
            <ul className="vault-dialog-reminders" aria-label={t("这一条的提醒")}>
              {reminders.map((reminder) => (
                <li key={reminder.type} className={reminder.level}>
                  <strong>{reminderLabels[reminder.type]}</strong>
                  <span>{reminder.message}</span>
                </li>
              ))}
            </ul>
          )}
          {draft.kind === "subscription" && (
            <div className="vault-subscription-grid">
              <label className="vault-field">
                <span className="vault-field-label"><span>{t("服务商")}</span></span>
                <select
                  value={draft.provider}
                  onChange={(event) => updateProvider(event.target.value as SubscriptionProvider)}
                >
                  {(Object.keys(subscriptionProviderLabels) as SubscriptionProvider[]).map((provider) => (
                    <option key={provider} value={provider}>{subscriptionProviderLabels[provider]}</option>
                  ))}
                </select>
              </label>
              <label className="vault-field">
                <span className="vault-field-label"><span>{t("套餐")}</span></span>
                <input value={draft.plan} onChange={(event) => update("plan", event.target.value)} placeholder={t("例如：Pro / Max / Plus / SuperGrok")} />
              </label>
            </div>
          )}
          <label className="vault-field">
            <span className="vault-field-label"><span>{draft.kind === "subscription" ? t("标题") : t("名称")}</span></span>
            <input
              ref={titleRef}
              value={draft.title}
              onChange={(event) => update("title", event.target.value)}
              placeholder={
                draft.kind === "subscription"
                  ? `${subscriptionProviderLabels[draft.provider]} ${draft.plan.trim()}`.trim()
                  : draft.kind === "login"
                  ? t("例如：GitHub")
                  : draft.kind === "secret"
                    ? t("例如：OpenAI API Key")
                    : draft.kind === "server"
                      ? t("例如：阿里云 ECS · 博客服务器")
                      : t("例如：GitHub 两步验证")
              }
              maxLength={200}
              required={draft.kind !== "subscription"}
            />
          </label>

          {(draft.kind === "login" || draft.kind === "subscription") && (
            <>
              <label className="vault-field">
                <span className="vault-field-label">
                  <span>{draft.kind === "subscription" ? t("订阅账号（邮箱或用户名）") : t("用户名或邮箱")}</span>
                  <button
                    type="button"
                    onClick={() => onCopy(draft.kind === "subscription" ? draft.account : draft.username, draft.kind === "subscription" ? t("账号") : t("用户名"))}
                    disabled={!(draft.kind === "subscription" ? draft.account : draft.username)}
                  >{t("复制")}</button>
                </span>
                <input
                  value={draft.kind === "subscription" ? draft.account : draft.username}
                  onChange={(event) => update(draft.kind === "subscription" ? "account" : "username", event.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
            </>
          )}
          {draft.kind === "login" && (
            <>
              <SecretInput
                label={t("密码")}
                value={draft.password}
                onChange={(value) => update("password", value)}
                onCopy={() => onCopy(draft.password, t("密码"))}
                onGenerate={() => update("password", generatePassword())}
              />
              {!draft.skipChecks && isWeakPassword(draft.password) && (
                <small className="vault-hint warn vault-weak-hint">
                  {t("密码偏弱：至少 12 位并混合大小写、数字和符号更安全，也可以点「生成」。")}
                </small>
              )}
              <label className="vault-field">
                <span className="vault-field-label"><span>{t("网址")}</span></span>
                <input
                  value={draft.url}
                  onChange={(event) => update("url", event.target.value)}
                  inputMode="url"
                  autoComplete="off"
                  placeholder="https://"
                />
              </label>
            </>
          )}

          {draft.kind === "subscription" && (
            <div className="vault-subscription-grid">
              <label className="vault-field">
                <span className="vault-field-label"><span>{t("订阅开始日期")}</span></span>
                <input type="date" value={draft.startedOn} onChange={(event) => update("startedOn", event.target.value)} />
              </label>
              <label className="vault-field">
                <span className="vault-field-label"><span>{t("计费周期")}</span></span>
                <select value={draft.billingCycle} onChange={(event) => update("billingCycle", event.target.value)}>
                  <option value="monthly">{t("每月")}</option>
                  <option value="yearly">{t("每年")}</option>
                  <option value="none">{t("一次性 / 按量")}</option>
                </select>
              </label>
              <label className="vault-field">
                <span className="vault-field-label"><span>{t("每期费用")}</span></span>
                <input
                  value={draft.price}
                  onChange={(event) => update("price", event.target.value)}
                  inputMode="decimal"
                  placeholder={t("例如：20.00")}
                  aria-invalid={Boolean(priceError)}
                  aria-describedby={priceError ? "vault-price-error" : undefined}
                />
                {priceError && <small id="vault-price-error" className="vault-hint warn" role="alert">{priceError}</small>}
              </label>
              <label className="vault-field">
                <span className="vault-field-label"><span>{t("账户余额")}</span></span>
                <input
                  value={draft.balance}
                  onChange={(event) => update("balance", event.target.value)}
                  inputMode="decimal"
                  placeholder={t("例如：12.50")}
                  aria-invalid={Boolean(balanceError)}
                  aria-describedby={balanceError ? "vault-balance-error" : undefined}
                />
                {balanceError && <small id="vault-balance-error" className="vault-hint warn" role="alert">{balanceError}</small>}
              </label>
              <label className="vault-field">
                <span className="vault-field-label"><span>{t("币种")}</span></span>
                <input
                  value={draft.currency}
                  onChange={(event) => update("currency", event.target.value.toUpperCase())}
                  placeholder={t("USD / CNY（留空使用 USD）")}
                  aria-invalid={Boolean(currencyError)}
                  aria-describedby={currencyError ? "vault-currency-error" : undefined}
                />
                {currencyError && <small id="vault-currency-error" className="vault-hint warn" role="alert">{currencyError}</small>}
              </label>
            </div>
          )}

          {draft.kind === "secret" && (
            <SecretInput
              label={t("密钥内容")}
              value={draft.secret}
              onChange={(value) => update("secret", value)}
              onCopy={() => onCopy(draft.secret, t("密钥"))}
              multiline
            />
          )}

          {draft.kind === "server" && (
            <>
              <div className="vault-server-address">
                <label className="vault-field">
                  <span className="vault-field-label"><span>{t("主机")}</span></span>
                  <input
                    value={draft.host}
                    onChange={(event) => update("host", event.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={t("203.0.113.10 或 vps.example.com")}
                    required
                  />
                </label>
                <label className="vault-field vault-port-field">
                  <span className="vault-field-label"><span>{t("端口")}</span></span>
                  <input
                    value={draft.port}
                    onChange={(event) => update("port", event.target.value.replace(/[^0-9]/g, "").slice(0, 5))}
                    inputMode="numeric"
                    autoComplete="off"
                    placeholder="22"
                  />
                </label>
              </div>
              <label className="vault-field">
                <span className="vault-field-label">
                  <span>{t("登录用户")}</span>
                  <button type="button" onClick={() => onCopy(draft.username, t("用户名"))} disabled={!draft.username}>{t("复制")}</button>
                </span>
                <input
                  value={draft.username}
                  onChange={(event) => update("username", event.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="root"
                />
              </label>
              <fieldset className="vault-auth-method">
                <legend>{t("登录方式")}</legend>
                {([
                  ["password", t("密码")],
                  ["key", t("SSH 私钥")],
                ] as const).map(([value, label]) => (
                  <label key={value}>
                    <input
                      type="radio"
                      name="server-auth-method"
                      checked={draft.authMethod === value}
                      onChange={() => update("authMethod", value)}
                    />
                    {label}
                  </label>
                ))}
              </fieldset>
              {draft.authMethod === "password" ? (
                <SecretInput
                  label={t("登录密码")}
                  value={draft.password}
                  onChange={(value) => update("password", value)}
                  onCopy={() => onCopy(draft.password, t("密码"))}
                  onGenerate={() => update("password", generatePassword())}
                />
              ) : (
                <>
                  <fieldset className="vault-auth-method">
                    <legend>{t("私钥来源")}</legend>
                    <label>
                      <input
                        type="radio"
                        name="server-key-source"
                        checked={!useKeyReference}
                        onChange={() => {
                          setUseKeyReference(false);
                          update("privateKeyRef", "");
                        }}
                      />
                      {t("直接填写")}
                    </label>
                    <label>
                      <input
                        type="radio"
                        name="server-key-source"
                        checked={useKeyReference}
                        onChange={() => setUseKeyReference(true)}
                      />
                      {t("引用已保存的密钥")}
                    </label>
                  </fieldset>
                  {useKeyReference ? (
                    <div className="vault-field">
                      <label className="vault-field">
                        <span className="vault-field-label"><span>{t("已保存的密钥")}</span></span>
                        <select
                          value={draft.privateKeyRef}
                          disabled={secretEntries.length === 0}
                          onChange={(event) => update("privateKeyRef", event.target.value)}
                        >
                          <option value="">{t("请选择密钥")}</option>
                          {draft.privateKeyRef && !referencedSecret && (
                            <option value={draft.privateKeyRef}>{t("引用的密钥已被删除")}</option>
                          )}
                          {[...secretEntries].sort((left, right) => left.title.localeCompare(right.title, "zh-CN"))
                            .map((entry) => <option key={entry.id} value={entry.id}>{entry.title}</option>)}
                        </select>
                      </label>
                      {secretEntries.length === 0 && (
                        <small className="vault-hint">{t("还没有保存的密钥，请先新建一个「密钥」条目。")}</small>
                      )}
                      {draft.privateKeyRef && !referencedSecret && (
                        <small className="vault-hint warn" role="alert">{t("引用的密钥已被删除，请重新选择")}</small>
                      )}
                      {referencedSecret && (
                        <div className="vault-field-label">
                          <small className="vault-hint">{t("原密钥更新后这里会自动使用新内容")}</small>
                          <button
                            type="button"
                            aria-label={t("复制引用的私钥")}
                            disabled={!referencedSecret.secret}
                            onClick={() => onCopy(referencedSecret.secret, t("私钥"))}
                          >{t("复制")}</button>
                        </div>
                      )}
                    </div>
                  ) : (
                    <SecretInput
                      label={t("SSH 私钥")}
                      value={draft.privateKey}
                      onChange={(value) => update("privateKey", value)}
                      onCopy={() => onCopy(draft.privateKey, t("私钥"))}
                      multiline
                    />
                  )}
                  <SecretInput
                    label={t("私钥口令（可选）")}
                    value={draft.keyPassphrase}
                    onChange={(value) => update("keyPassphrase", value)}
                    onCopy={() => onCopy(draft.keyPassphrase, t("私钥口令"))}
                  />
                </>
              )}
            </>
          )}

          {(draft.kind === "login" || draft.kind === "secret" || draft.kind === "server" || draft.kind === "subscription") && (
            <ReminderFields
              draft={draft}
              changedLabel={changedLabel}
              secretChanged={secretChanged}
              onChange={update}
            />
          )}

          {draft.kind === "recovery" && (
            <>
              <label className="vault-field">
                <span className="vault-field-label"><span>{t("对应账号")}</span></span>
                <input
                  value={draft.account}
                  onChange={(event) => update("account", event.target.value)}
                  autoComplete="off"
                  placeholder={t("例如：me@example.com")}
                />
              </label>
              <RecoveryCodeEditor
                codes={draft.codes}
                onChange={(codes) => update("codes", codes)}
                onCopy={(code) => onCopy(code, t("恢复码"))}
              />
            </>
          )}

          <label className="vault-field">
            <span className="vault-field-label"><span>{t("备注")}</span></span>
            <textarea
              value={draft.notes}
              onChange={(event) => update("notes", event.target.value)}
              rows={3}
              maxLength={10_000}
            />
          </label>

        </div>
        <div className="dialog-actions vault-dialog-actions">
          {!isNew && (
            <button type="button" className="danger-button" onClick={onDelete} disabled={busy}>
              {t("删除")}
            </button>
          )}
          <span className="vault-dialog-spacer" />
          <button type="submit" className="primary" disabled={busy || hasSubscriptionErrors || needsKeySelection || (draft.kind !== "subscription" && !draft.title.trim()) || (!dirty && !isNew)}>
            {busy ? t("加密保存中…") : t("保存")}
          </button>
        </div>
        {error && <p className="dialog-error" role="alert">{error}</p>}
      </form>
    </div>
  );
}
