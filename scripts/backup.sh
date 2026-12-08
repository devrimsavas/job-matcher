#!/usr/bin/env bash
# Consistent daily backup of the SQLite database.
#
# Uses SQLite's online backup API (via better-sqlite3 inside the running
# container), so it's safe even while the app is writing. The snapshot is copied
# out of the Docker volume onto the host, and old backups are rotated.
#
# Run manually once to verify, then add to cron (see README/comment below).
set -euo pipefail

CONTAINER="job-matcher"
DEST="$HOME/jobmatcher-backups"
KEEP=14
STAMP="$(date +%F_%H%M)"

mkdir -p "$DEST"

# 1) consistent snapshot inside the container (into the volume at /data/backups)
docker exec "$CONTAINER" mkdir -p /data/backups
docker exec "$CONTAINER" node -e 'const D=require("better-sqlite3");D("/data/jobmatcher.db",{readonly:true}).backup("/data/backups/snap.db").then(()=>process.exit(0)).catch(e=>{console.error(e);process.exit(1)})'

# 2) copy the snapshot out to the host
docker cp "$CONTAINER:/data/backups/snap.db" "$DEST/jobmatcher-$STAMP.db"

# 3) keep only the newest $KEEP backups
ls -1t "$DEST"/jobmatcher-*.db 2>/dev/null | tail -n +"$((KEEP + 1))" | xargs -r rm -f

echo "backup ok: $DEST/jobmatcher-$STAMP.db"

# --- cron (host crontab -e), daily at 03:17 ---
# 17 3 * * * /home/devrim/job-matcher/scripts/backup.sh >> /home/devrim/jobmatcher-backups/backup.log 2>&1
