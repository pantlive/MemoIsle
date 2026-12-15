import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from "react";

import { ApiError, getReviewQueue, getReviewSettings, reviewWord, skipReview, updateMemo, updateReviewSettings } from "../api";
import { describeError } from "../memoListHelpers";
import type { ReviewQueueFilter } from "../ReviewPanel";
import type { Memo, ReviewFeedback, ReviewQueueResponse, ReviewSettings } from "../types";
import { t } from "../i18n";
import { useI18n } from "../I18nProvider";

export function useReviewActions(options: {
  activeType: string;
  setMessage: Dispatch<SetStateAction<string>>;
  handleResourceOpened: (memo: Memo) => void;
}) {
  const { t } = useI18n();
  const { activeType, setMessage, handleResourceOpened } = options;
  const [reviewQueue, setReviewQueue] = useState<ReviewQueueResponse | null>(null);
  const [reviewFilter, setReviewFilter] = useState<ReviewQueueFilter>("all");
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewSettings, setReviewSettings] = useState<ReviewSettings | null>(null);
  const [reviewSettingsBusy, setReviewSettingsBusy] = useState(false);
  const reviewDueCount = reviewQueue
    ? reviewQueue.word_count + reviewQueue.resource_count + reviewQueue.idea_count
    : 0;
  const reviewScheduledCount = reviewQueue?.scheduled_count ?? reviewDueCount;

  const loadReviewQueue = useCallback(async (filter: ReviewQueueFilter = reviewFilter) => {
    try {
      setReviewQueue(
        await getReviewQueue({
          type: filter === "all" ? undefined : filter,
        }),
      );
    } catch (error) {
      setMessage(describeError(error));
    }
  }, [reviewFilter]);

  const handleSaveReviewSettings = async (
    dailyLimit: number,
    intervalsDays: number[],
  ): Promise<void> => {
    setReviewSettingsBusy(true);
    try {
      const updated = await updateReviewSettings({
        daily_limit: dailyLimit,
        intervals_days: intervalsDays,
      });
      setReviewSettings(updated);
      await loadReviewQueue(reviewFilter);
      setMessage(t("复习计划已更新，今日队列已按新上限刷新。"));
    } catch (error) {
      setMessage(describeError(error));
    } finally {
      setReviewSettingsBusy(false);
    }
  };
  useEffect(() => {
    if (activeType === "all") {
      void loadReviewQueue();
    }
  }, [activeType, loadReviewQueue]);

  useEffect(() => {
    let active = true;
    void getReviewSettings()
      .then((settings) => {
        if (active) {
          setReviewSettings(settings);
        }
      })
      .catch(() => {
        // 设置读取失败不应阻断内容浏览，队列接口仍会使用服务端默认值。
      });
    return () => {
      active = false;
    };
  }, []);
  const handleReviewSkip = async (memo: Memo) => {
    if (reviewBusy) {
      return;
    }
    setReviewBusy(true);
    try {
      await skipReview(memo.id, memo.version);
      await loadReviewQueue();
      setMessage(t("已跳过，明天之前不会再出现。"));
    } catch (error) {
      setMessage(describeError(error));
      if (error instanceof ApiError && error.status === 409) {
        await loadReviewQueue();
      }
    } finally {
      setReviewBusy(false);
    }
  };

  const handleReviewWord = async (memo: Memo, feedback: ReviewFeedback) => {
    if (reviewBusy) {
      return;
    }
    setReviewBusy(true);
    try {
      await reviewWord(memo.id, memo.version, feedback);
      await loadReviewQueue();
      setMessage(t("复习结果已记录，下次回顾时间已经更新。"));
    } catch (error) {
      setMessage(describeError(error));
      if (error instanceof ApiError && error.status === 409) {
        await loadReviewQueue();
      }
    } finally {
      setReviewBusy(false);
    }
  };

  const handleReviewOpenResource = async (memo: Memo) => {
    if (!memo.source_url || reviewBusy) {
      return;
    }
    setReviewBusy(true);
    try {
      window.open(memo.source_url, "_blank", "noopener,noreferrer");
      handleResourceOpened(memo);
      await updateMemo(memo.id, {
        expected_version: memo.version,
        resource_reading_status: "reading",
      });
      await loadReviewQueue();
    } catch (error) {
      setMessage(describeError(error));
    } finally {
      setReviewBusy(false);
    }
  };

  const handleReviewStarResource = async (memo: Memo) => {
    if (reviewBusy) {
      return;
    }
    setReviewBusy(true);
    try {
      const updated = await updateMemo(memo.id, {
        expected_version: memo.version,
        starred: !memo.starred,
      });
      setReviewQueue((current) =>
        current
          ? {
              ...current,
              items: current.items.map((item) =>
                item.id === updated.id ? updated : item,
              ),
            }
          : current,
      );
    } catch (error) {
      setMessage(describeError(error));
    } finally {
      setReviewBusy(false);
    }
  };

  const handleReviewOrganizeIdea = async (
    memo: Memo,
    title: string,
    body: string,
  ) => {
    if (reviewBusy || !body) {
      return;
    }
    setReviewBusy(true);
    try {
      await updateMemo(memo.id, {
        expected_version: memo.version,
        title: title || undefined,
        body,
        status: "active",
      });
      await loadReviewQueue();
      setMessage(t("灵感已整理，并移出今日回顾。"));
    } catch (error) {
      setMessage(describeError(error));
    } finally {
      setReviewBusy(false);
    }
  };

  const handleReviewArchiveIdea = async (memo: Memo) => {
    if (reviewBusy) {
      return;
    }
    setReviewBusy(true);
    try {
      await updateMemo(memo.id, {
        expected_version: memo.version,
        status: "archived",
      });
      await loadReviewQueue();
      setMessage(t("灵感已归档。"));
    } catch (error) {
      setMessage(describeError(error));
    } finally {
      setReviewBusy(false);
    }
  };

  return {
    reviewQueue,
    setReviewQueue,
    reviewFilter,
    setReviewFilter,
    reviewBusy,
    reviewSettings,
    reviewSettingsBusy,
    reviewDueCount,
    reviewScheduledCount,
    loadReviewQueue,
    handleSaveReviewSettings,
    handleReviewSkip,
    handleReviewWord,
    handleReviewOpenResource,
    handleReviewStarResource,
    handleReviewOrganizeIdea,
    handleReviewArchiveIdea,
  };
}
