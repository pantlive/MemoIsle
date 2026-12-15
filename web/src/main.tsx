import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import AuthGate from "./AuthGate";
import { I18nProvider } from "./I18nProvider";
import { applyAccent, applyTheme, readAccentPreference, readThemePreference } from "./theme";
import "./styles/base.css";
import "./styles/components/workspace.css";
import "./styles/components/dialogs.css";
import "./styles/components/chrome.css";
import "./styles/layout.css";
import "./styles/pages/panels.css";

// 登录页和主界面都沿用首屏脚本应用的偏好，并同步系统主题变化。
applyTheme(readThemePreference());
applyAccent(readAccentPreference());

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <I18nProvider>
      <AuthGate />
    </I18nProvider>
  </StrictMode>,
);
