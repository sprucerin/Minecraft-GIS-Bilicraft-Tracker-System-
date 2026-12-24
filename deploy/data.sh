#!/usr/bin/env bash
# Ubuntu host only. Always restore alongside the old directory, never over it.
set -euo pipefail
umask 077
[[ $EUID == 0 ]] || { echo "请使用 sudo bash deploy/data.sh ..." >&2; exit 1; }
[[ $# == 3 && $2 == /* && $3 == /* ]] || { echo "需要操作、源绝对路径和目标父目录绝对路径" >&2; exit 1; }
src=$(realpath -e -- "$2")
parent=$(realpath -e -- "$3")
[[ -d $parent && $src != / && $parent != / && $parent != "$src" && $parent != "$src/"* ]]
case "$1" in
  backup)
    [[ -d $src && -s $src/tracker.sqlite && ! -L $src/tracker.sqlite ]]
    # Same directory lock as the image. Never read a live WAL database.
    exec 9<"$src"
    flock -n 9 || { echo "目录仍在使用，请先停止 MGIS" >&2; exit 1; }
    dest=$(mktemp -d "$parent/mgis-$(date -u +%Y%m%dT%H%M%SZ)-XXXXXXXX")
    tar -C "$src" --exclude='./backups/*.tmp' -czf "$dest/data.tar.gz.part" .
    gzip -t "$dest/data.tar.gz.part"
    mv -- "$dest/data.tar.gz.part" "$dest/data.tar.gz"
    (cd "$dest" && sha256sum data.tar.gz > data.tar.gz.sha256)
    echo "已完成停机备份，服务仍处于停止状态。归档目录为 $dest"
    ;;
  restore)
    [[ -f $src && -f $src.sha256 ]]
    expected=$(awk 'NR==1 {print tolower($1)}' "$src.sha256")
    actual=$(sha256sum "$src" | cut -d' ' -f1)
    [[ $expected == "$actual" ]] || { echo "归档校验失败" >&2; exit 1; }
    dest=$(mktemp -d "$parent/restored-XXXXXXXX")
    # Reject links and special files. Keep this new directory private until verified.
    python3 - "$src" "$dest" <<'PY'
import sys, tarfile
from pathlib import Path
with tarfile.open(sys.argv[1], 'r:gz') as archive:
    for item in archive:
        if not (item.isfile() or item.isdir()) or '..' in Path(item.name).parts or item.name.startswith('/'):
            raise ValueError('归档包含不安全的路径或文件类型')
        archive.extract(item, sys.argv[2], filter='data')
PY
    [[ -s $dest/tracker.sqlite ]] || { echo "未找到主库，请检查压缩包层级" >&2; exit 1; }
    chmod -R u+rwX,go-rwx "$dest"
    chown -R 10001:10001 "$dest"
    echo "已解压到独立目录 $dest"
    echo "请设置 MGIS_DATA_DIR 后运行 docker compose run --rm --no-deps mgis check"
    ;;
  *) echo "只支持 backup 和 restore" >&2; exit 1 ;;
esac
