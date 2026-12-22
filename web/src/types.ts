export type MemoType = "word" | "resource" | "idea" | "image";
export type AuthProvider = "google" | "wechat" | "apple";

export interface AuthProviderInfo {
  provider: AuthProvider;
  label: string;
  enabled: boolean;
}

export interface AuthProvidersResponse {
  providers: AuthProviderInfo[];
  dev_login_available: boolean;
  email_login_enabled: boolean;
  invite_required: boolean;
}

export interface InvitationStatus {
  remaining: number;
  created_at: string | null;
  used_at: string | null;
  used_by_label: string | null;
}

export interface InvitationCreateResponse {
  code: string;
  created_at: string;
}

export interface AuthUser {
  id: string;
  email: string | null;
  email_verified: boolean;
  display_name: string;
  created_at: string;
  updated_at: string;
}

export interface AuthSession {
  access_token: string;
  token_type: string;
  expires_at: string;
  user: AuthUser;
}

export interface EmailRegisterResponse {
  user: AuthUser;
}
export type MemoStatus = "inbox" | "active" | "archived" | "trashed";
export type MemoSort =
  | "updated_desc"
  | "updated_asc"
  | "created_desc"
  | "created_asc"
  | "title_asc"
  | "title_desc"
  | "opened_desc"
  | "relevance";
export type ReviewFeedback = "forgot" | "fuzzy" | "remembered";
export interface WordLookupSense {
  index: number;
  part_of_speech: string | null;
  definition: string;
  example: string | null;
}

export interface WordLookupResponse {
  word: string;
  lemma: string;
  phonetic: string | null;
  us_audio_url: string | null;
  uk_audio_url: string | null;
  senses: WordLookupSense[];
  source_name?: string | null;
  source_url?: string | null;
}

export interface WordImportError {
  row: number;
  message: string;
}

export interface WordImportResponse {
  total_count: number;
  imported_count: number;
  duplicate_count: number;
  skipped_count: number;
  failed_count: number;
  errors: WordImportError[];
}

export type ResourceCategory = string;
export type ResourceCategoryRuleMatchType = "domain" | "url" | "text";
export type ResourceKind =
  | "article"
  | "video"
  | "course"
  | "tool"
  | "book"
  | "other";
export type ResourceReadingStatus =
  | "unread"
  | "reading"
  | "completed"
  | "archived";
export type ResourceProcessStatus =
  | "none"
  | "pending"
  | "processing"
  | "ready"
  | "failed";
export type ImageOcrStatus =
  | "none"
  | "pending"
  | "processing"
  | "ready"
  | "failed"
  | "disabled";
export type ImageOcrSource = "local" | "llm";
export type LinkHealthStatus =
  | "unchecked"
  | "healthy"
  | "redirected"
  | "changed"
  | "auth_required"
  | "temporary_failure"
  | "failed"
  | "ignored";
export type LinkHealthAction =
  | "retry"
  | "ignore"
  | "resume"
  | "adopt_redirect"
  | "update_url"
  | "update_metadata"
  | "delete";

export interface ResourceClassificationAssessment {
  status: "classified" | "uncertain";
  reason_code: string;
  confidence: number | null;
  threshold: number;
  candidates: Array<{ code: string; label: string; probability: number | null }>;
  input_source: "metadata" | "public_excerpt" | "image_ocr";
  input_excerpt: string | null;
  model: string;
  attempted_at: string;
  // 模型写下的判定依据；fallback_used 为 true 表示这条用了系统兜底分类。
  // reason_code 为 "no_match" 时表示所有自定义分类口径都不匹配。
  reason?: string;
  fallback_used?: boolean;
  // 对话模型列出的全部成立标签；Jev 定案后仍保留。
  proposed_categories?: Array<{ code: string; label: string; probability: number | null }>;
  // 书签导入的网页：原文件夹对应的分类以及 Jev 是否认可（kept 沿用、rejected 不符、unmapped 无对应分类）。
  bookmark_folder?: {
    folder: string;
    category_code: string | null;
    category_label: string | null;
    verdict: "kept" | "rejected" | "unmapped";
    confidence: number | null;
    // 原归类来自文件夹还是书签标签；对应关系来自 Jev 还是手动指定。
    kind?: "folder" | "tag";
    mapping_source?: "jev" | "manual";
  };
}

export type ResourceClassificationReviewAction = "adopt" | "keep" | "assign";

export interface ResourceClassificationConfirmation {
  action: ResourceClassificationReviewAction;
  confirmed_at: string;
  category_code: string | null;
  category_label: string | null;
}

export interface ResourceClassificationReviewItem {
  id: string;
  version: number;
  title: string;
  source_url: string;
  current_category_label: string | null;
  assessment: ResourceClassificationAssessment | null;
  candidates: Array<{ code: string; label: string; probability: number | null; available: boolean }>;
}

export interface ResourceClassificationReviewList {
  items: ResourceClassificationReviewItem[];
  total_count: number;
  limit: number;
  offset: number;
}

export interface ResourceClassificationReviewRequest {
  action: ResourceClassificationReviewAction;
  items: Array<{ memo_id: string; expected_version: number; candidate_code?: string }>;
  category_code?: string;
}

export interface ResourceClassificationReviewResult {
  updated_count: number;
  skipped_count: number;
  results: Array<{
    memo_id: string;
    status: "updated" | "skipped";
    reason: "missing" | "conflict" | "not_pending" | "no_candidate" | "category_unavailable" | null;
  }>;
}

export interface Memo {
  id: string;
  client_id: string;
  type: MemoType;
  title: string;
  body: string;
  source_url: string | null;
  source_title: string | null;
  resource_page_title: string | null;
  resource_description: string | null;
  // 大模型生成的用途简介；未配置模型或尚未生成时为空，旧接口可能不返回。
  resource_ai_summary?: string | null;
  resource_site_name: string | null;
  resource_favicon_url: string | null;
  resource_image_url: string | null;
  resource_metadata_status: ResourceProcessStatus;
  resource_metadata_error: string | null;
  resource_category: ResourceCategory | null;
  resource_category_label: string | null;
  resource_categories?: ResourceCategory[];
  resource_category_status: ResourceProcessStatus;
  resource_category_confidence: number | null;
  resource_category_source: string | null;
  resource_ai_classified_at: string | null;
  resource_ai_review_required: boolean;
  resource_text_excerpt?: string | null;
  resource_ai_assessment?: ResourceClassificationAssessment | null;
  resource_ai_confirmation_pending?: boolean;
  resource_ai_confirmation?: ResourceClassificationConfirmation | null;
  resource_kind: ResourceKind | null;
  resource_reading_status: ResourceReadingStatus | null;
  resource_auto_tags: string[];
  resource_last_enriched_at: string | null;
  resource_import_folder: string | null;
  resource_import_tags?: string[];
  resource_import_batch_id: string | null;
  ebook_provider: CloudProvider | null;
  ebook_file_id: string | null;
  ebook_path: string | null;
  ebook_share_url: string | null;
  ebook_format: string | null;
  ebook_size_bytes: number | null;
  ebook_snapshot: Record<string, unknown> | null;
  link_health_status: LinkHealthStatus;
  link_health_http_status: number | null;
  link_health_error: string | null;
  link_last_checked_at: string | null;
  link_last_success_at: string | null;
  link_next_check_at: string | null;
  link_consecutive_failures: number;
  link_effective_url: string | null;
  word_phonetic: string | null;
  word_us_audio_url: string | null;
  word_uk_audio_url: string | null;
  word_meaning: string | null;
  word_example: string | null;
  familiarity: number;
  review_count: number;
  last_review_at: string | null;
  next_review_at: string | null;
  audio_mime_type: string | null;
  audio_size_bytes: number | null;
  audio_duration_ms: number | null;
  image_mime_type: string | null;
  image_size_bytes: number | null;
  image_width: number | null;
  image_height: number | null;
  image_hash: string | null;
  image_ocr_text: string | null;
  image_ocr_status: ImageOcrStatus;
  image_ocr_error: string | null;
  image_ocr_source: ImageOcrSource | null;
  image_auto_tags: string[];
  image_ocr_updated_at: string | null;
  transcript: string | null;
  transcript_status: string;
  tags: string[];
  collections: string[];
  starred: boolean;
  // 网页资料的打开统计，快速访问按它排序；不随版本号变化。
  resource_open_count: number;
  resource_last_opened_at: string | null;
  // 用户从快速访问移除后仍继续计数。
  resource_quick_access_hidden: boolean;
  status: MemoStatus;
  deleted_at: string | null;
  version: number;
  created_at: string;
  updated_at: string;
  /** 只有带关键词的列表查询才返回：命中的关键词、来源字段和上下文片段。 */
  search_match?: MemoSearchMatch | null;
  /** 多图：按顺序排列，恰好一张封面；旧服务端不返回时视为只有 image_* 那一张。 */
  images?: MemoImage[];
}

export type MemoSearchSource =
  | "title"
  | "content"
  | "ocr"
  | "transcript"
  | "word"
  | "summary"
  | "link"
  | "tags";

export interface MemoSearchMatch {
  tokens: string[];
  sources: MemoSearchSource[];
  snippets: { source: MemoSearchSource; text: string }[];
}

export interface MemoImage {
  id: string;
  position: number;
  is_cover: boolean;
  mime_type: string;
  size_bytes: number;
  width: number | null;
  height: number | null;
  sha256: string | null;
  ocr_text: string | null;
  ocr_status: string;
  ocr_error: string | null;
  ocr_source: string | null;
  auto_tags: string[];
}

export type DuplicateKind = "image" | "url" | "word";

export interface DuplicateItem {
  id: string;
  type: MemoType;
  title: string;
  body_excerpt: string;
  source_url: string | null;
  tags: string[];
  collections: string[];
  resource_category: string | null;
  resource_category_label: string | null;
  resource_categories: string[];
  word_meaning: string | null;
  image_size_bytes: number | null;
  starred: boolean;
  version: number;
  created_at: string | null;
  updated_at: string | null;
}

export interface DuplicateGroup {
  kind: DuplicateKind;
  key: string;
  count: number;
  items: DuplicateItem[];
}

export interface DuplicateGroupList {
  groups: DuplicateGroup[];
  total_count: number;
  counts: Record<DuplicateKind, number>;
  offset: number;
  limit: number;
}

export type DuplicateAction = "merge" | "keep" | "ignore" | "delete";

export interface DuplicateResolveResult {
  action: DuplicateAction;
  kept_id: string | null;
  trashed_ids: string[];
  deleted_ids: string[];
}

export type StorageFileKind = "audio" | "image" | "attachment";

export interface StorageLargeFile {
  kind: StorageFileKind;
  size_bytes: number;
  memo_id: string | null;
  image_id: string | null;
  forget_item_id: string | null;
  attachment_id: string | null;
  title: string;
  name: string | null;
  trashed: boolean;
  version: number | null;
}

export interface StorageUsage {
  generated_at: string;
  total_bytes: number;
  categories: Record<StorageFileKind, { bytes: number; count: number }>;
  trash: { bytes: number; count: number; retention_days: number };
  duplicates: {
    image_bytes: number;
    image_group_count: number;
    attachment_bytes: number;
    attachment_group_count: number;
    total_bytes: number;
  };
  quota: {
    quota_bytes: number | null;
    used_ratio: number | null;
    warning_ratio: number;
    warning: "near_limit" | "exceeded" | null;
  };
  large_files: StorageLargeFile[];
}

export type BackupAlertCode =
  | "not_configured"
  | "never_backed_up"
  | "stale"
  | "verify_failed"
  | "backup_failed"
  | "drill_failed";

export interface BackupStatus {
  configured: boolean;
  interval_hours: number;
  keep: number;
  include_media: boolean;
  drill_interval_days: number;
  backup_count: number;
  last_backup: {
    name: string;
    created_at: string | null;
    size_bytes: number | null;
    file_count: number | null;
    missing_keys: string[] | null;
    verified: boolean | null;
    verified_at: string | null;
    verify_error: string | null;
  } | null;
  last_failure: { at: string | null; message: string } | null;
  last_drill: {
    at: string | null;
    ok: boolean;
    message: string | null;
    backup: string | null;
    memo_count?: number;
  } | null;
  alerts: { code: BackupAlertCode; level: "warning" | "error" }[];
}

export interface MemoListResponse {
  items: Memo[];
  total_count: number;
}

export type MemoBatchAction = "trash" | "restore" | "permanent";
export type ImageOrganizationAction = "ocr" | "classify" | "ocr_classify";
export interface ImageOrganizationState {
  pending_ocr_count: number;
  pending_classification_count: number;
  duplicate_group_count: number;
  job: { id: string; action: ImageOrganizationAction; status: "pending" | "processing" | "completed" | "failed";
    total_count: number; processed_count: number; succeeded_count: number; failed_count: number; skipped_count: number; error: string | null } | null;
}
export interface ImageDuplicateList {
  groups: Array<{ image_hash: string; count: number; items: Array<{ id: string; title: string; version: number }> }>;
  total_count: number;
  limit: number;
  offset: number;
}
export interface MemoBatchResult {
  updated_count: number;
  skipped_count: number;
  results: Array<{ memo_id: string; status: "updated" | "skipped"; reason: "missing" | "conflict" | "not_applicable" | null }>;
}

export interface MemoCounts {
  total_count: number;
  word_count: number;
  resource_count: number;
  idea_count: number;
  image_count: number;
  inbox_count: number;
}

export interface ReviewQueueResponse {
  items: Memo[];
  word_count: number;
  resource_count: number;
  idea_count: number;
  daily_limit: number;
  scheduled_count: number;
}

export interface ReviewSettings {
  daily_limit: number;
  intervals_days: number[];
}

export interface ResourceCategoryOption {
  id: string | null;
  code: ResourceCategory;
  name: string;
  description: string | null;
  // 分类口径、属于与不属于的例子，是模型判定的主要依据。
  definition?: string | null;
  include_examples?: string | null;
  exclude_examples?: string | null;
  is_system: boolean;
  is_active: boolean;
  version: number;
  parent_code?: string | null;
  depth?: number;
  path?: string;
}

export interface ResourceCategoryRule {
  id: string;
  name: string;
  category_code: ResourceCategory;
  category_label: string;
  match_type: ResourceCategoryRuleMatchType;
  pattern: string;
  priority: number;
  enabled: boolean;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface ResourceCategoryCreateRequest {
  name: string;
  description?: string;
  parent_code?: string;
  definition?: string | null;
  include_examples?: string | null;
  exclude_examples?: string | null;
}

export interface ResourceCategorySuggestion {
  name: string;
  description: string | null;
  parent_code: string | null;
  existing_code?: string | null;
  examples?: string[];
}

export type ResourceCategoryGenerateMode = "subcategories" | "top_level";

export interface ResourceCategoryGenerateResponse {
  model: string;
  categories: ResourceCategorySuggestion[];
}

export interface ResourceCategoryUpdateRequest {
  expected_version: number;
  name?: string;
  description?: string | null;
  definition?: string | null;
  include_examples?: string | null;
  exclude_examples?: string | null;
  is_active?: boolean;
  parent_code?: string | null;
}

export interface ResourceCategoryRuleCreateRequest {
  name?: string;
  category_code: ResourceCategory;
  match_type: ResourceCategoryRuleMatchType;
  pattern: string;
  priority?: number;
  enabled?: boolean;
}

export interface ResourceCategoryRuleUpdateRequest {
  expected_version: number;
  name?: string;
  category_code?: ResourceCategory;
  match_type?: ResourceCategoryRuleMatchType;
  pattern?: string;
  priority?: number;
  enabled?: boolean;
}

export interface MemoCreateRequest {
  client_id: string;
  type: MemoType;
  title?: string;
  body: string;
  /** 会议转写；创建时一起提交，上传音频不会覆盖。 */
  transcript?: string | null;
  source_url?: string;
  source_title?: string;
  word_phonetic?: string;
  word_meaning?: string;
  word_example?: string;
  allow_duplicate?: boolean;
  tags: string[];
  collections?: string[];
  resource_kind?: ResourceKind;
  resource_reading_status?: ResourceReadingStatus;
  starred?: boolean;
}

export interface MemoUpdateRequest {
  expected_version: number;
  type?: MemoType;
  title?: string;
  body?: string;
  source_url?: string;
  source_title?: string;
  word_phonetic?: string;
  word_meaning?: string;
  word_example?: string;
  resource_category?: ResourceCategory;
  resource_categories?: ResourceCategory[];
  resource_kind?: ResourceKind;
  resource_reading_status?: ResourceReadingStatus;
  tags?: string[];
  collections?: string[];
  starred?: boolean;
  status?: MemoStatus;
}

export interface BookmarkInput {
  client_item_id: string;
  title: string;
  url: string;
  folder_path?: string | null;
  // Firefox 书签的 TAGS 属性；Chrome/Edge 没有标签。
  tags?: string[];
}

export interface BrowserBookmarkSnapshot {
  extension_connected: boolean;
  synced_at: string | null;
  total_count: number;
  truncated: boolean;
  items: BookmarkInput[];
}

export interface BookmarkPreviewItem {
  client_item_id: string;
  title: string;
  url: string;
  normalized_url: string | null;
  folder_path: string | null;
  status: "valid" | "duplicate" | "invalid";
  existing_memo_id: string | null;
  error_code: string | null;
}

export interface BookmarkImportPreview {
  total_count: number;
  valid_count: number;
  duplicate_count: number;
  invalid_count: number;
  items: BookmarkPreviewItem[];
}

export interface BookmarkImportItem {
  client_item_id: string;
  title: string;
  source_url: string;
  normalized_url: string;
  folder_path: string | null;
  status: string;
  memo_id: string | null;
  existing_memo_id: string | null;
  error_code: string | null;
}

export interface BookmarkImportBatch {
  id: string;
  status: string;
  total_count: number;
  valid_count: number;
  duplicate_count: number;
  invalid_count: number;
  imported_count: number;
  failed_count: number;
  created_at: string;
  updated_at: string;
  undone_at: string | null;
  items: BookmarkImportItem[];
}

export interface BrowserCaptureContext {
  page_url: string;
  page_title: string;
  favicon_url: string | null;
  nonce: string;
}

export interface BrowserOpenTab {
  id: string;
  tab_id: number;
  window_id: number | null;
  page_url: string;
  page_title: string;
  favicon_url: string | null;
  last_seen_at: string;
}

export interface BrowserOpenTabListResponse {
  items: BrowserOpenTab[];
}

export interface BrowserHistoryEntry {
  id: string;
  page_url: string;
  page_title: string;
  favicon_url: string | null;
  visit_count: number;
  first_visited_at: string;
  last_visited_at: string;
  /** 该网址已在资料库中时给出对应条目 ID。 */
  saved_memo_id: string | null;
  /** 这条记录来自哪台设备。 */
  device_id: string;
  device_name: string;
}

/** 一台同步过浏览历史的设备。 */
export interface BrowserHistoryDevice {
  device_id: string;
  device_name: string;
  total_count: number;
  synced_at: string;
  /** 指纹相同、疑似同一台机器的另一台设备；由用户确认是否合并。 */
  possible_same_device_id: string | null;
}

/** 同一天的浏览历史，前端按块渲染。 */
export interface BrowserHistoryDayGroup {
  /** 本地日期 YYYY-MM-DD。 */
  date: string;
  count: number;
  items: BrowserHistoryEntry[];
}

export interface BrowserHistoryListResponse {
  extension_connected: boolean;
  synced_at: string | null;
  total_count: number;
  items: BrowserHistoryEntry[];
  /** 按日期分块的同批条目。 */
  days: BrowserHistoryDayGroup[];
  /** 实际生效的搜索窗口；null 表示不限时间（全部历史）。 */
  window_days: number | null;
  /** 账号是否已在设置里打开「搜索更久的历史」。 */
  extended_search_enabled: boolean;
  /** 本页条数、本页起点、是否还有下一页、下一页起点。 */
  page_size: number;
  offset: number;
  has_more: boolean;
  next_offset: number | null;
  /** 深翻页用的游标；有它就优先用它翻下一页。 */
  next_cursor: string | null;
  /** 同步过历史的所有设备，用于按设备筛选。 */
  devices: BrowserHistoryDevice[];
  /** 本次查询应用的设备筛选；null 表示已合并所有设备。 */
  device_id: string | null;
}

export interface BrowserHistorySettings {
  extended_search_enabled: boolean;
}

export interface LinkHealthCenter {
  items: Memo[];
  counts: Record<LinkHealthStatus, number> & { review_pending?: number };
  settings: LinkHealthSettings;
}

export interface LinkHealthSettings {
  enabled: boolean;
  interval_hours: number;
  paused_sites: string[];
}

export type CloudProvider = "aliyun" | "baidu";

export type ModelProvider = "deepseek" | "jev";

interface LocalModelSetting {
  local_enabled?: boolean;
  local_base_url?: string | null;
  local_model?: string | null;
}

export interface ModelSetting extends LocalModelSetting {
  provider: ModelProvider;
  model: string;
  base_url: string;
  default_base_url: string;
  custom_base_url: string | null;
  enabled: boolean;
  has_api_key: boolean;
  key_hint: string;
  credential_source: "account" | "environment" | "none";
  has_custom_settings: boolean;
  error: string | null;
  min_confidence: number;
  default_min_confidence: number;
}

export interface ModelSettingUpdate extends LocalModelSetting {
  model: string;
  enabled: boolean;
  api_key?: string;
  base_url?: string | null;
  /** 留空（null）恢复服务器默认阈值。 */
  min_confidence?: number | null;
}

export interface ModelConnectionResult {
  provider: ModelProvider;
  model: string;
  message: string;
}

export type WordTranslationProvider = "youdao" | "deepseek" | "jev" | "openai" | "mymemory";
export type TextTranslationProvider = "deepseek" | "jev" | "openai" | "mymemory";

export interface TranslationSetting {
  word_provider: WordTranslationProvider;
  text_provider: TextTranslationProvider;
}

/** MyMemory 免密钥翻译渠道；邮箱选填，会随翻译请求发给上游。 */
export interface TranslationMyMemorySetting {
  email: string | null;
}

export interface TranslationMyMemoryTestResult {
  translation: string;
  message: string;
}

export type OpenAIApiMode = "chat" | "responses";

/** 划词翻译专用的 OpenAI 兼容服务；不返回密钥。 */
export interface TranslationOpenAISetting {
  api_mode: OpenAIApiMode;
  /** 以「#」结尾表示请求时原样使用该地址。 */
  base_url: string | null;
  model: string | null;
  text_prompt: string | null;
  default_text_prompt: string;
  has_api_key: boolean;
  key_hint: string;
  resolved_endpoint: string | null;
  error?: string | null;
}

export interface TranslationOpenAIUpdate {
  api_mode: OpenAIApiMode;
  base_url: string | null;
  /** 留空保留已保存的密钥（更换服务地址时除外）。 */
  api_key?: string;
  /** 未填新密钥时清除已保存的密钥，用于免鉴权服务。 */
  clear_api_key?: boolean;
  model: string | null;
  text_prompt: string | null;
}

export interface TranslationOpenAIModelsRequest {
  base_url?: string | null;
  api_key?: string;
  /** 忽略已保存的密钥，按免鉴权方式请求。 */
  clear_api_key?: boolean;
}

export interface TranslationOpenAITestResult {
  model: string;
  endpoint: string;
  translation: string;
  message: string;
}


export interface ResourceClassificationJob {
  id: string;
  status: "pending" | "processing" | "completed" | "failed";
  model: string;
  automatic: boolean;
  total_count: number;
  processed_count: number;
  succeeded_count: number;
  failed_count: number;
  skipped_count: number;
  error: string | null;
  error_code: string | null;
  retry_count: number;
  retry_limit: number;
  next_retry_at: string | null;
  created_at: string;
  finished_at: string | null;
}

export interface ResourceClassificationState {
  pending_count: number;
  classified_count: number;
  protected_count: number;
  deferred_count: number;
  review_count: number;
  classified_retry_count: number;
  folder_retry_count: number;
  job: ResourceClassificationJob | null;
}

export interface CloudAccount {
  id: string;
  provider: CloudProvider;
  display_name: string;
  credential_hint: string;
  default_folder: string;
  status: string;
  last_checked_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface CloudAccountCreateRequest {
  provider: CloudProvider;
  credential: string;
  default_folder?: string | null;
}

export type EbookJobMode = "transfer" | "upload";

export type EbookJobStatus = "pending" | "running" | "success" | "failed";

export interface EbookJob {
  id: string;
  memo_id: string | null;
  source_url: string;
  provider: CloudProvider;
  mode: EbookJobMode;
  status: EbookJobStatus;
  progress: number;
  stage: string;
  target_folder: string;
  cloud_file_id: string | null;
  cloud_path: string | null;
  error: string | null;
  attempts: number;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
}

export interface EbookJobCreateRequest {
  url: string;
  provider?: CloudProvider | null;
  share_password?: string | null;
  target_folder?: string | null;
  tags?: string[];
  collections?: string[];
  note?: string | null;
}

export interface BookmarkFolderMapping {
  key: string;
  kind: "folder" | "tag";
  text: string;
  page_count: number;
  // pending 还没判断；mapped 对应到分类；unmapped 没有对应分类或设为不沿用。
  status: "pending" | "mapped" | "unmapped";
  source: "jev" | "manual" | null;
  category_code: string | null;
  category_label: string | null;
  confidence: number | null;
}

export interface BookmarkFolderMappingList {
  items: BookmarkFolderMapping[];
  categories: Array<{ code: string; label: string }>;
  pending_count: number;
  page_count: number;
  retry_count: number;
}

export interface WeeklySummary {
  since: string;
  until: string;
  created_total: number;
  created_by_type: Partial<Record<MemoType, number>>;
  reviewed_words: number;
  opened_resources: number;
  inbox_remaining: number;
  top_tags: { tag: string; count: number }[];
  highlights: Memo[];
  /** 长期未查看的推荐；旧服务端不返回时为空。 */
  stale_days?: number;
  stale_recommendations?: Memo[];
}

export type LedgerKind = "income" | "expense";

/** 记账流水的可编辑字段；金额以分为单位的正整数。 */
export interface LedgerEntryInput {
  kind: LedgerKind;
  amount_cents: number;
  currency: string;
  /** 本地日期 YYYY-MM-DD。 */
  occurred_on: string;
  category: string;
  account: string | null;
  note: string | null;
  /** 和分类分开，一笔可以挂多个，例如「纽约旅游」。 */
  tags: string[];
}

export interface LedgerEntry extends LedgerEntryInput {
  id: string;
  version: number;
  created_at: string;
  updated_at: string;
}

/** 一句话记账的识别方式：llm 为服务端配置的本地大模型，rule 为固定规则。 */
export type LedgerParsedBy = "llm" | "rule";

/** 一句话记下的一笔，附带识别方式。 */
export interface LedgerQuickResult extends LedgerEntry {
  parsed_by: LedgerParsedBy;
}

/** 中转的两端：Web 网页或 Android 手机。 */
export type RelayDevice = "web" | "android";

/**
 * 一条待接收的中转内容。服务端只在内存里暂放，10 分钟内可重复获取。
 * 文本直接带上 text，文件需要再调下载接口；到期或主动忽略后删除。
 */
export interface RelayItem {
  id: string;
  kind: "text" | "file";
  source: RelayDevice;
  target: RelayDevice;
  filename: string | null;
  mime_type: string | null;
  size: number;
  created_at: string;
  expires_at: string;
  /** 剩余有效秒数，倒计时以它为准，不受两端时钟偏差影响。 */
  expires_in: number;
  text: string | null;
}

/** 图片识别方式：vision 本地视觉模型，llm 为 OCR 后的本地文本模型，rule 为规则。 */
export type LedgerImageParsedBy = "vision" | "llm" | "rule";

/** 图片识别出的草稿，尚未写入。 */
export interface LedgerImageDraft extends LedgerEntryInput {
  parsed_by: LedgerImageParsedBy;
}

export interface LedgerCurrencyTotal {
  currency: string;
  income_cents: number;
  expense_cents: number;
  balance_cents: number;
  entry_count: number;
}

/** 某一天、某一币种的收入、支出和结余。日期为 YYYY-MM-DD。 */
export interface LedgerDailyTotal {
  date: string;
  currency: string;
  income_cents: number;
  expense_cents: number;
  balance_cents: number;
  entry_count: number;
}

export interface LedgerCategoryTotal {
  currency: string;
  kind: LedgerKind;
  category: string;
  amount_cents: number;
  entry_count: number;
}

/** 月度汇总：不同币种分开统计，不做汇率折算。 */
export interface LedgerSummary {
  month: string;
  totals: LedgerCurrencyTotal[];
  categories: LedgerCategoryTotal[];
}

export interface LedgerCategoryUsage {
  kind: LedgerKind;
  category: string;
  entry_count: number;
}

/** 一个标签跨月份的使用情况和各币种收支。 */
export interface LedgerTagUsage {
  tag: string;
  entry_count: number;
  /** 最早一笔的日期 YYYY-MM-DD。 */
  first_on: string;
  /** 最近一笔的日期 YYYY-MM-DD。 */
  last_on: string;
  totals: LedgerCurrencyTotal[];
}

/** 服务端可选功能标识。 */
export type ServerCapabilityKey =
  | "image_ocr"
  | "speech_transcription"
  | "tts"
  | "meeting_summary"
  | "resource_summary";

export type ServerCapabilityStatus =
  | "available"
  | "disabled"
  | "unavailable"
  | "not_implemented";

/** 单项服务端功能的可用状态；reason 只写缺少的配置项或依赖名。 */
export interface ServerCapability {
  key: ServerCapabilityKey;
  supported: boolean;
  status: ServerCapabilityStatus;
  reason: string;
}

export interface ServerCapabilitiesResponse {
  capabilities: ServerCapability[];
}
