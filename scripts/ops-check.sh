#!/usr/bin/env bash
# Scheduled operations check for a client installation (cron or a systemd timer, every 5-15 minutes). Free: no paid service needed.
#   Checks: public health, detailed status (queue, database latency), age and result of the last backup, free disk space.
#   On a problem it exits 1 and prints plain-language lines; if ALERT_WEBHOOK_URL is set it also POSTs one text message there
#   (any free receiver: ntfy.sh topic, a Slack/Discord/Teams incoming webhook, or the client's own mail gateway). Nothing sensitive is sent.
# Config (environment or deploy/.env.ops, never committed): NEXORA_URL, CRON_SECRET, BACKUP_DIR (the host folder of the backup volume, see
#   docs/backup-recovery.md), BACKUP_ALLOW_LOCAL_ONLY (1 = do not alert on ok-local-only), BACKUP_MAX_AGE_HOURS (default 30),
#   DISK_MIN_FREE_PERCENT (default 15), ALERT_WEBHOOK_URL (optional), ALERT_MIN_INTERVAL_MIN (default 60, avoids repeats).
set -u
opsfile="${OPS_ENV_FILE:-deploy/.env.ops}"
if [ -f "$opsfile" ]; then
  # It holds CRON_SECRET and the alert URL: refuse to read a file other users can read (skipped where the mode cannot be read).
  perm=$(stat -L -c '%a' "$opsfile" 2>/dev/null || stat -L -f '%Lp' "$opsfile" 2>/dev/null || true)
  case "$perm" in ''|*[!0-7]*) ;; *) [ $(( 8#$perm & 8#077 )) -eq 0 ] || { echo "ops-check refused: $opsfile is readable by other users (mode $perm); run: chmod 600 $opsfile" >&2; exit 2; } ;; esac
  set -a && . "$opsfile" && set +a
fi
url="${NEXORA_URL:?set NEXORA_URL (https://the-client-domain)}"; url="${url%/}"
problems=()
add() { problems+=("$1"); }

health="$(curl -sS -m 10 "$url/api/health" 2>/dev/null)" || health="" # no -f: a 503 body says which part is down (database, migrations) instead of reading as "no answer"
hmsg="${health:0:200}"; [ -n "$hmsg" ] || hmsg="no answer from $url"
case "$health" in *'"status":"ok"'*'"migrations":"current"'*|*'"migrations":"current"'*'"status":"ok"'*) ;; *) add "Health check is not ok: $hmsg. See docs/operations-runbook.md section Incidents." ;; esac

if [ -n "${CRON_SECRET:-}" ]; then
  # The secret goes to curl on stdin (-K -), never on the command line, where every local user could read it with ps.
  detail="$(printf 'header = "Authorization: Bearer %s"\n' "$CRON_SECRET" | curl -sS -m 10 -K - "$url/api/ops/status" 2>/dev/null)" || detail=""
  case "$detail" in *'"status":"ok"'*) ;; *'"status":"attention"'*) add "Operations status needs attention: $(printf '%s' "$detail" | sed -n 's/.*"problems":\[\([^]]*\)\].*/\1/p' | cut -c1-300)" ;; *) add "Operations status not readable (check CRON_SECRET and the app)." ;; esac
fi

if [ -n "${BACKUP_DIR:-}" ]; then
  statusfile="$BACKUP_DIR/last-backup.status"
  if [ ! -f "$statusfile" ]; then add "No backup status file at $statusfile: backups are not running."
  else
    read -r state stamp rest < "$statusfile"
    case "$state" in
      failed) add "The last backup FAILED (${rest:-no reason recorded}).";;
      ok-local-only) [ "${BACKUP_ALLOW_LOCAL_ONLY:-}" = "1" ] || add "Backups exist only on this server (status ok-local-only): set BACKUP_OFFSITE_DEST and run scripts/backup-offsite-sync.sh, or set BACKUP_ALLOW_LOCAL_ONLY=1 to accept the risk.";;
    esac
    now="$(date -u +%s)"; then="$(date -u -d "$stamp" +%s 2>/dev/null || echo 0)"
    age_h=$(( (now - then) / 3600 ))
    [ "$then" -eq 0 ] && add "Backup status time is unreadable." || { [ "$age_h" -gt "${BACKUP_MAX_AGE_HOURS:-30}" ] && add "The last backup is $age_h hours old (limit ${BACKUP_MAX_AGE_HOURS:-30})."; }
  fi
fi

used="$(df -P "${DISK_PATH:-/}" 2>/dev/null | awk 'NR==2 {gsub("%","",$5); print $5}')"
case "$used" in ''|*[!0-9]*) used="" ;; esac
[ -n "$used" ] && [ "$used" -gt 100 ] && used="" # an unreadable df (non-Linux host) skips the check rather than alerting
if [ -n "$used" ] && [ $((100 - used)) -lt "${DISK_MIN_FREE_PERCENT:-15}" ]; then add "Disk is $used% full (keep at least ${DISK_MIN_FREE_PERCENT:-15}% free)."; fi

# The repeat-suppression file is per user and is never followed through a symlink (a predictable shared /tmp name could be pre-created by someone else).
statefile="${ALERT_STATE_FILE:-${TMPDIR:-/tmp}/nexora-ops-alert-$(id -u 2>/dev/null || echo 0)}"
if [ ${#problems[@]} -eq 0 ]; then echo "OK $(date -u +%Y-%m-%dT%H:%M:%SZ) $url"; [ -L "$statefile" ] || rm -f "$statefile"; exit 0; fi
msg="Nexora check FAILED for $url"$'\n'"$(printf -- '- %s\n' "${problems[@]}")"
echo "$msg" >&2
if [ -n "${ALERT_WEBHOOK_URL:-}" ]; then
  state="$statefile"; now="$(date +%s)"; last="$(cat "$state" 2>/dev/null || echo 0)"; case "$last" in ''|*[!0-9]*) last=0 ;; esac
  if [ $((now - last)) -ge $(( ${ALERT_MIN_INTERVAL_MIN:-60} * 60 )) ]; then
    curl -fsS -m 10 -H "Content-Type: text/plain" --data-binary "$msg" "$ALERT_WEBHOOK_URL" >/dev/null 2>&1 || echo "alert webhook did not accept the message" >&2
    [ -L "$state" ] || echo "$now" > "$state"
  fi
fi
exit 1
