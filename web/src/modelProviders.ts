import type { ModelProvider } from "./types";

/** 模型服务的展示名；设置弹窗和主界面提醒共用，避免两处叫法不一致。 */
export const MODEL_PROVIDER_NAMES: Record<ModelProvider, string> = {
  deepseek: "DeepSeek",
  jev: "Jev · TypeSafe AI",
};
