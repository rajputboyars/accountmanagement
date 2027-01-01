-- Piped into psql before the checks of scripts/restore-reset-partial.sh. Creates two TEMPORARY functions (they live only in this session).
-- Members of an extension are not listed one by one in a backup: the extension itself is compared by name (X:), its members are skipped.
-- `toc` is the comma separated item list from toc_items(): what the backup creates. Nothing is created in the target database itself.
create or replace function pg_temp.restore_foreign(toc text) returns setof text language sql stable as $f$
  with a as (select left(i, 1) k, substr(i, 3) n from unnest(string_to_array(toc, ',')) i where i <> ''),
       sysn as (select oid from pg_namespace where nspname like 'pg\_%' or nspname = 'information_schema')
  select 'schema ' || n.nspname from pg_namespace n where n.oid not in (select oid from sysn) and n.nspname <> 'public'
    and not exists (select 1 from a where a.k = 'S' and a.n = n.nspname)
  union all
  select 'relation ' || s.nspname || '.' || c.relname from pg_class c join pg_namespace s on s.oid = c.relnamespace
    where s.oid not in (select oid from sysn) and not exists (select 1 from a where a.k = 'R' and a.n = s.nspname || '.' || c.relname)
      and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
  union all
  select 'function ' || s.nspname || '.' || p.proname from pg_proc p join pg_namespace s on s.oid = p.pronamespace
    where s.oid not in (select oid from sysn) and not exists (select 1 from a where a.k = 'F' and a.n = s.nspname || '.' || p.proname)
      and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
  union all
  select 'type ' || s.nspname || '.' || t.typname from pg_type t join pg_namespace s on s.oid = t.typnamespace
    where s.oid not in (select oid from sysn) and t.typtype in ('e', 'd', 'b', 'r') and t.typcategory <> 'A' and t.typrelid = 0
      and not exists (select 1 from a where a.k = 'T' and a.n = s.nspname || '.' || t.typname)
      and not exists (select 1 from pg_depend d where d.classid = 'pg_type'::regclass and d.objid = t.oid and d.deptype = 'e')
  union all
  select 'extension ' || e.extname from pg_extension e where e.extname <> 'plpgsql' and not exists (select 1 from a where a.k = 'X' and a.n = e.extname)
  union all
  -- (members of an extension are skipped here too)
  -- Things DROP SCHEMA ... CASCADE could take with it that this restore never creates: any of them present means someone else made them.
  select 'other: ' || x.kind from (
    select 'user-defined cast' kind from pg_cast where oid >= 16384
    union all select 'operator' from pg_operator o where o.oprnamespace not in (select oid from sysn) and not exists (select 1 from pg_depend d where d.classid = 'pg_operator'::regclass and d.objid = o.oid and d.deptype = 'e')
    union all select 'operator class' from pg_opclass o where o.opcnamespace not in (select oid from sysn) and not exists (select 1 from pg_depend d where d.classid = 'pg_opclass'::regclass and d.objid = o.oid and d.deptype = 'e')
    union all select 'operator family' from pg_opfamily o where o.opfnamespace not in (select oid from sysn) and not exists (select 1 from pg_depend d where d.classid = 'pg_opfamily'::regclass and d.objid = o.oid and d.deptype = 'e')
    union all select 'collation' from pg_collation o where o.collnamespace not in (select oid from sysn) and not exists (select 1 from pg_depend d where d.classid = 'pg_collation'::regclass and d.objid = o.oid and d.deptype = 'e')
    union all select 'conversion' from pg_conversion o where o.connamespace not in (select oid from sysn) and not exists (select 1 from pg_depend d where d.classid = 'pg_conversion'::regclass and d.objid = o.oid and d.deptype = 'e')
    union all select 'text search object' from pg_ts_config o where o.cfgnamespace not in (select oid from sysn) and not exists (select 1 from pg_depend d where d.classid = 'pg_ts_config'::regclass and d.objid = o.oid and d.deptype = 'e')
    union all select 'text search object' from pg_ts_dict o where o.dictnamespace not in (select oid from sysn) and not exists (select 1 from pg_depend d where d.classid = 'pg_ts_dict'::regclass and d.objid = o.oid and d.deptype = 'e')
    union all select 'text search object' from pg_ts_parser o where o.prsnamespace not in (select oid from sysn) and not exists (select 1 from pg_depend d where d.classid = 'pg_ts_parser'::regclass and d.objid = o.oid and d.deptype = 'e')
    union all select 'text search object' from pg_ts_template o where o.tmplnamespace not in (select oid from sysn) and not exists (select 1 from pg_depend d where d.classid = 'pg_ts_template'::regclass and d.objid = o.oid and d.deptype = 'e')
    union all select 'extended statistics' from pg_statistic_ext o where o.stxnamespace not in (select oid from sysn) and not exists (select 1 from pg_depend d where d.classid = 'pg_statistic_ext'::regclass and d.objid = o.oid and d.deptype = 'e')
    union all select 'language' from pg_language where oid >= 16384
    union all select 'foreign data wrapper or server' from pg_foreign_data_wrapper
    union all select 'foreign data wrapper or server' from pg_foreign_server
    union all select 'publication' from pg_publication
    union all select 'default privileges scoped to a schema that the reset drops (dropped with it and not replayed)' from pg_default_acl where defaclnamespace <> 0 and defaclnamespace not in (select oid from pg_namespace where nspname = 'public')
  ) x
$f$;
-- How many tables and indexes a COMPLETE restore contains that are not there. 0 = the database looks like a finished restore.
create or replace function pg_temp.restore_missing(toc text) returns bigint language sql stable as $f$
  select count(*) from (select substr(i, 3) n from unnest(string_to_array(toc, ',')) i where i like 'E:%') e
  where not exists (select 1 from pg_class c join pg_namespace s on s.oid = c.relnamespace where s.nspname || '.' || c.relname = e.n)
$f$;
