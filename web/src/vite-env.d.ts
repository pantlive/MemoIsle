/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** 本地识别文件的自托管目录；留空时从上游固定版本下载。 */
  readonly VITE_LOCAL_SPEECH_BASE_URL?: string;
}
