# Sourced by scripts/restore.sh and scripts/restore-reset-partial.sh. Needs DATABASE_MIGRATION_URL.
# The "restore marker" is a database-level setting (ALTER DATABASE ... SET nexora.restore_marker) written by restore.sh BEFORE
# pg_restore starts and removed only when the restore finished. It is not a table or a comment, so the empty-target check still
# sees an empty database and pg_restore can never overwrite it. If it is still there, a restore stopped partway on that database.
marker_get() {
  psql "$DATABASE_MIGRATION_URL" -X -Atc "select substr(c, length('nexora.restore_marker=') + 1) from pg_db_role_setting s, unnest(s.setconfig) c where s.setrole = 0 and s.setdatabase = (select oid from pg_database where datname = current_database()) and c like 'nexora.restore_marker=%'"
}
marker_set() {
  psql "$DATABASE_MIGRATION_URL" -X -q -v ON_ERROR_STOP=1 -v m="$1" >/dev/null <<'SQL'
select format('alter database %I set nexora.restore_marker to %L', current_database(), :'m') \gexec
SQL
}
marker_clear() {
  psql "$DATABASE_MIGRATION_URL" -X -q -v ON_ERROR_STOP=1 >/dev/null <<'SQL'
select format('alter database %I reset nexora.restore_marker', current_database()) \gexec
SQL
}
# Number of user objects (relations, functions, enums/domains, extra schemas) in the target; 0 = as empty as a new database.
user_objects() {
  psql "$DATABASE_MIGRATION_URL" -X -Atc "select (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname not like 'pg\_%' and n.nspname <> 'information_schema') + (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname not like 'pg\_%' and n.nspname <> 'information_schema') + (select count(*) from pg_type t join pg_namespace n on n.oid = t.typnamespace where t.typtype in ('e', 'd') and n.nspname not like 'pg\_%' and n.nspname <> 'information_schema') + (select count(*) from pg_namespace where nspname not like 'pg\_%' and nspname not in ('information_schema', 'public'))"
}
db_oid() { psql "$DATABASE_MIGRATION_URL" -X -Atc "select oid from pg_database where datname = current_database()"; }
# Removes the marker only if it is still the one THIS restore attempt wrote.
marker_clear_if() { [ "$(marker_get)" = "$1" ] && marker_clear; }
# Reads `pg_restore --list` on stdin and prints ONE comma separated line naming what the archive creates:
#   S:<schema>  R:<schema>.<relation incl. primary-key/unique indexes>  F:<schema>.<function>  T:<schema>.<enum/domain>  X:<extension>
#   E:<schema>.<table or index>  (what a COMPLETE restore must contain; used to tell a finished restore from a partial one)
toc_items() {
  awk '
    /^;/ || NF < 5 { next }
    { two = $4 " " $5
      if (two == "TABLE DATA" || two == "SEQUENCE OWNED" || two == "SEQUENCE SET" || two == "TABLE ATTACH" || two == "INDEX ATTACH") next
      d = $4; sch = $5; name = $6
      if (two == "MATERIALIZED VIEW") { d = "VIEW"; sch = $6; name = $7 }
      else if (two == "FOREIGN TABLE") { d = "TABLE"; sch = $6; name = $7 }
      if (d == "SCHEMA") out[++n] = "S:" name
      else if (d == "TABLE" || d == "INDEX") { out[++n] = "R:" sch "." name; out[++n] = "E:" sch "." name }
      else if (d == "SEQUENCE" || d == "VIEW") out[++n] = "R:" sch "." name
      else if (d == "CONSTRAINT") out[++n] = "R:" sch "." $7
      else if (d == "FUNCTION" || d == "PROCEDURE" || d == "AGGREGATE") { sub(/\(.*/, "", name); out[++n] = "F:" sch "." name }
      else if (d == "TYPE" || d == "DOMAIN") out[++n] = "T:" sch "." name
      else if (d == "EXTENSION") out[++n] = "X:" name }
    END { for (i = 1; i <= n; i++) printf "%s%s", (i > 1 ? "," : ""), out[i]; printf "\n" }'
}

# ---- mutual exclusion between cooperating runs (restore.sh and restore-reset-partial.sh) ----
# A background psql session takes a session-level advisory lock on the TARGET database and keeps it until the script ends (the session ends
# when the script ends, even when it is killed: its input pipe closes). A second run fails the try-lock and is refused before it reads or writes
# anything. This excludes only other runs of these two scripts; it does not stop an independent client, which is why the reset never depends
# on it for correctness (it deletes only objects it names, without CASCADE).
# returns 0 = lock held, 1 = somebody else holds it, 2 = the lock session could not be started. Sets LOCK_PID.
lock_acquire() {
  local line
  coproc LOCKER { exec psql "$DATABASE_MIGRATION_URL" -X -q -At -v ON_ERROR_STOP=1 2>/dev/null; }
  printf '%s\n' "select pg_backend_pid() || '|' || pg_try_advisory_lock(hashtextextended('nexora.restore', 0))::text;" >&"${LOCKER[1]}" || return 2
  IFS= read -r -t 30 -u "${LOCKER[0]}" line || return 2
  LOCK_PID=${line%%|*}
  [ "${line#*|}" = "true" ]
}
# Number of connections to the target other than this check and the lock session. Waits up to ~3 s for short-lived ones (a run that was just
# refused, a pg_restore that just ended) to disappear before reporting.
other_sessions() {
  local n i
  for i in 1 2 3 4 5 6 7 8 9 10; do
    n=$(psql "$DATABASE_MIGRATION_URL" -X -Atc "select count(*) from pg_stat_activity where datname = current_database() and pid not in (pg_backend_pid(), ${LOCK_PID:-0})")
    [ "$n" = "0" ] && break
    sleep 0.3
  done
  echo "$n"
}
