import extensionManifest from "../../extension/manifest.json";

export type InstalledExtensionVersion = string | "legacy";

export const EXTENSION_UPDATE_DISMISSED_STORAGE_KEY =
  "memoisle_extension_update_dismissed";

export function compareExtensionVersions(left: string, right: string): number {
  const leftParts = left.split(".");
  const rightParts = right.split(".");
  const partCount = Math.max(leftParts.length, rightParts.length);

  for (let index = 0; index < partCount; index += 1) {
    const leftPart = leftParts[index] ?? "0";
    const rightPart = rightParts[index] ?? "0";
    const leftNumber = /^\d+$/.test(leftPart) ? Number(leftPart) : 0;
    const rightNumber = /^\d+$/.test(rightPart) ? Number(rightPart) : 0;
    if (leftNumber !== rightNumber) {
      return leftNumber < rightNumber ? -1 : 1;
    }
  }
  return 0;
}

export function latestExtensionVersion(): string {
  return extensionManifest.version;
}

export function shouldPromptExtensionUpdate(
  installed: InstalledExtensionVersion,
  dismissedVersion: string | null,
): boolean {
  const latest = latestExtensionVersion();
  if (dismissedVersion === latest) {
    return false;
  }
  return installed === "legacy" || compareExtensionVersions(installed, latest) < 0;
}

export function readDismissedExtensionUpdateVersion(): string | null {
  try {
    return globalThis.localStorage?.getItem(
      EXTENSION_UPDATE_DISMISSED_STORAGE_KEY,
    ) ?? null;
  } catch {
    return null;
  }
}

export function dismissExtensionUpdate(version: string): void {
  try {
    globalThis.localStorage?.setItem(
      EXTENSION_UPDATE_DISMISSED_STORAGE_KEY,
      version,
    );
  } catch {
    // Storage may be disabled; the banner can still be dismissed for this render.
  }
}
