"""数据库模型。"""

from __future__ import annotations

from app.models.auth import (
    AuthCredential,
    AuthEmailToken,
    AuthIdentity,
    AuthInvitation,
    AuthLoginAttempt,
    AuthSession,
    AuthVerificationCode,
    User,
)
from app.models.base import enum_values, utc_now
from app.schemas.common import MemoStatus, MemoType
from app.models.browser import (
    BookmarkImportBatch,
    BookmarkImportItem,
    BrowserBookmarkSnapshot,
    BrowserCapture,
    BrowserHistoryEntry,
    BrowserHistorySyncState,
    BrowserOpenTab,
)
from app.models.folders import BookmarkFolderCategory, BookmarkFolderOverride
from app.models.forget import ForgetAttachment, ForgetItem
from app.models.ledger import LedgerEntry, LedgerEntryTag
from app.models.memo import (
    DuplicateIgnore,
    Memo,
    MemoDeletion,
    MemoImage,
    SyncChangeCounter,
)
from app.models.resources import (
    CloudAccount,
    EbookTransferJob,
    ImageOrganizationJob,
    LinkHealthEvent,
    LinkHealthSitePause,
    ModelProviderSetting,
    ResourceCategoryRule,
    ResourceCategoryTemplate,
    ResourceClassificationJob,
    TranslationSetting,
)
from app.models.vault import (
    VaultAccessGrant,
    VaultChallenge,
    VaultItem,
    VaultKey,
    VaultSecuritySetting,
)
from app.models.vehicle import Vehicle, VehicleMaintenance

__all__ = [name for name in globals() if not name.startswith("_")]
