"""拆分服务、schemas、models 后的导入兼容与 OpenAPI 稳定性。"""

from __future__ import annotations

import importlib
import json
import pkgutil
from pathlib import Path
from typing import get_args

import app
import app.attachment_service as attachment_service
import app.review_service as review_service
import app.service as service
import app.trash_service as trash_service
from app.main import create_app
from app.models import Memo, MemoStatus, MemoType, utc_now
from app.schemas import (
    LEDGER_NOTE_MAX_LENGTH,
    LedgerKind,
    MemoCreate,
    MemoRead,
    ReviewSettingsUpdate,
    VaultItemCreate,
)

OPENAPI_SNAPSHOT = Path("/tmp/memoisle-openapi-before.json")

EXPECTED_PATHS: dict[str, tuple[str, ...]] = {
    "/api/v1/admin/backup/drill": ("post",),
    "/api/v1/admin/backup/run": ("post",),
    "/api/v1/admin/backup/status": ("get",),
    "/api/v1/admin/backup/verify": ("post",),
    "/api/v1/admin/me": ("get",),
    "/api/v1/android/download": ("get", "head"),
    "/api/v1/android/latest": ("get",),
    "/api/v1/auth/invitations": ("get", "post"),
    "/api/v1/auth/login": ("post",),
    "/api/v1/auth/logout": ("post",),
    "/api/v1/auth/me": ("get",),
    "/api/v1/auth/password-change": ("post",),
    "/api/v1/auth/password-reset": ("post",),
    "/api/v1/auth/password-reset/request": ("post",),
    "/api/v1/auth/providers": ("get",),
    "/api/v1/auth/register": ("post",),
    "/api/v1/auth/verification-code": ("post",),
    "/api/v1/auth/verify-email": ("post",),
    "/api/v1/auth/verify-email/request": ("post",),
    "/api/v1/auth/{provider}/authorize": ("get",),
    "/api/v1/auth/{provider}/callback": ("get", "post"),
    "/api/v1/bookmark-imports": ("post",),
    "/api/v1/bookmark-imports/preview": ("post",),
    "/api/v1/bookmark-imports/{batch_id}": ("get",),
    "/api/v1/bookmark-imports/{batch_id}/retry": ("post",),
    "/api/v1/bookmark-imports/{batch_id}/undo": ("post",),
    "/api/v1/browser-bookmarks/current": ("get",),
    "/api/v1/browser-bookmarks/delta": ("post",),
    "/api/v1/browser-bookmarks/sync": ("post",),
    "/api/v1/browser-captures": ("post",),
    "/api/v1/browser-captures/exchange": ("post",),
    "/api/v1/browser-extension/download": ("get",),
    "/api/v1/browser-history": ("delete", "get"),
    "/api/v1/browser-history/devices/{device_id}": ("delete", "patch"),
    "/api/v1/browser-history/devices/{device_id}/merge": ("post",),
    "/api/v1/browser-history/settings": ("get", "patch"),
    "/api/v1/browser-history/sync": ("post",),
    "/api/v1/browser-tabs/open": ("get",),
    "/api/v1/browser-tabs/sync": ("post",),
    "/api/v1/cloud-accounts": ("get", "post"),
    "/api/v1/cloud-accounts/{account_id}": ("delete",),
    "/api/v1/cloud-accounts/{account_id}/verify": ("post",),
    "/api/v1/duplicates": ("get",),
    "/api/v1/duplicates/ignored": ("delete",),
    "/api/v1/duplicates/resolve": ("post",),
    "/api/v1/ebooks/jobs": ("get", "post"),
    "/api/v1/ebooks/jobs/{job_id}": ("get",),
    "/api/v1/ebooks/jobs/{job_id}/retry": ("post",),
    "/api/v1/exports/csv": ("get",),
    "/api/v1/exports/json": ("get",),
    "/api/v1/exports/markdown": ("get",),
    "/api/v1/forget/items": ("get", "post"),
    "/api/v1/forget/items/{item_id}": ("delete", "put"),
    "/api/v1/forget/items/{item_id}/attachments": ("post",),
    "/api/v1/forget/items/{item_id}/attachments/{attachment_id}": (
        "delete",
        "get",
    ),
    "/api/v1/health": ("get",),
    "/api/v1/images/duplicates": ("get",),
    "/api/v1/images/duplicates/{image_hash}": ("get",),
    "/api/v1/images/organization": ("get", "post"),
    "/api/v1/images/organization/resume": ("post",),
    "/api/v1/imports": ("post",),
    "/api/v1/ledger/categories": ("get",),
    "/api/v1/ledger/daily": ("get",),
    "/api/v1/ledger/entries": ("get", "post"),
    "/api/v1/ledger/entries/{entry_id}": ("delete", "put"),
    "/api/v1/ledger/image/recognize": ("post",),
    "/api/v1/ledger/quick": ("post",),
    "/api/v1/ledger/summary": ("get",),
    "/api/v1/ledger/tags": ("get",),
    "/api/v1/ledger/totals": ("get",),
    "/api/v1/meeting/summary": ("post",),
    "/api/v1/memos": ("get", "post"),
    "/api/v1/memos/batch": ("post",),
    "/api/v1/memos/counts": ("get",),
    "/api/v1/memos/trash": ("delete",),
    "/api/v1/memos/trash/restore": ("post",),
    "/api/v1/memos/{memo_id}": ("delete", "get", "patch"),
    "/api/v1/memos/{memo_id}/audio": ("get", "post"),
    "/api/v1/memos/{memo_id}/image": ("get", "post"),
    "/api/v1/memos/{memo_id}/image/ocr": ("post",),
    "/api/v1/memos/{memo_id}/image/thumbnail": ("get",),
    "/api/v1/memos/{memo_id}/images": ("post",),
    "/api/v1/memos/{memo_id}/images/order": ("put",),
    "/api/v1/memos/{memo_id}/images/{image_id}": ("delete", "get"),
    "/api/v1/memos/{memo_id}/images/{image_id}/ocr": ("post",),
    "/api/v1/memos/{memo_id}/images/{image_id}/thumbnail": ("get",),
    "/api/v1/memos/{memo_id}/permanent": ("delete",),
    "/api/v1/memos/{memo_id}/restore": ("post",),
    "/api/v1/model-settings": ("get",),
    "/api/v1/model-settings/{provider}": ("delete", "put"),
    "/api/v1/model-settings/{provider}/test": ("post",),
    "/api/v1/relay/file": ("post",),
    "/api/v1/relay/inbox": ("get",),
    "/api/v1/relay/items/{item_id}": ("delete",),
    "/api/v1/relay/items/{item_id}/download": ("get",),
    "/api/v1/relay/items/{item_id}/preview": ("get",),
    "/api/v1/relay/text": ("post",),
    "/api/v1/resource-categories": ("get", "post"),
    "/api/v1/resource-categories/generate": ("post",),
    "/api/v1/resource-categories/{category_id}": ("delete", "patch"),
    "/api/v1/resource-category-rules": ("get", "post"),
    "/api/v1/resource-category-rules/{rule_id}": ("delete", "patch"),
    "/api/v1/resource-classification": ("get", "post"),
    "/api/v1/resource-classification/classified/retry": ("post",),
    "/api/v1/resource-classification/folders": ("get",),
    "/api/v1/resource-classification/folders/map": ("post",),
    "/api/v1/resource-classification/folders/override": ("put",),
    "/api/v1/resource-classification/folders/retry": ("post",),
    "/api/v1/resource-classification/resume": ("post",),
    "/api/v1/resource-classification/review": ("get",),
    "/api/v1/resource-classification/review/confirm": ("post",),
    "/api/v1/resource-classification/review/retry": ("post",),
    "/api/v1/resources/link-health": ("get",),
    "/api/v1/resources/link-health/settings": ("patch",),
    "/api/v1/resources/link-health/site-pauses": ("post",),
    "/api/v1/resources/quick-access": ("get",),
    "/api/v1/resources/recent-tags": ("get",),
    "/api/v1/resources/{memo_id}/enrich": ("post",),
    "/api/v1/resources/{memo_id}/link-checks": ("post",),
    "/api/v1/resources/{memo_id}/link-health-actions": ("post",),
    "/api/v1/resources/{memo_id}/open": ("post",),
    "/api/v1/resources/{memo_id}/quick-access": ("put",),
    "/api/v1/review-queue": ("get",),
    "/api/v1/review-queue/{memo_id}/skip": ("post",),
    "/api/v1/review-settings": ("get", "patch"),
    "/api/v1/review/random": ("get",),
    "/api/v1/review/weekly-summary": ("get",),
    "/api/v1/speech/tts": ("post",),
    "/api/v1/storage/cleanup": ("post",),
    "/api/v1/storage/usage": ("get",),
    "/api/v1/sync/changes": ("get",),
    "/api/v1/system/capabilities": ("get",),
    "/api/v1/translate": ("post",),
    "/api/v1/translate/local-config": ("get",),
    "/api/v1/translation-settings": ("get", "put"),
    "/api/v1/translation-settings/mymemory": ("get", "put"),
    "/api/v1/translation-settings/mymemory/test": ("post",),
    "/api/v1/translation-settings/openai": ("get", "put"),
    "/api/v1/translation-settings/openai/models": ("post",),
    "/api/v1/translation-settings/openai/test": ("post",),
    "/api/v1/vault": ("delete", "get", "post"),
    "/api/v1/vault/access": ("get",),
    "/api/v1/vault/access/code": ("post",),
    "/api/v1/vault/access/verify": ("post",),
    "/api/v1/vault/items": ("get", "post"),
    "/api/v1/vault/items/{item_id}": ("delete", "put"),
    "/api/v1/vault/key": ("put",),
    "/api/v1/vault/security": ("get", "put"),
    "/api/v1/vault/totp/confirm": ("post",),
    "/api/v1/vault/totp/setup": ("post",),
    "/api/v1/vault/unlock-failed": ("post",),
    "/api/v1/vehicles": ("get", "post"),
    "/api/v1/vehicles/{vehicle_id}": ("delete", "put"),
    "/api/v1/vehicles/{vehicle_id}/maintenance": ("get", "post"),
    "/api/v1/vehicles/{vehicle_id}/maintenance/{record_id}": ("delete",),
    "/api/v1/words/import": ("post",),
    "/api/v1/words/lookup": ("post",),
    "/api/v1/words/{memo_id}/dictionary": ("post",),
    "/api/v1/words/{memo_id}/merge": ("post",),
    "/api/v1/words/{memo_id}/reviews": ("post",),
}

EXPECTED_SCHEMAS = {
    "AuthActionResponse",
    "AuthLogoutResponse",
    "AuthProvider",
    "AuthProviderInfo",
    "AuthProvidersResponse",
    "AuthSessionResponse",
    "AuthUserResponse",
    "BookmarkFolderEvidence",
    "BookmarkFolderMappingList",
    "BookmarkFolderMappingRead",
    "BookmarkFolderOverrideRequest",
    "BookmarkImportBatchRead",
    "BookmarkImportItemRead",
    "BookmarkImportPreview",
    "BookmarkImportRequest",
    "BookmarkInput",
    "BookmarkPreviewItem",
    "BrowserBookmarkDeltaChange",
    "BrowserBookmarkDeltaSyncRequest",
    "BrowserBookmarkSnapshotRead",
    "BrowserBookmarkSyncRequest",
    "BrowserBookmarkSyncResponse",
    "BrowserCaptureContext",
    "BrowserCaptureCreate",
    "BrowserCaptureCreated",
    "BrowserCaptureExchangeRequest",
    "BrowserHistoryDayGroup",
    "BrowserHistoryDeviceMerge",
    "BrowserHistoryDeviceRead",
    "BrowserHistoryDeviceUpdate",
    "BrowserHistoryEntryRead",
    "BrowserHistoryListResponse",
    "BrowserHistorySettingsRead",
    "BrowserHistorySettingsUpdate",
    "BrowserHistorySyncRequest",
    "BrowserHistorySyncResponse",
    "BrowserHistoryVisitInput",
    "BrowserOpenTabListResponse",
    "BrowserOpenTabRead",
    "BrowserTabSyncItem",
    "BrowserTabSyncRequest",
    "BrowserTabSyncResponse",
    "ClassificationAssessment",
    "ClassificationCandidate",
    "ClassificationConfirmation",
    "CleanupItem",
    "CleanupRequest",
    "CloudAccountCreate",
    "CloudAccountRead",
    "CloudProvider",
    "DuplicateResolveRequest",
    "EbookJobCreate",
    "EbookJobMode",
    "EbookJobRead",
    "EbookJobStatus",
    "EmailLoginRequest",
    "EmailRegisterRequest",
    "EmailRegisterResponse",
    "EmailTokenConfirmRequest",
    "EmailTokenRequest",
    "ForgetAttachmentRead",
    "ForgetItemCreate",
    "ForgetItemRead",
    "ForgetItemUpdate",
    "HTTPValidationError",
    "ImageDuplicateGroup",
    "ImageDuplicateItem",
    "ImageDuplicateList",
    "ImageOrganizationJobRead",
    "ImageOrganizationRequest",
    "ImageOrganizationState",
    "InvitationCreateResponse",
    "InvitationStatusResponse",
    "LedgerCategoryTotal",
    "LedgerCategoryUsage",
    "LedgerCurrencyTotal",
    "LedgerDailyTotal",
    "LedgerEntryCreate",
    "LedgerEntryRead",
    "LedgerEntryUpdate",
    "LedgerImageDraft",
    "LedgerQuickCreate",
    "LedgerQuickRead",
    "LedgerSummary",
    "LedgerTagUsage",
    "LinkHealthAction",
    "LinkHealthActionRequest",
    "LinkHealthListResponse",
    "LinkHealthSettingsResponse",
    "LinkHealthSettingsUpdate",
    "LinkHealthSitePauseRequest",
    "LinkHealthStatus",
    "MeetingSummaryRequest",
    "MeetingSummaryResponse",
    "MemoBatchRequest",
    "MemoBatchResult",
    "MemoBatchResultItem",
    "MemoBatchSelection",
    "MemoCountsResponse",
    "MemoCreate",
    "MemoDeletionRead",
    "MemoImageOrderUpdate",
    "MemoImageRead",
    "MemoListResponse",
    "MemoRead",
    "MemoSearchMatch",
    "MemoSearchSnippet",
    "MemoSort",
    "MemoStatus",
    "MemoType",
    "MemoUpdate",
    "ModelConnectionResult",
    "ModelProvider",
    "LocalTranslationConfig",
    "ModelSettingRead",
    "ModelSettingUpdate",
    "PasswordChangeRequest",
    "PasswordResetConfirmRequest",
    "RandomMemoResponse",
    "RelayItemRead",
    "RelayTextCreate",
    "ResourceCategoryCreate",
    "ResourceCategoryGenerateMode",
    "ResourceCategoryGenerateRequest",
    "ResourceCategoryGenerateResponse",
    "ResourceCategoryRead",
    "ResourceCategoryRuleCreate",
    "ResourceCategoryRuleMatchType",
    "ResourceCategoryRuleRead",
    "ResourceCategoryRuleUpdate",
    "ResourceCategorySuggestion",
    "ResourceCategoryUpdate",
    "ResourceClassificationJobRead",
    "ResourceClassificationReviewCandidate",
    "ResourceClassificationReviewItem",
    "ResourceClassificationReviewList",
    "ResourceClassificationReviewRequest",
    "ResourceClassificationReviewResult",
    "ResourceClassificationReviewResultItem",
    "ResourceClassificationReviewSelection",
    "ResourceClassificationState",
    "ResourceKind",
    "ResourceOpenRead",
    "ResourceProcessStatus",
    "ResourceQuickAccessRead",
    "ResourceQuickAccessUpdate",
    "ResourceReadingStatus",
    "ReviewFeedback",
    "ReviewQueueResponse",
    "ReviewSettingsResponse",
    "ReviewSettingsUpdate",
    "ReviewSkipRequest",
    "ServerCapabilitiesRead",
    "ServerCapability",
    "SpeechTtsRequest",
    "SyncResponse",
    "TextTranslationProvider",
    "TranslateRequest",
    "TranslateResponse",
    "TranslationMyMemoryRead",
    "TranslationMyMemoryTestResult",
    "TranslationMyMemoryUpdate",
    "TranslationOpenAIModels",
    "TranslationOpenAIModelsRequest",
    "TranslationOpenAIRead",
    "TranslationOpenAITestResult",
    "TranslationOpenAIUpdate",
    "TranslationSenseRead",
    "TranslationSettingRead",
    "TranslationSettingUpdate",
    "ValidationError",
    "VaultAccessStatus",
    "VaultAccessVerify",
    "VaultItemCreate",
    "VaultItemRead",
    "VaultItemUpdate",
    "VaultKeyCreate",
    "VaultKeyUpdate",
    "VaultSecurityRead",
    "VaultSecurityUpdate",
    "VaultStatus",
    "VaultTotpConfirm",
    "VaultTotpSetup",
    "VaultUnlockFailureReport",
    "VehicleCreate",
    "VehicleMaintenanceCreate",
    "VehicleMaintenanceRead",
    "VehicleRead",
    "VehicleUpdate",
    "VerificationCodeRequest",
    "WeeklySummaryResponse",
    "WeeklyTagCount",
    "WordDictionarySenseRead",
    "WordImportErrorRead",
    "WordImportResponse",
    "WordLookupRequest",
    "WordLookupResponse",
    "WordMergeRequest",
    "WordReviewRequest",
    "WordTranslationProvider",
}


def _http_methods(item: dict[str, object]) -> tuple[str, ...]:
    return tuple(
        sorted(
            name
            for name in item
            if name in {"get", "put", "post", "delete", "patch", "head", "options"}
        )
    )


def _openapi_spec() -> dict[str, object]:
    return create_app().openapi()


def test_legacy_service_imports_resolve_to_new_modules() -> None:
    """旧的 ``from app.service import X`` 仍指向拆出后的实现。"""

    from app.service import (
        IMAGE_DUPLICATE_HEADER,
        MAX_IMAGE_BYTES,
        TRASH_PURGE_BATCH_SIZE,
        AudioValidationError,
        ImageValidationError,
        attach_image,
        list_review_queue,
        purge_expired_trash,
    )

    assert attach_image is attachment_service.attach_image
    assert purge_expired_trash is trash_service.purge_expired_trash
    assert list_review_queue is review_service.list_review_queue
    assert MAX_IMAGE_BYTES == attachment_service.MAX_IMAGE_BYTES
    assert IMAGE_DUPLICATE_HEADER == attachment_service.IMAGE_DUPLICATE_HEADER
    assert TRASH_PURGE_BATCH_SIZE == trash_service.TRASH_PURGE_BATCH_SIZE
    assert service.attach_image is attachment_service.attach_image
    assert callable(service.get_memo)
    assert ImageValidationError.__module__ == "app.service"
    assert AudioValidationError.__module__ == "app.service"


def test_schemas_and_models_package_reexport_public_names() -> None:
    """schemas / models 改为包后，原有导入路径仍然可用。"""

    assert MemoCreate.__name__ == "MemoCreate"
    assert MemoRead.__name__ == "MemoRead"
    assert ReviewSettingsUpdate.__name__ == "ReviewSettingsUpdate"
    assert VaultItemCreate.__name__ == "VaultItemCreate"
    assert LEDGER_NOTE_MAX_LENGTH == 500
    assert set(get_args(LedgerKind)) == {"income", "expense"}
    assert Memo.__tablename__ == "memo"
    assert MemoStatus.ACTIVE.value == "active"
    assert MemoType.IMAGE.value == "image"
    assert callable(utc_now)


def test_lazy_service_exports_are_not_eagerly_imported() -> None:
    """``app.service`` 加载时不应立刻导入拆出的服务模块，避免循环导入。"""

    loaded = {name for name in ("attachment_service", "trash_service", "review_service")}
    # 三个模块已经在本文件顶层导入；这里验证 service 源码没有顶层 from-import。
    source = Path(service.__file__).read_text(encoding="utf-8")
    for name in loaded:
        assert f"from app.{name} import" not in source
        assert f"import app.{name}" not in source


def test_no_circular_imports_across_app_package() -> None:
    """遍历 ``app`` 包全部模块，循环导入会在这里失败。"""

    failures: list[str] = []
    for module in pkgutil.walk_packages(app.__path__, app.__name__ + "."):
        if module.name.startswith("app.migrations"):
            continue
        try:
            importlib.import_module(module.name)
        except Exception as error:  # pragma: no cover - 失败时带上模块名
            failures.append(f"{module.name}: {error}")
    assert failures == []


def test_monkeypatch_targets_on_new_modules_are_used(monkeypatch) -> None:
    """打桩必须打在新模块上才会生效。"""

    monkeypatch.setattr(trash_service, "TRASH_PURGE_BATCH_SIZE", 3)
    monkeypatch.setattr(attachment_service, "_last_attachment_orphan_cleanup", 1.5)
    assert trash_service.TRASH_PURGE_BATCH_SIZE == 3
    assert attachment_service._last_attachment_orphan_cleanup == 1.5
    # service 上的懒加载常量在首次访问后会缓存；新模块才是运行时真值。
    assert trash_service.purge_expired_trash.__globals__["TRASH_PURGE_BATCH_SIZE"] == 3
    assert (
        attachment_service.run_attachment_orphan_cleanup.__globals__[
            "_last_attachment_orphan_cleanup"
        ]
        == 1.5
    )


def test_openapi_paths_and_schemas_match_pre_split_snapshot() -> None:
    """路径、方法和组件 schema 名称与拆分前保持一致。"""

    spec = _openapi_spec()
    paths = spec["paths"]
    schemas = spec["components"]["schemas"]
    actual_paths = {path: _http_methods(item) for path, item in paths.items()}
    assert actual_paths == EXPECTED_PATHS
    assert set(schemas) == EXPECTED_SCHEMAS

    if OPENAPI_SNAPSHOT.exists():
        before = json.loads(OPENAPI_SNAPSHOT.read_text(encoding="utf-8"))
        before_paths = {
            path: _http_methods(item) for path, item in before["paths"].items()
        }
        assert actual_paths == before_paths
        assert set(schemas) == set(before["components"]["schemas"])
        for name in EXPECTED_SCHEMAS:
            assert schemas[name] == before["components"]["schemas"][name]
        for path, methods in EXPECTED_PATHS.items():
            for method in methods:
                current_op = dict(paths[path][method])
                before_op = dict(before["paths"][path][method])
                current_op.pop("operationId", None)
                before_op.pop("operationId", None)
                assert current_op == before_op
