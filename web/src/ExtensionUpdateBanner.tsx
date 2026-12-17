import { useEffect, useState } from "react";

import {
  browserExtensionArchiveFilename,
  browserExtensionDownloadUrl,
  detectBrowserExtensionVersion,
} from "./api";
import {
  dismissExtensionUpdate,
  latestExtensionVersion,
  readDismissedExtensionUpdateVersion,
  shouldPromptExtensionUpdate,
  type InstalledExtensionVersion,
} from "./extensionVersion";
import { t } from "./i18n";

export function ExtensionUpdateBanner() {
  const [installedVersion, setInstalledVersion] =
    useState<InstalledExtensionVersion | null>(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void detectBrowserExtensionVersion()
      .then((version) => {
        if (!cancelled) {
          setInstalledVersion(version);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setInstalledVersion(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (
    dismissed ||
    installedVersion === null ||
    !shouldPromptExtensionUpdate(
      installedVersion,
      readDismissedExtensionUpdateVersion(),
    )
  ) {
    return null;
  }

  const currentVersion = installedVersion === "legacy"
    ? t("旧版")
    : installedVersion;

  return (
    <aside className="extension-update-banner" role="status">
      <div className="extension-update-copy">
        <strong>
          {t("浏览器扩展有新版本 {latest}（当前 {current}）", {
            latest: latestExtensionVersion(),
            current: currentVersion,
          })}
        </strong>
        <span>
          {t("下载解压覆盖原目录后，在 chrome://extensions 点击重新加载并刷新本页")}
        </span>
      </div>
      <div className="extension-update-actions">
        <a
          className="extension-update-download"
          href={browserExtensionDownloadUrl()}
          download={browserExtensionArchiveFilename()}
        >
          {t("下载扩展")}
        </a>
        <button type="button" onClick={() => {
          dismissExtensionUpdate(latestExtensionVersion());
          setDismissed(true);
        }}>
          {t("忽略")}
        </button>
      </div>
    </aside>
  );
}
