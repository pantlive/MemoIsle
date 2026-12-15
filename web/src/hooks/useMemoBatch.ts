import { useEffect, useState } from "react";

import type { Memo } from "../types";

export function useMemoBatch(listIdentity: unknown) {
  const [batchSelection, setBatchSelection] = useState<Map<string, Memo>>(new Map());
  const [batchBusy, setBatchBusy] = useState(false);

  useEffect(() => {
    // 更改页面或筛选清除选择，轮询刷新保留用户所见版本以检测并发冲突。
    setBatchSelection(new Map());
  }, [listIdentity]);

  const toggleBatchMemo = (memo: Memo): void => setBatchSelection((current) => {
    const updated = new Map(current);
    if (updated.has(memo.id)) updated.delete(memo.id); else updated.set(memo.id, memo);
    return updated;
  });

  return {
    batchSelection,
    setBatchSelection,
    batchBusy,
    setBatchBusy,
    toggleBatchMemo,
  };
}
