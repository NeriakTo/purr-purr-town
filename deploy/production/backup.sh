#!/usr/bin/env bash
set -euo pipefail
umask 077
export LC_ALL=C

fail() {
  printf '%s\n' "$1" >&2
  exit 1
}

if [[ $# -ne 3 || ! $2 =~ ^[a-z0-9][a-z0-9-]{0,39}$ || ! $3 =~ ^[1-9][0-9]{0,8}$ ]]; then
  fail '用法：backup.sh <既有備份根目錄> <daily|用途標籤> <每日保留份數>'
fi

backup_root=$(CDPATH= cd -- "$1" && pwd -P)
purpose=$2
retain=$3
script_dir=$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
db_exec=(docker compose --project-directory "$script_dir" -f "$script_dir/compose.yaml" -p purrtown-prod exec -T db)
if [[ -n ${PPT_BACKUP_EXEC:-} ]]; then
  db_exec=("$PPT_BACKUP_EXEC")
fi

lock="$backup_root/.backup.lock"
mkdir -m 700 -- "$lock" || fail '無法取得備份鎖，請確認是否已有備份執行中'
trap 'rmdir -- "$lock"' EXIT

stamp=$(date -u +%Y%m%dT%H%M%SZ)
sequence=0
while :; do
  printf -v suffix '%06d' "$sequence"
  backup_dir="$backup_root/$stamp-$suffix-$purpose"
  [[ -e "$backup_dir" || -L "$backup_dir" ]] || break
  sequence=$((sequence + 1))
done
mkdir -m 700 -- "$backup_dir"
cd -- "$backup_dir"

"${db_exec[@]}" pg_dump -U postgres -d ppt_prod -Fc --create > ppt_prod.dump.partial
"${db_exec[@]}" pg_restore -l < ppt_prod.dump.partial > ppt_prod.dump.list
if ! grep -Eq '^;[[:space:]]+Format: CUSTOM$' ppt_prod.dump.list \
  || ! grep -Eq '^;[[:space:]]+Dumped from database version: [0-9]' ppt_prod.dump.list \
  || ! grep -Eq '^[0-9]+; [0-9]+ [0-9]+ TABLE DATA public teachers ' ppt_prod.dump.list \
  || ! grep -Eq '^[0-9]+; [0-9]+ [0-9]+ TABLE DATA ppt classes ' ppt_prod.dump.list \
  || ! grep -Eq '^[0-9]+; [0-9]+ [0-9]+ TABLE DATA ppt_web_state sessions ' ppt_prod.dump.list; then
  fail '備份清單缺少 PostgreSQL 版本、格式或預期資料表'
fi

if command -v sha256sum >/dev/null 2>&1; then
  checksum=$(sha256sum < ppt_prod.dump.partial)
else
  checksum=$(shasum -a 256 < ppt_prod.dump.partial)
fi
digest=${checksum%% *}
[[ $digest =~ ^[a-f0-9]{64}$ ]] || fail '無法取得有效的 SHA-256'
printf '%s  ppt_prod.dump\n' "$digest" > ppt_prod.dump.sha256
date -u +%Y-%m-%dT%H:%M:%SZ > completed-at
# The final archive name is the completion marker. Publish it after all checks and metadata.
mv -- ppt_prod.dump.partial ppt_prod.dump
printf '%s\n' "$backup_dir"

if [[ $purpose == daily ]]; then
  cd -- "$backup_root"
  daily=(????????T??????Z-??????-daily)
  kept=0
  # In the C locale the names sort by UTC timestamp and then by sequence.
  for ((index = ${#daily[@]} - 1; index >= 0; index--)); do
    candidate=${daily[index]}
    [[ $candidate =~ ^[0-9]{8}T[0-9]{6}Z-[0-9]{6}-daily$ && ! -L $candidate \
      && -f $candidate/ppt_prod.dump && -f $candidate/ppt_prod.dump.sha256 \
      && -f $candidate/ppt_prod.dump.list && -f $candidate/completed-at ]] || continue
    if (( kept < retain )); then
      kept=$((kept + 1))
    else
      rm -r -- "$candidate"
    fi
  done
fi
