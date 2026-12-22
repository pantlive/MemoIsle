"""划词翻译设置与翻译接口。"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.config import Settings
from app.dependencies import get_current_user_id, get_session, get_settings
from app.model_settings_service import ModelSettingError, get_provider_setting
from app.schemas import (
    LocalTranslationConfig,
    ModelProvider,
    TranslateRequest,
    TranslateResponse,
    TranslationMyMemoryRead,
    TranslationMyMemoryTestResult,
    TranslationMyMemoryUpdate,
    TranslationOpenAIModels,
    TranslationOpenAIModelsRequest,
    TranslationOpenAIRead,
    TranslationOpenAITestResult,
    TranslationOpenAIUpdate,
    TranslationSettingRead,
    TranslationSettingUpdate,
)
from app.translation_service import (
    TEXT_SYSTEM_PROMPT,
    WORD_SYSTEM_PROMPT,
    TranslationUnavailableError,
    TranslationUpstreamError,
    list_openai_models,
    read_mymemory_setting,
    read_openai_setting,
    read_translation_setting,
    save_mymemory_setting,
    save_openai_setting,
    save_translation_setting,
    translate_selection,
    verify_mymemory_connection,
    verify_openai_connection,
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


@router.get(
    "/translation-settings/openai",
    response_model=TranslationOpenAIRead,
)
def read_translation_openai_route(
    session: SessionDependency,
    user_id: UserDependency,
    settings: SettingsDependency,
) -> TranslationOpenAIRead:
    """读取划词翻译专用的 OpenAI 兼容服务，不返回密钥。"""

    return read_openai_setting(session, user_id, settings)


@router.put(
    "/translation-settings/openai",
    response_model=TranslationOpenAIRead,
)
def save_translation_openai_route(
    payload: TranslationOpenAIUpdate,
    session: SessionDependency,
    user_id: UserDependency,
    settings: SettingsDependency,
) -> TranslationOpenAIRead:
    """保存翻译服务配置；空密钥保留原凭据。"""

    try:
        return save_openai_setting(session, user_id, settings, payload)
    except ModelSettingError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error


@router.post(
    "/translation-settings/openai/models",
    response_model=TranslationOpenAIModels,
)
def list_translation_openai_models_route(
    session: SessionDependency,
    user_id: UserDependency,
    settings: SettingsDependency,
    payload: TranslationOpenAIModelsRequest | None = None,
) -> TranslationOpenAIModels:
    """按填写或已保存的地址和密钥获取模型列表。"""

    try:
        return list_openai_models(
            session,
            user_id,
            settings,
            payload or TranslationOpenAIModelsRequest(),
        )
    except ModelSettingError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    except TranslationUpstreamError as error:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=str(error),
        ) from error


@router.post(
    "/translation-settings/openai/test",
    response_model=TranslationOpenAITestResult,
)
def test_translation_openai_route(
    payload: TranslationOpenAIUpdate,
    session: SessionDependency,
    user_id: UserDependency,
    settings: SettingsDependency,
) -> TranslationOpenAITestResult:
    """测试当前填写的翻译服务配置，不写入数据库。"""

    try:
        return verify_openai_connection(session, user_id, settings, payload)
    except ModelSettingError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    except TranslationUpstreamError as error:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=str(error),
        ) from error


@router.get(
    "/translation-settings/mymemory",
    response_model=TranslationMyMemoryRead,
)
def read_translation_mymemory_route(
    session: SessionDependency,
    user_id: UserDependency,
) -> TranslationMyMemoryRead:
    """读取 MyMemory 渠道的邮箱；留空表示匿名调用。"""

    return read_mymemory_setting(session, user_id)


@router.put(
    "/translation-settings/mymemory",
    response_model=TranslationMyMemoryRead,
)
def save_translation_mymemory_route(
    payload: TranslationMyMemoryUpdate,
    session: SessionDependency,
    user_id: UserDependency,
    settings: SettingsDependency,
) -> TranslationMyMemoryRead:
    """保存 MyMemory 渠道邮箱，立即生效。"""

    return save_mymemory_setting(session, user_id, settings, payload)


@router.post(
    "/translation-settings/mymemory/test",
    response_model=TranslationMyMemoryTestResult,
)
def test_translation_mymemory_route(
    payload: TranslationMyMemoryUpdate,
    settings: SettingsDependency,
    # 测试不读库，但必须登录：避免匿名用户借服务器请求 MyMemory。
    user_id: UserDependency,
) -> TranslationMyMemoryTestResult:
    """按表单邮箱测试 MyMemory 连接，不写入数据库。"""

    try:
        return verify_mymemory_connection(settings, payload)
    except TranslationUpstreamError as error:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=str(error),
        ) from error


@router.get("/translate/local-config", response_model=LocalTranslationConfig)
def read_local_translation_config(
    session: SessionDependency,
    user_id: UserDependency,
) -> LocalTranslationConfig:
    """扩展按账号获取本机配置与共用提示词，无需解密远程凭据。"""

    saved = get_provider_setting(session, user_id, ModelProvider.DEEPSEEK)
    channels = read_translation_setting(session, user_id)
    return LocalTranslationConfig(
        enabled=saved.local_enabled if saved else False,
        base_url=saved.local_base_url if saved else None,
        model=saved.local_model if saved else None,
        word_provider=channels.word_provider,
        text_provider=channels.text_provider,
        word_system_prompt=WORD_SYSTEM_PROMPT,
        text_system_prompt=TEXT_SYSTEM_PROMPT,
    )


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
