#!/usr/bin/env bash
# Empties a database that a restore left PARTIALLY restored, so that scripts/restore.sh can run again. It is destructive for that one database
# and therefore guarded; it is never called by another script and nothing falls back to it. A marker, a matching checksum and a typed name
# do NOT prove that everything in the database came from the interrupted restore (an operator may have added objects afterwards), so it
# also compares the database with the CONTENTS of the backup. It refuses unless ALL of these hold:
#   1. RESTORE_RESET_CONFIRM_DATABASE equals the database in DATABASE_MIGRATION_URL (checked again inside the destructive transaction);
#   2. the database carries the marker restore.sh wrote when its run started, bound to THIS database (its id) and THIS backup (sha256);
#   3. the backup file is intact, readable with the passphrase, and unchanged between the checks and the reset (it is only read);
#   4. every schema, relation, function, type and extension in the database is named in the backup's table of contents: anything else was
#      created by someone else and is never deleted (nor are casts, operators, collations, publications and similar objects that the
#      restore never creates). Rows added to restored tables cannot be told apart: see docs/client-deployment.md section 7;
#   5. the database does NOT already hold every table and index of the backup (that is a finished restore, or a forged marker);
#   6. nobody else is connected (checked again inside the transaction), and it is not "postgres", a template or the APP_DATABASE_URL database;
#   7. the server is PostgreSQL 15 or newer.
# Then ONE transaction (a failure changes nothing): re-check 1, 2, 4, 5 and 6 inside it, then drop ONLY the objects the backup names, one kind at
# a time WITHOUT CASCADE (views, tables, sequences, functions, types, extensions, then the emptied schemas other than public), then verify that
# nothing is left, then remove the marker. Because nothing is dropped with CASCADE and nothing is dropped by schema, an object that another
# session creates at any moment (even between the checks and the drops) is never deleted: a dependent one makes the drop fail and roll back, an
# unrelated one makes the final check fail and roll back. The `public` schema itself, its owner, privileges and comment are never touched.
# A marked database that holds nothing only has its marker removed. Roles, other databases, event triggers and the server are never touched.
# One restore or reset runs at a time per database (an advisory lock held by a background session; it excludes only these two scripts).
# Usage: BACKUP_PASSPHRASE_FILE=... RESTORE_RESET_CONFIRM_DATABASE=<database name> DATABASE_MIGRATION_URL=<owner url of the partial target> scripts/restore-reset-partial.sh <backup.dump.gpg>
set -euo pipefail
: "${DATABASE_MIGRATION_URL:?set DATABASE_MIGRATION_URL (owner of the partially restored database)}"
: "${RESTORE_RESET_CONFIRM_DATABASE:?set RESTORE_RESET_CONFIRM_DATABASE to the exact name of the database to empty}"
: "${BACKUP_PASSPHRASE_FILE:?set BACKUP_PASSPHRASE_FILE; the reset reads the contents of the backup to prove what may be deleted}"
file="${1:?usage: restore-reset-partial.sh <backup.dump.gpg>}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/restore-marker.sh
. "$here/lib/restore-marker.sh"
refuse() { echo "reset refused: $1" >&2; exit 1; }
[ -f "$file" ] && [ -f "$file.sha256" ] || refuse "the backup file and its .sha256 must both exist (the reset is tied to the backup that was being restored)"
( cd "$(dirname "$file")" && sha256sum -c "$(basename "$file").sha256" >/dev/null 2>&1 ) || refuse "the backup checksum does not match (file damaged or altered)"
sha=$(awk '{print $1; exit}' "$file.sha256")
db=$(psql "$DATABASE_MIGRATION_URL" -X -Atc "select current_database()") || refuse "cannot connect to the target"
[ "$db" = "$RESTORE_RESET_CONFIRM_DATABASE" ] || refuse "RESTORE_RESET_CONFIRM_DATABASE does not match the database in DATABASE_MIGRATION_URL"
case "$db" in postgres|template0|template1|nexora_template) refuse "'$db' is never a restore target" ;; esac
if [ -n "${APP_DATABASE_URL:-}" ]; then app_db="${APP_DATABASE_URL%%\?*}"; app_db="${app_db##*/}"; [ "$app_db" != "$db" ] || refuse "APP_DATABASE_URL points at this database: it is in use by the application"; fi
version=$(psql "$DATABASE_MIGRATION_URL" -X -Atc "show server_version_num")
[ "$version" -ge 150000 ] || refuse "PostgreSQL 15 or newer is required"
rc=0; lock_acquire || rc=$?
[ "$rc" != "1" ] || refuse "another restore or reset is running on this database (it holds the restore lock)"
[ "$rc" = "0" ] || refuse "cannot take the restore lock on the target"
oid=$(db_oid)
marker=$(marker_get)
if [ -z "$marker" ]; then
  if [ "$(user_objects)" = "0" ]; then echo "nothing to do: '$db' is already empty and carries no restore marker. Run scripts/restore.sh."; exit 0; fi
  refuse "'$db' has no restore marker, so it was not left partial by scripts/restore.sh (a finished restore, a live or any other database is never reset by this script)"
fi
[[ "$marker" == "in-progress db=$oid sha256=$sha at="* ]] || refuse "the restore marker does not belong to this database and this backup (it names another database id or backup, or is in an old format); use a new empty database"
others=$(other_sessions)
[ "$others" = "0" ] || refuse "$others other connection(s) to '$db': stop them first (a database that is in use is not a disposable restore target)"
before=$(user_objects)
if [ "$before" = "0" ]; then
  marker_clear_if "$marker" || refuse "the marker changed while clearing it"
  echo "reset: '$db' holds no objects; only the restore marker was removed (nothing else was touched). Run scripts/restore.sh with the same backup."
  exit 0
fi
# What the backup creates, read with the passphrase. The file's bytes must still be the ones the marker names.
[ "$(sha256sum "$file" | awk '{print $1}')" = "$sha" ] || refuse "the backup file changed after its checksum was verified"
toc=$(gpg --batch --pinentry-mode loopback --passphrase-file "$BACKUP_PASSPHRASE_FILE" --decrypt "$file" 2>/dev/null | { pg_restore --list 2>/dev/null | toc_items; cat >/dev/null; }) || toc=""
[ "$(sha256sum "$file" | awk '{print $1}')" = "$sha" ] || refuse "the backup file changed while it was being read"
[[ "$toc" == *"E:"* && "$toc" == *"R:"* ]] || refuse "the backup cannot be read with this passphrase (or holds no tables)"
scoped() { { cat "$here/lib/restore-scope.sql"; cat; } | psql "$DATABASE_MIGRATION_URL" -X -q -At -v ON_ERROR_STOP=1 -v toc="$toc" -f - | grep -v '^$' || true; }
foreign=$(echo "select item from pg_temp.restore_foreign(:'toc') as item order by 1 limit 10;" | scoped)
if [ -n "$foreign" ]; then
  echo "reset refused: '$db' holds objects that are NOT part of this backup, so they were not created by the interrupted restore. Nothing was deleted:" >&2
  echo "$foreign" | sed 's/^/  - /' >&2
  echo "  Keep this database as it is and restore into a NEW empty database (docs/client-deployment.md section 7)." >&2
  exit 1
fi
[ "$(echo "select pg_temp.restore_missing(:'toc');" | scoped)" != "0" ] || refuse "'$db' already holds every table and index of this backup: it looks like a finished restore (or the marker is stale or forged). Verify it; if it is good, remove the marker with: ALTER DATABASE \"$db\" RESET nexora.restore_marker. Never reset it"
tx_sql() { cat <<'SQL'
set lock_timeout = '10s';
select set_config('nexora.expected_marker', :'m', true), set_config('nexora.confirm', :'confirm', true), set_config('nexora.toc', :'toc', true), set_config('nexora.dboid', :'dboid', true), set_config('nexora.lockpid', :'lockpid', true) \gset
do $$
declare others int; bad text; t0 timestamptz := clock_timestamp();
begin
  -- Everything the shell checked is checked again here, against this very connection and transaction.
  if current_database() <> current_setting('nexora.confirm') then raise exception 'the connected database is not the confirmed one'; end if;
  if (select oid::text from pg_database where datname = current_database()) <> current_setting('nexora.dboid') then raise exception 'the database id changed'; end if;
  if not exists (select 1 from pg_locks where locktype = 'advisory' and granted and pid = current_setting('nexora.lockpid')::int and database = (select oid from pg_database where datname = current_database())) then
    raise exception 'the restore lock is no longer held';
  end if;
  if not exists (select 1 from pg_db_role_setting r, unnest(r.setconfig) c where r.setrole = 0 and r.setdatabase = (select oid from pg_database where datname = current_database()) and c = 'nexora.restore_marker=' || current_setting('nexora.expected_marker')) then
    raise exception 'the restore marker changed while resetting';
  end if;
  -- A client that just disconnected (this script's own earlier psql calls) can still be shutting down on the server for a few milliseconds, so the
  -- count is retried for up to 2 s with a fresh statistics snapshot (a snapshot is otherwise fixed for the whole transaction). No sleep function
  -- is used: a real second connection is still there after 2 s and the reset refuses.
  loop
    perform pg_stat_clear_snapshot();
    select count(*) into others from pg_stat_activity where datname = current_database() and pid not in (pg_backend_pid(), current_setting('nexora.lockpid')::int);
    exit when others = 0 or clock_timestamp() - t0 > interval '2 seconds';
  end loop;
  if others <> 0 then raise exception '% other connection(s) appeared', others; end if;
  select string_agg(item, ', ') into bad from (select item from pg_temp.restore_foreign(current_setting('nexora.toc')) item limit 10) f;
  if bad is not null then raise exception 'objects that are not part of this backup appeared: %', bad; end if;
  if pg_temp.restore_missing(current_setting('nexora.toc')) = 0 then raise exception 'the database now holds every table and index of the backup'; end if;
end
$$;
-- sync-point: before the destructive statements
do $$
declare r record; names text; toc text[] := string_to_array(current_setting('nexora.toc'), ','); remaining bigint;
begin
  -- Only objects NAMED in the backup, one kind at a time, never CASCADE: a dependent object that somebody else created makes a DROP fail (and the
  -- whole transaction roll back); an unrelated one is never listed and is caught by the final check below.
  for r in select * from (values (array['v'], 'drop view'), (array['m'], 'drop materialized view'), (array['r', 'p'], 'drop table'), (array['f'], 'drop foreign table'), (array['S'], 'drop sequence')) as t(kinds, ddl) loop
    select string_agg(format('%I.%I', n.nspname, c.relname), ', ' order by n.nspname, c.relname) into names
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind::text = any(r.kinds) and n.nspname not like 'pg\_%' and n.nspname <> 'information_schema'
        and ('R:' || n.nspname || '.' || c.relname) = any(toc)
        and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e');
    if names is not null then execute r.ddl || ' ' || names; end if;
  end loop;
  for r in select n.nspname, p.proname, p.prokind, pg_get_function_identity_arguments(p.oid) args
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname not like 'pg\_%' and n.nspname <> 'information_schema' and ('F:' || n.nspname || '.' || p.proname) = any(toc)
        and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
      order by 1, 2, 4 loop
    execute format('drop %s %I.%I(%s)', case r.prokind when 'p' then 'procedure' when 'a' then 'aggregate' else 'function' end, r.nspname, r.proname, r.args);
  end loop;
  for r in select n.nspname, t.typname, t.typtype
      from pg_type t join pg_namespace n on n.oid = t.typnamespace
      where n.nspname not like 'pg\_%' and n.nspname <> 'information_schema' and t.typtype in ('e', 'd', 'b', 'r') and t.typcategory <> 'A' and t.typrelid = 0
        and ('T:' || n.nspname || '.' || t.typname) = any(toc)
        and not exists (select 1 from pg_depend d where d.classid = 'pg_type'::regclass and d.objid = t.oid and d.deptype = 'e')
      order by 1, 2 loop
    execute format('drop %s %I.%I', case r.typtype when 'd' then 'domain' else 'type' end, r.nspname, r.typname);
  end loop;
  for r in select extname from pg_extension where extname <> 'plpgsql' and ('X:' || extname) = any(toc) order by 1 loop
    execute format('drop extension %I', r.extname);
  end loop;
  for r in select nspname from pg_namespace where nspname not like 'pg\_%' and nspname not in ('information_schema', 'public') and ('S:' || nspname) = any(toc) order by 1 loop
    execute format('drop schema %I', r.nspname);
  end loop;
  -- Nothing may be left: whatever remains is not part of this backup (created meanwhile by someone else), so the whole reset is undone.
  select (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname not like 'pg\_%' and n.nspname <> 'information_schema')
       + (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname not like 'pg\_%' and n.nspname <> 'information_schema')
       + (select count(*) from pg_type t join pg_namespace n on n.oid = t.typnamespace where t.typtype in ('e', 'd') and n.nspname not like 'pg\_%' and n.nspname <> 'information_schema')
       + (select count(*) from pg_namespace where nspname not like 'pg\_%' and nspname not in ('information_schema', 'public'))
    into remaining;
  if remaining <> 0 then raise exception '% object(s) that are not part of this backup are present (created while the reset ran?); nothing was dropped', remaining; end if;
end
$$;
select format('alter database %I reset nexora.restore_marker', current_database()) \gexec
SQL
}
{ cat "$here/lib/restore-scope.sql"; tx_sql; } | psql "$DATABASE_MIGRATION_URL" -X -q -v ON_ERROR_STOP=1 -v m="$marker" -v confirm="$db" -v toc="$toc" -v dboid="$oid" -v lockpid="$LOCK_PID" -1 -f - >/dev/null \
  || { echo "reset FAILED and rolled back: nothing was changed; the marker is still in place. Fix the cause (see the message above) and run it again, or restore into a new empty database." >&2; exit 1; }
[ "$(user_objects)" = "0" ] || { echo "reset ended but the database still holds objects; leave it and investigate (nothing else was touched)" >&2; exit 1; }
echo "reset: '$db' is empty again ($before objects removed, marker cleared; the public schema was not touched). Run scripts/restore.sh with the same backup."
