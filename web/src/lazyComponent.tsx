import {
  type ComponentProps,
  type ComponentType,
  lazy,
  type ReactNode,
  Suspense,
} from "react";

/**
 * 按需加载的组件：首次渲染时才下载对应代码块，并自带 Suspense 边界。
 *
 * 对话框、密码库这类「点开才用」的界面不必进首屏包；调用处的 JSX 不用改，
 * 也不会因为某个块还在下载而让整个工作台显示 fallback。
 *
 * 返回的组件上带一个 `preload()`：在真正用到之前先把代码块下载好
 * （例如鼠标悬停在入口上、或空闲时预取常用面板），用户点击时就不用等。
 * `preload()` 与首次渲染共用同一个 Promise，重复调用不会重复下载；
 * 加载失败时 `preload()` 会把错误抛给调用方，渲染时则交给错误边界。
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface LazyComponent<T extends ComponentType<any>> {
  (props: ComponentProps<T>): ReactNode;
  /** 提前下载代码块；重复调用只触发一次真正的加载。 */
  preload(): Promise<void>;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazyComponent<T extends ComponentType<any>>(
  loader: () => Promise<{ default: T }>,
  fallback: ReactNode = null,
): LazyComponent<T> {
  // 加载只发起一次：预加载与首次渲染共享这个 Promise。
  let pending: Promise<{ default: T }> | null = null;
  const load = (): Promise<{ default: T }> => {
    if (!pending) {
      const request = loader();
      pending = request;
      // 兜住「没人渲染」的失败，避免出现未处理的 Promise 拒绝；
      // 真正需要这个错误的调用方（渲染、preload）仍会拿到被拒绝的 Promise。
      void request.catch(() => undefined);
    }
    return pending;
  };
  const LazyInner = lazy(load);
  function LazyBoundary(props: ComponentProps<T>) {
    return (
      <Suspense fallback={fallback}>
        <LazyInner {...props} />
      </Suspense>
    );
  }
  LazyBoundary.preload = () => load().then(() => undefined);
  return LazyBoundary as unknown as LazyComponent<T>;
}
