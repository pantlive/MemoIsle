import { useEffect, useState } from "react";

import { getResourceClassificationState } from "./api";

/**
 * 分类待确认数。
 *
 * 「智能分类」入口上的「待确认 N」需要在整理工具收起时也能显示，
 * 而整理工具本身是折叠的、代码块按需下载。因此这里单独轮询一次状态接口，
 * 只在整理工具收起时轮询；展开后由面板自己轮询并回填数量，避免重复请求。
 */
export function useClassificationReviewCount(enabled: boolean): number {
  const [count, setCount] = useState(0);

  useEffect(() => {
    if (!enabled) {
      return;
    }
    let cancelled = false;
    let timer: number | undefined;
    const load = async (): Promise<void> => {
      try {
        const state = await getResourceClassificationState();
        if (!cancelled) {
          setCount(state.review_count ?? 0);
        }
      } catch {
        // 读不到进度时保持原样，入口上的数字不是关键信息。
      } finally {
        // 分类任务在后端运行，切换视图或关闭页面后仍会继续。
        if (!cancelled) timer = window.setTimeout(() => void load(), 3000);
      }
    };
    void load();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [enabled]);

  return count;
}
