// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getResourceClassificationState } from "../api";
import { useClassificationReviewCount } from "../classificationBadge";

vi.mock("../api", async (importOriginal) => ({
  ...await importOriginal<typeof import("../api")>(),
  getResourceClassificationState: vi.fn(),
}));

const mockedGetState = vi.mocked(getResourceClassificationState);

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  mockedGetState.mockReset();
  mockedGetState.mockResolvedValue({
    pending_count: 0,
    classified_count: 0,
    protected_count: 0,
    deferred_count: 0,
    review_count: 7,
    classified_retry_count: 0,
    folder_retry_count: 0,
    job: null,
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function Probe({ enabled }: { enabled: boolean }): React.ReactElement {
  const count = useClassificationReviewCount(enabled);
  return <span data-testid="count">{count}</span>;
}

describe("useClassificationReviewCount", () => {
  it("启用时拉一次待确认数", async () => {
    await act(async () => {
      root.render(<Probe enabled />);
    });

    expect(mockedGetState).toHaveBeenCalledTimes(1);
    expect(container.textContent).toBe("7");
  });

  it("关闭时不请求接口", async () => {
    await act(async () => {
      root.render(<Probe enabled={false} />);
    });

    expect(mockedGetState).not.toHaveBeenCalled();
    expect(container.textContent).toBe("0");
  });

  it("读取失败时保持原值，不抛错", async () => {
    mockedGetState.mockRejectedValue(new Error("offline"));

    await act(async () => {
      root.render(<Probe enabled />);
    });

    expect(container.textContent).toBe("0");
  });
});
