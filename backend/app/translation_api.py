"""划词翻译设置与翻译接口。"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.config import Settings
from app.dependencies import get_current_user_id, get_session, get_settings
from app.schemas import (
    TranslateRequest,
    TranslateResponse,
    TranslationSettingRead,
    TranslationSettingUpdate,
)
from app.translation_service import (
    TranslationUnavailableError,
    TranslationUpstreamError,
    read_translation_setting,
    save_translation_setting,
    translate_selection,
)

router = APIRouter(tags=["settings"])
SessionDependency = Annotated[Session, Depends(get_session)]
UserDependency = Annotated[str, Depends(get_current_user_id)]
SettingsDependency = Annotated[Settings, Depends(get_settings)]


@router.get("/translation-settings", response_model=TranslationSettingRead)
def read_translation_settings_route(
    session: SessionDependency,
    user_id: UserDependency,
) -> TranslationSettingRead:
    """读取当前账号的划词翻译渠道。"""

    return read_translation_setting(session, user_id)


@router.put("/translation-settings", response_model=TranslationSettingRead)
def save_translation_settings_route(
    payload: TranslationSettingUpdate,
    session: SessionDependency,
    user_id: UserDependency,
    settings: SettingsDependency,
) -> TranslationSettingRead:
    """保存划词翻译渠道，立即生效。"""

    return save_translation_setting(session, user_id, settings, payload)


@router.post("/translate", response_model=TranslateResponse)
def translate_route(
    payload: TranslateRequest,
    session: SessionDependency,
    user_id: UserDependency,
    settings: SettingsDependency,
) -> TranslateResponse:
    """翻译选中文字；单词走词典渠道，句子走模型渠道。"""

    try:
        return translate_selection(session, user_id, settings, payload.text)
    except TranslationUnavailableError as error:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "code": "translation_unavailable",
                "message": str(error),
            },
        ) from error
    except TranslationUpstreamError as error:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=str(error),
        ) from error
