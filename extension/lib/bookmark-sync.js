const MAX_SYNCED_BOOKMARKS = 5000;
const BOOKMARK_SYNC_STATE_STORAGE_KEY = "memoisle_bookmark_sync_state";
let bookmarkSyncTimer = null;
let bookmarkFullSyncTimer = null;
let bookmarkRetryTimer = null;
let bookmarkSyncChain = Promise.resolve();
let bookmarkChangeSequence = 0;
const pendingBookmarkChanges = new Map();
const inFlightBookmarkChanges = new Map();

function enqueueBookmarkSync(operation) {
  bookmarkSyncChain = bookmarkSyncChain.then(operation, operation);
  return bookmarkSyncChain;
}

async function readBookmarkSyncState() {
  const stored = await chrome.storage.local.get(BOOKMARK_SYNC_STATE_STORAGE_KEY);
  const state = stored?.[BOOKMARK_SYNC_STATE_STORAGE_KEY];
  if (
    !state ||
    !Number.isInteger(state.revision) ||
    !Number.isInteger(state.totalCount) ||
    state.totalCount < 0
  ) {
    return null;
  }
  return {
    revision: state.revision,
    totalCount: state.totalCount,
    itemIds: Array.isArray(state.itemIds)
      ? state.itemIds.map((itemId) => String(itemId))
      : [],
  };
}

async function saveBookmarkSyncState(state) {
  await chrome.storage.local.set({
    [BOOKMARK_SYNC_STATE_STORAGE_KEY]: {
      revision: state.revision,
      totalCount: state.totalCount,
      itemIds: [...new Set(state.itemIds)].slice(0, MAX_SYNCED_BOOKMARKS),
    },
  });
}

async function clearBookmarkSyncState() {
  await chrome.storage.local.remove(BOOKMARK_SYNC_STATE_STORAGE_KEY);
}

function readBookmarkTree() {
  return new Promise((resolve, reject) => {
    chrome.bookmarks.getTree((nodes) => {
      const runtimeError = chrome.runtime.lastError;
      if (runtimeError) {
        reject(new Error(runtimeError.message));
        return;
      }
      resolve(nodes || []);
    });
  });
}

function flattenBookmarkTree(nodes) {
  const bookmarks = [];

  function visit(node, folderNames) {
    if (node?.url) {
      const pageUrl = String(node.url).trim();
      if (!pageUrl || pageUrl.length > 2048) {
        return;
      }
      bookmarks.push({
        client_item_id: `chrome:${String(node.id)}`.slice(0, 100),
        title: String(node.title || "").trim().slice(0, 300),
        url: pageUrl,
        folder_path: folderNames.join(" / ").slice(0, 1000) || null,
      });
      return;
    }

    const folderTitle = String(node?.title || "").trim();
    const nextFolders = folderTitle
      ? [...folderNames, folderTitle]
      : folderNames;
    for (const child of node?.children || []) {
      visit(child, nextFolders);
    }
  }

  for (const node of nodes || []) {
    visit(node, []);
  }
  return bookmarks;
}

async function performFullBookmarkSync(config = null) {
  const generationAtRead = bookmarkChangeSequence;
  const resolvedConfig = config || await readConfig();
  const allBookmarks = flattenBookmarkTree(await readBookmarkTree());
  const headers = await requestHeaders();
  const response = await fetch(`${resolvedConfig.apiBaseUrl}/browser-bookmarks/sync`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      extension_id: chrome.runtime.id,
      items: allBookmarks.slice(0, MAX_SYNCED_BOOKMARKS),
      total_count: allBookmarks.length,
    }),
  });
  if (!response.ok) {
    throw new Error(`书签完整同步失败（${response.status}）`);
  }
  const result = await response.json();
  if (!Number.isInteger(result.revision)) {
    // 兼容尚未升级的服务端，禁止继续用不可信游标发送增量。
    await clearBookmarkSyncState();
    return;
  }
  await saveBookmarkSyncState({
    revision: result.revision,
    totalCount: allBookmarks.length,
    itemIds: allBookmarks
      .slice(0, MAX_SYNCED_BOOKMARKS)
      .map((item) => item.client_item_id),
  });
  // 完整快照已经包含读树时之前发生的事件，读树之后的新事件继续保留。
  for (const [clientItemId, change] of pendingBookmarkChanges) {
    if (change.generation <= generationAtRead) {
      pendingBookmarkChanges.delete(clientItemId);
    }
  }
  persistPendingQueues();
}

async function syncBookmarks(config = null) {
  try {
    await enqueueBookmarkSync(() => performFullBookmarkSync(config));
  } catch {
    scheduleBookmarkRetry();
    // 书签同步失败不影响当前页捕获和 @网页 标签页同步。
  }
}

function scheduleBookmarkRetry() {
  if (bookmarkRetryTimer !== null) {
    return;
  }
  bookmarkRetryTimer = setTimeout(() => {
    bookmarkRetryTimer = null;
    void enqueueBookmarkSync(() => performFullBookmarkSync()).catch(() => {
      scheduleBookmarkRetry();
    });
  }, 5_000);
}

function scheduleFullBookmarkSync() {
  if (bookmarkSyncTimer !== null) {
    clearTimeout(bookmarkSyncTimer);
    bookmarkSyncTimer = null;
  }
  if (bookmarkFullSyncTimer !== null) {
    clearTimeout(bookmarkFullSyncTimer);
  }
  // 文件夹移动、批量导入或文件夹删除会影响多个后代路径，必须重建快照。
  bookmarkFullSyncTimer = setTimeout(() => {
    bookmarkFullSyncTimer = null;
    void enqueueBookmarkSync(() => performFullBookmarkSync()).catch(() => {
      scheduleBookmarkRetry();
    });
  }, 400);
}

function queueBookmarkChange(change) {
  const previous = pendingBookmarkChanges.get(change.client_item_id);
  bookmarkChangeSequence += 1;
  pendingBookmarkChanges.set(change.client_item_id, {
    ...change,
    generation: bookmarkChangeSequence,
    countDelta: (previous?.countDelta || 0) + (change.countDelta || 0),
  });
  persistPendingQueues();
  if (bookmarkFullSyncTimer !== null) {
    clearTimeout(bookmarkFullSyncTimer);
    bookmarkFullSyncTimer = null;
  }
  if (bookmarkSyncTimer !== null) {
    clearTimeout(bookmarkSyncTimer);
  }
  // 连续事件合并后再发送，避免一次拖拽产生大量请求。
  bookmarkSyncTimer = setTimeout(() => {
    bookmarkSyncTimer = null;
    void enqueueBookmarkSync(() => flushBookmarkChanges()).catch(() => {
      scheduleBookmarkRetry();
    });
  }, 400);
}

async function flushBookmarkChanges() {
  const batch = [...pendingBookmarkChanges.values()];
  if (batch.length === 0) {
    return;
  }
  for (const change of batch) {
    inFlightBookmarkChanges.set(change.client_item_id, change);
    if (pendingBookmarkChanges.get(change.client_item_id)?.generation === change.generation) {
      pendingBookmarkChanges.delete(change.client_item_id);
    }
  }
  try {
    const state = await readBookmarkSyncState();
    if (state === null) {
      await performFullBookmarkSync();
      return;
    }
    const totalCount = Math.max(
      0,
      state.totalCount + batch.reduce((sum, change) => sum + change.countDelta, 0),
    );
    const response = await fetch(`${(await readConfig()).apiBaseUrl}/browser-bookmarks/delta`, {
      method: "POST",
      headers: await requestHeaders(),
      body: JSON.stringify({
        extension_id: chrome.runtime.id,
        base_revision: state.revision,
        total_count: totalCount,
        changes: batch.map((change) => ({
          action: change.action,
          client_item_id: change.client_item_id,
          ...(change.item ? { item: change.item } : {}),
        })),
      }),
    });
    if (response.status === 404 || response.status === 409) {
      // 旧服务端或其他设备已推进版本时，以本地浏览器当前树为准重建。
      await performFullBookmarkSync();
      return;
    }
    if (!response.ok) {
      throw new Error(`书签增量同步失败（${response.status}）`);
    }
    const result = await response.json();
    if (!Number.isInteger(result.revision)) {
      await performFullBookmarkSync();
      return;
    }
    const itemIds = new Set(state.itemIds);
    batch.forEach((change) => {
      if (change.action === "remove") {
        itemIds.delete(change.client_item_id);
      } else {
        itemIds.add(change.client_item_id);
      }
    });
    await saveBookmarkSyncState({
      revision: result.revision,
      totalCount: Number.isInteger(result.total_count) ? result.total_count : totalCount,
      itemIds: [...itemIds],
    });
    // 服务端确认收到后才把这批从落盘队列里去掉。
  } catch (error) {
    // 网络故障时恢复未被更新事件覆盖的变更，稍后用完整快照重新校准。
    for (const change of batch) {
      const current = pendingBookmarkChanges.get(change.client_item_id);
      if (!current || current.generation < change.generation) {
        pendingBookmarkChanges.set(change.client_item_id, change);
      }
    }
    throw error;
  } finally {
    // 成功、失败（已放回待发队列）或改走完整同步，这批都不再算在途。
    for (const change of batch) {
      if (inFlightBookmarkChanges.get(change.client_item_id) === change) {
        inFlightBookmarkChanges.delete(change.client_item_id);
      }
    }
    persistPendingQueues();
  }
}

function scheduleBookmarkSync() {
  scheduleFullBookmarkSync();
}

function readBookmarkNode(id) {
  return new Promise((resolve, reject) => {
    chrome.bookmarks.get(String(id), (nodes) => {
      const runtimeError = chrome.runtime.lastError;
      if (runtimeError) {
        reject(new Error(runtimeError.message));
        return;
      }
      resolve(nodes?.[0] || null);
    });
  });
}

async function readBookmarkFolderPath(parentId) {
  const folderNames = [];
  let currentId = parentId;
  while (currentId) {
    const node = await readBookmarkNode(currentId);
    if (!node) {
      break;
    }
    const title = String(node.title || "").trim();
    if (title) {
      folderNames.unshift(title);
    }
    if (!node.parentId || node.parentId === node.id) {
      break;
    }
    currentId = node.parentId;
  }
  return folderNames.join(" / ").slice(0, 1_000) || null;
}

async function bookmarkInputFromNode(node) {
  if (!node?.url) {
    return null;
  }
  const url = String(node.url).trim();
  if (!url || url.length > 2_048) {
    return null;
  }
  return {
    client_item_id: `chrome:${String(node.id)}`.slice(0, 100),
    title: String(node.title || "").trim().slice(0, 300),
    url,
    folder_path: await readBookmarkFolderPath(node.parentId),
  };
}

async function queueBookmarkUpsert(id, node = null, countDelta = 0) {
  try {
    const resolvedNode = node?.url ? node : await readBookmarkNode(id);
    const item = await bookmarkInputFromNode(resolvedNode);
    if (!item) {
      // 文件夹标题变化会影响后代的路径，交给完整快照处理。
      scheduleFullBookmarkSync();
      return;
    }
    queueBookmarkChange({
      action: "upsert",
      client_item_id: item.client_item_id,
      item,
      countDelta,
    });
  } catch {
    scheduleFullBookmarkSync();
  }
}

async function queueBookmarkRemoval(id) {
  try {
    const state = await readBookmarkSyncState();
    const clientItemId = `chrome:${String(id)}`.slice(0, 100);
    if (!state || !state.itemIds.includes(clientItemId)) {
      // 未知 ID 可能是被删除的文件夹，无法只删除单个叶子节点。
      scheduleFullBookmarkSync();
      return;
    }
    queueBookmarkChange({
      action: "remove",
      client_item_id: clientItemId,
      countDelta: -1,
    });
  } catch {
    scheduleFullBookmarkSync();
  }
}
