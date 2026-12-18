import { createContext, useContext, type Dispatch, type SetStateAction } from "react";

import type { CaptureTypeSuggestion } from "../captureTypeSuggestion";
import type { ImageUploadTask } from "../hooks/useImageUpload";
import type { MessageKey, MessageParams } from "../i18n";
import type { ModelConnectionFailure } from "../modelConnectionWatcher";
import type {
  BrowserOpenTab,
  Memo,
  ResourceCategoryOption,
} from "../types";

/**
 * 工作台视图模型由 App 组装。列出会在 JSX 回调里被推断类型的字段，
 * 其余字段走索引签名，避免拆页后出现 implicit any。
 */
export type AppViewModel = {
  t: (key: MessageKey, params?: MessageParams) => string;
  resourceCategories: ResourceCategoryOption[];
  memos: Memo[];
  setMemos: Dispatch<SetStateAction<Memo[]>>;
  imageUploadTasks: ImageUploadTask[];
  selectedMemo: Memo | null;
  captureTypeSuggestion: CaptureTypeSuggestion | null;
  openBrowserTabs: BrowserOpenTab[];
  matchedOpenBrowserTabs: BrowserOpenTab[];
  setCategorySettingsOpen: Dispatch<SetStateAction<boolean>>;
  setClassificationToolsOpen: Dispatch<SetStateAction<boolean>>;
  setClassificationToolsMounted: Dispatch<SetStateAction<boolean>>;
  setResourcePage: Dispatch<SetStateAction<number>>;
  setWordLookupSelection: Dispatch<SetStateAction<number[]>>;
  setNewTitle: Dispatch<SetStateAction<string>>;
  newTags: string[];
  /** 最近保存的网页资料用过的关键词，供点选加入。 */
  recentResourceTags: string[];
  setNewTags: Dispatch<SetStateAction<string[]>>;
  setNewBody: Dispatch<SetStateAction<string>>;
  setNewPhonetic: Dispatch<SetStateAction<string>>;
  setMessage: Dispatch<SetStateAction<string>>;
  /** 打开 Web 时测试失败的模型服务；为空表示没有提醒。 */
  modelConnectionFailures: ModelConnectionFailure[];
  dismissModelConnections: () => void;
  [key: string]: any;
};

export const AppViewContext = createContext<AppViewModel>(
  null as unknown as AppViewModel,
);

export function useAppView(): AppViewModel {
  return useContext(AppViewContext);
}
