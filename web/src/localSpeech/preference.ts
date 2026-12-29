const storageKey = "memoisle_local_speech_enabled";

/** 是否启用本地识别；默认关闭，非法值或存储受限时也视为关闭。 */
export function readLocalSpeechEnabled(): boolean {
  try {
    return localStorage.getItem(storageKey) === "1";
  } catch {
    return false;
  }
}

/** 保存开关，返回下次读取时实际会得到的值。 */
export function saveLocalSpeechEnabled(enabled: boolean): boolean {
  try {
    localStorage.setItem(storageKey, enabled ? "1" : "0");
    return enabled;
  } catch {
    return readLocalSpeechEnabled();
  }
}
