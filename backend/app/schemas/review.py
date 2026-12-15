"""复习、查词、语音与周摘要相关模型。"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.schemas.common import (
    MemoStatus,
    MemoType,
    ReviewFeedback,
    normalize_optional_text,
    normalize_source_url,
)
from app.schemas.memos import MemoRead


class WordReviewRequest(BaseModel):
    """提交单词复习反馈。"""

    expected_version: int = Field(ge=1)
    feedback: ReviewFeedback


class WordLookupRequest(BaseModel):
    """请求预览词典中的单词释义。"""

    word: str = Field(min_length=1, max_length=200)

    @field_validator("word")
    @classmethod
    def normalize_lookup_word(cls, value: str) -> str:
        """合并多余空白，保留用户输入的词形用于界面展示。"""

        cleaned = " ".join(value.strip().split())
        if not cleaned:
            raise ValueError("请输入英语单词或短语")
        return cleaned


class WordDictionarySenseRead(BaseModel):
    """单个可供用户选择的词典释义。"""

    index: int = Field(ge=0)
    part_of_speech: str | None = None
    definition: str
    example: str | None = None


class WordLookupResponse(BaseModel):
    """单词查词预览结果。"""

    word: str
    lemma: str
    phonetic: str | None
    us_audio_url: str | None
    uk_audio_url: str | None
    senses: list[WordDictionarySenseRead]
    source_name: str | None = None
    source_url: str | None = None


class WordImportErrorRead(BaseModel):
    """单词批量导入中的单行错误。"""

    row: int = Field(ge=1)
    message: str


class WordImportResponse(BaseModel):
    """单词批量导入结果摘要。"""

    total_count: int = Field(ge=0)
    imported_count: int = Field(ge=0)
    duplicate_count: int = Field(ge=0)
    skipped_count: int = Field(ge=0)
    failed_count: int = Field(ge=0)
    errors: list[WordImportErrorRead] = Field(default_factory=list, max_length=50)


class SpeechTtsRequest(BaseModel):
    """请求服务端生成一段可播放的语音。"""

    text: str = Field(min_length=1, max_length=2_000)
    voice: str | None = Field(default=None, max_length=64)

    @field_validator("text", "voice")
    @classmethod
    def normalize_speech_text(cls, value: str | None) -> str | None:
        """清理语音文本，避免把多余空白送入模型。"""

        return " ".join(value.split()) if value is not None else None


class MeetingSummaryRequest(BaseModel):
    """请求生成一份会议纪要。"""

    title: str | None = Field(default=None, max_length=200)
    transcript: str = Field(min_length=1, max_length=50_000)

    @field_validator("title")
    @classmethod
    def normalize_meeting_title(cls, value: str | None) -> str | None:
        """清理可选的会议标题。"""

        if value is None:
            return None
        cleaned = " ".join(value.split())
        return cleaned or None

    @field_validator("transcript")
    @classmethod
    def normalize_meeting_transcript(cls, value: str) -> str:
        """清理会议转写文本。"""

        cleaned = value.strip()
        if not cleaned:
            raise ValueError("会议转写不能为空")
        return cleaned


class MeetingSummaryResponse(BaseModel):
    """会议纪要生成结果。"""

    summary: str = Field(min_length=1, max_length=20_000)


class WordMergeRequest(BaseModel):
    """把新语境合并进已有单词。"""

    expected_version: int = Field(ge=1)
    word_phonetic: str | None = Field(default=None, max_length=120)
    word_meaning: str | None = Field(default=None, max_length=5_000)
    word_example: str | None = Field(default=None, max_length=5_000)
    source_url: str | None = Field(default=None, max_length=2_048)
    source_title: str | None = Field(default=None, max_length=200)

    @field_validator("word_phonetic", "word_meaning", "word_example", "source_title")
    @classmethod
    def normalize_merge_text(cls, value: str | None) -> str | None:
        """清理合并进已有单词的可选文本。"""

        return normalize_optional_text(value)

    @field_validator("source_url")
    @classmethod
    def validate_merge_source_url(cls, value: str | None) -> str | None:
        """合并来源链接时只接受 HTTP(S)。"""

        return normalize_source_url(value)


class ReviewSkipRequest(BaseModel):
    """跳过今日回顾中的一条内容。"""

    expected_version: int = Field(ge=1)


class ReviewQueueResponse(BaseModel):
    """今日回顾队列，混合到期单词、未读资料和待整理灵感。"""

    items: list[MemoRead]
    word_count: int = 0
    resource_count: int = 0
    idea_count: int = 0
    daily_limit: int = Field(default=10, ge=1, le=100)
    scheduled_count: int = Field(default=0, ge=0)


class WeeklyTagCount(BaseModel):
    """一周内最常用的标签。"""

    tag: str
    count: int = Field(ge=1)


class WeeklySummaryResponse(BaseModel):
    """最近七天的收藏、复习与阅读概览。"""

    since: datetime
    until: datetime
    created_total: int = Field(ge=0)
    created_by_type: dict[str, int]
    reviewed_words: int = Field(ge=0)
    opened_resources: int = Field(ge=0)
    inbox_remaining: int = Field(ge=0)
    top_tags: list[WeeklyTagCount]
    highlights: list[MemoRead]
    # 长期未查看的推荐：最近一次打开、复习或修改都早于 stale_days 天。
    stale_days: int = 60
    stale_recommendations: list[MemoRead] = Field(default_factory=list)


class RandomMemoResponse(BaseModel):
    """随机漫游抽到的条目；资料库为空时为 null。"""

    item: MemoRead | None


class ReviewSettingsResponse(BaseModel):
    """当前账号的自定义复习计划。"""

    daily_limit: int = Field(ge=1, le=100)
    intervals_days: list[int] = Field(min_length=6, max_length=6)

    @field_validator("intervals_days")
    @classmethod
    def validate_intervals_days(cls, value: list[int]) -> list[int]:
        """限制复习间隔为 1 到 365 天，避免误配置造成极端队列。"""

        if any(interval < 1 or interval > 365 for interval in value):
            raise ValueError("复习间隔必须在 1 到 365 天之间")
        return value


class ReviewSettingsUpdate(BaseModel):
    """更新当前账号的自定义复习计划。"""

    daily_limit: int | None = Field(default=None, ge=1, le=100)
    intervals_days: list[int] | None = Field(
        default=None,
        min_length=6,
        max_length=6,
    )

    @field_validator("intervals_days")
    @classmethod
    def validate_intervals_days(cls, value: list[int] | None) -> list[int] | None:
        """限制复习间隔为 1 到 365 天。"""

        if value is not None and any(
            interval < 1 or interval > 365 for interval in value
        ):
            raise ValueError("复习间隔必须在 1 到 365 天之间")
        return value

    @model_validator(mode="after")
    def require_setting(self) -> ReviewSettingsUpdate:
        """拒绝没有任何设置变更的请求。"""

        if self.daily_limit is None and self.intervals_days is None:
            raise ValueError("至少提供一个复习计划设置")
        return self

