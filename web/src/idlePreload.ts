/**
 * 空闲时预取代码块。
 *
 * 首屏渲染完还有富余时间时，把常用面板的代码先下载好，用户点开时就不用等。
 * 浏览器不支持 requestIdleCallback 时退回 setTimeout，效果一样。
 */
export function onIdle(callback: () => void): () => void {
  if (typeof window === "undefined") {
    return () => undefined;
  }
  const idleWindow = window as Window & {
    requestIdleCallback?: (
      callback: (deadline: { didTimeout: boolean; timeRemaining(): number }) => void,
      options?: { timeout: number },
    ) => number;
    cancelIdleCallback?: (handle: number) => void;
  };
  if (typeof idleWindow.requestIdleCallback === "function") {
    const handle = idleWindow.requestIdleCallback(
      () => {
        callback();
      },
      // 最多等 2 秒，不能为了预取把主线程一直占着。
      { timeout: 2000 },
    );
    return () => idleWindow.cancelIdleCallback?.(handle);
  }
  const timer = window.setTimeout(callback, 200);
  return () => window.clearTimeout(timer);
}
