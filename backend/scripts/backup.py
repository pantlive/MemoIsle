"""MemoIsle 数据备份与恢复。

    # 备份（服务运行中即可执行）
    python backend/scripts/backup.py create --to /mnt/backup/memoisle
    # 只备份数据库与密钥，不带录音、图片和易忘事项附件
    python backend/scripts/backup.py create --to /mnt/backup/memoisle --no-media
    # 只保留最近 14 份
    python backend/scripts/backup.py create --to /mnt/backup/memoisle --keep 14
    # 校验
    python backend/scripts/backup.py verify /mnt/backup/memoisle/memoisle-backup-...
    # 恢复（先停止服务）
    python backend/scripts/backup.py restore /mnt/backup/memoisle/memoisle-backup-...
    # 恢复演练：把 MEMOISLE_BACKUP_DIRECTORY 下最近一份备份恢复到临时目录校验后删除
    python backend/scripts/backup.py drill
    # 查看状态（最近备份时间、大小、校验和演练结果）
    python backend/scripts/backup.py status

带 ``--to`` 的 ``create`` 只写指定目录；目录与 MEMOISLE_BACKUP_DIRECTORY 相同时，
结果会同时记入状态文件，与服务端定期备份、管理员界面共用。

数据位置读取与服务相同的 MEMOISLE_* 环境变量。
"""

from __future__ import annotations

import argparse
import dataclasses
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.backup_schedule_service import (  # noqa: E402
    backup_status,
    prune_backups,
    run_backup,
    run_restore_drill,
)
from app.backup_service import (  # noqa: E402
    BackupError,
    restore_backup,
    verify_backup,
)
from app.config import Settings  # noqa: E402


def prune(destination: Path, keep: int) -> list[Path]:
    """按名称（即时间）只保留最近 ``keep`` 份完整备份。"""

    return prune_backups(destination, keep)


def main() -> int:
    parser = argparse.ArgumentParser(description="MemoIsle 数据备份与恢复")
    commands = parser.add_subparsers(dest="command", required=True)

    create = commands.add_parser("create", help="生成一份备份")
    create.add_argument("--to", type=Path, required=True, help="备份存放目录")
    create.add_argument(
        "--no-media",
        action="store_true",
        help="不备份录音、图片和易忘事项附件",
    )
    create.add_argument(
        "--keep",
        type=int,
        default=0,
        help="只保留最近 N 份，0 表示不清理",
    )

    verify = commands.add_parser("verify", help="校验一份备份")
    verify.add_argument("backup", type=Path)

    restore = commands.add_parser("restore", help="从备份恢复（需先停止服务）")
    restore.add_argument("backup", type=Path)

    commands.add_parser("drill", help="恢复演练：恢复到临时目录校验后删除")
    commands.add_parser("status", help="查看备份状态")

    args = parser.parse_args()
    settings = Settings.from_environment()
    try:
        if args.command == "create":
            args.to.mkdir(parents=True, exist_ok=True)
            # 与服务端定期备份共用生成、校验和状态记录；--keep 0 表示不清理。
            run_settings = dataclasses.replace(
                settings,
                backup_directory=args.to,
                backup_include_media=not args.no_media,
                backup_keep=args.keep if args.keep > 0 else 1_000_000,
            )
            record = run_backup(run_settings)
            print(
                f"已备份到 {args.to / record['name']}"
                f"（{record['file_count']} 个文件，已校验）",
            )
            for name in record["missing_keys"]:
                print(
                    f"注意：没有找到 {name}。如果密钥是用环境变量配置的，"
                    "请把那个值另外保存好，否则恢复后加密凭据无法解密。",
                )
        elif args.command == "verify":
            manifest = verify_backup(args.backup)
            count = len(manifest["files"])
            print(f"备份完整：{count} 个文件，创建于 {manifest['created_at']}")
        elif args.command == "drill":
            result = run_restore_drill(settings)
            if not result["ok"]:
                print(f"恢复演练失败：{result['message']}", file=sys.stderr)
                return 1
            print(f"恢复演练通过：{result['backup']}（{result['memo_count']} 条收藏）")
        elif args.command == "status":
            print(json.dumps(backup_status(settings), ensure_ascii=False, indent=2))
        else:
            kept = restore_backup(settings, args.backup)
            print("恢复完成，可以启动服务了。")
            if kept is not None:
                print(f"原有数据已挪到 {kept}，确认无误后可自行删除。")
    except BackupError as error:
        print(f"失败：{error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
