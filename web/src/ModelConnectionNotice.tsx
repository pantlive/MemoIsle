import { useI18n } from "./I18nProvider";
import type { ModelConnectionFailure } from "./modelConnectionWatcher";
import { MODEL_PROVIDER_NAMES } from "./modelProviders";

type ModelConnectionNoticeProps = {
  failures: readonly ModelConnectionFailure[];
  onOpenSettings: () => void;
  onDismiss: () => void;
};

/** 主界面上的模型服务提醒：逐条列出连不上的服务，可直接去设置或忽略。 */
export function ModelConnectionNotice({
  failures,
  onOpenSettings,
  onDismiss,
}: ModelConnectionNoticeProps) {
  const { t } = useI18n();
  if (failures.length === 0) return null;

  return (
    <div className="status-message model-connection-status">
      <span className="model-connection-copy" role="status">
        {failures.map((failure) => (
          <span key={failure.provider}>
            {t("{provider} 模型服务无法连接：{message}", {
              provider: MODEL_PROVIDER_NAMES[failure.provider],
              message: failure.message,
            })}
          </span>
        ))}
      </span>
      <span className="status-actions">
        <button type="button" onClick={onOpenSettings}>{t("去设置")}</button>
        <button type="button" onClick={onDismiss}>{t("忽略")}</button>
      </span>
    </div>
  );
}
