"""API 数据模型。"""

from __future__ import annotations

from app.schemas import (
    auth,
    browser,
    common,
    forget,
    ledger,
    memos,
    review,
    settings,
    system,
    vault,
    vehicle,
)

for _module in (
    common,
    settings,
    auth,
    memos,
    review,
    browser,
    vault,
    ledger,
    forget,
    vehicle,
    system,
):
    for _name, _value in vars(_module).items():
        if _name.startswith("_"):
            continue
        globals()[_name] = _value

__all__ = [name for name in globals() if not name.startswith("_")]
