import { useEffect, useEffectEvent, useRef, useState } from "react";
import { ApiError, pollRelayInbox, RELAY_WAIT_SECONDS } from "./api";
import { t } from "./i18n";
import type { RelayItem } from "./types";

const RETRY_BASE_MS = 2_000;
const RETRY_MAX_MS = 30_000;

export function diffNewRelayIds(prevIds: readonly string[], nextIds: readonly string[]): string[] {
  const previous = new Set(prevIds);
  return [...new Set(nextIds)].filter((id) => !previous.has(id));
}

function canNotify(): boolean {
  return window.Notification?.permission === "granted";
}

function canPoll(): boolean {
  return !document.hidden || canNotify();
}

function waitForRetry(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const finish = () => {
      window.clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = window.setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
  });
}

export type RelayInbox = {
  items: RelayItem[];
  receivedAt: number;
  pollError: "登录已失效，请重新登录。" | "与服务器的连接中断，正在重试…" | null;
};

type RelayWatcherOptions = {
  enabled: boolean;
  relayOpen?: boolean;
  onNew: (count: number) => void;
  onOpen: () => void;
};

/** 同一条轮询同时供工作台提醒和传输页列表使用，切换页面时保留已知条目。 */
export function useRelayWatcher({ enabled, relayOpen, onNew, onOpen }: RelayWatcherOptions): RelayInbox {
  const [inbox, setInbox] = useState<RelayInbox>({ items: [], receivedAt: 0, pollError: null });
  const notification = useRef<Notification | null>(null);
  const reportNew = useEffectEvent((count: number) => {
    if (!relayOpen) onNew(count);
    if (!document.hidden || !canNotify()) return;

    try {
      notification.current?.close();
      const desktopNotice = new window.Notification("MemoIsle", { body: t("收到新的传输内容") });
      notification.current = desktopNotice;
      desktopNotice.onclick = () => {
        window.focus();
        onOpen();
        desktopNotice.close();
      };
    } catch {
      // 浏览器可能有权限但不支持页面直接创建通知，应用内提示仍可使用。
    }
  });

  useEffect(() => {
    if (!enabled) return;
    let knownIds: string[] | null = null;
    let active: AbortController | null = null;
    let disposed = false;
    let sessionExpired = false;

    async function poll(signal: AbortSignal): Promise<void> {
      let failures = 0;
      while (!signal.aborted && canPoll()) {
        try {
          // 空收件箱也要立即建立基线，避免把登录后等到的第一条内容当成旧消息。
          const wait = knownIds === null ? 0 : RELAY_WAIT_SECONDS;
          const next = await pollRelayInbox(wait, knownIds ?? [], signal);
          if (signal.aborted || !canPoll()) return;
          const nextIds = next.map((item) => item.id);
          const count = knownIds === null ? 0 : diffNewRelayIds(knownIds, nextIds).length;
          knownIds = nextIds;
          failures = 0;
          setInbox({ items: next, receivedAt: Date.now(), pollError: null });
          if (count > 0) reportNew(count);
        } catch (error) {
          if (signal.aborted) return;
          if (error instanceof ApiError && error.status === 401) {
            sessionExpired = true;
            setInbox((current) => ({ ...current, pollError: "登录已失效，请重新登录。" }));
            return;
          }
          failures += 1;
          setInbox((current) => ({ ...current, pollError: "与服务器的连接中断，正在重试…" }));
          await waitForRetry(Math.min(RETRY_MAX_MS, RETRY_BASE_MS * failures), signal);
        }
      }
    }

    function syncVisibility(): void {
      if (disposed || sessionExpired) return;
      if (!canPoll()) {
        active?.abort();
        return;
      }
      if (active) return;

      const controller = new AbortController();
      active = controller;
      void poll(controller.signal).finally(() => {
        active = null;
        syncVisibility();
      });
    }

    document.addEventListener("visibilitychange", syncVisibility);
    syncVisibility();
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", syncVisibility);
      active?.abort();
      notification.current?.close();
      notification.current = null;
    };
  }, [enabled]);

  return inbox;
}
