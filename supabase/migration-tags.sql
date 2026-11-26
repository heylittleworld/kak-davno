-- Миграция «Теги» для «Как давно». Выполняется ОДИН раз в SQL Editor проекта kladovaya,
-- поверх уже установленного schema.sql. Не трогает таблицы «Кладовой» и существующие записи.
-- Добавляет: список тегов (kd_state.tag_defs) и теги у каждого дела (kd_tasks.tags).
begin;

alter table public.kd_state
  add column tag_defs jsonb not null default '[]'::jsonb
  check (jsonb_typeof(tag_defs) = 'array' and jsonb_array_length(tag_defs) <= 200);
alter table public.kd_tasks
  add column tags text[] not null default '{}'
  check (cardinality(tags) <= 50);

create or replace function public.kd_load() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_user uuid := auth.uid(); v_result jsonb;
begin
  if v_user is null or not exists (select 1 from public.kd_owner where user_id = v_user) then
    raise exception 'KD_FORBIDDEN' using errcode = '42501';
  end if;
  insert into public.kd_state(user_id) values (v_user) on conflict do nothing;
  select jsonb_build_object(
    'revision', s.revision, 'imports', to_jsonb(s.imports), 'tag_defs', s.tag_defs,
    'tasks', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'archived', t.archived, 'interval_days', t.interval_days, 'tags', to_jsonb(t.tags)) order by t.id) from public.kd_tasks t where t.user_id = v_user), '[]'::jsonb),
    'entries', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'task_id', e.task_id, 'date', to_char(e.date, 'YYYY-MM-DD'), 'created', e.created) order by e.id) from public.kd_entries e where e.user_id = v_user), '[]'::jsonb)
  ) into v_result from public.kd_state s where s.user_id = v_user;
  return v_result;
end;
$$;

create or replace function public.kd_save(p_data jsonb, p_revision bigint, p_import_id uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_user uuid := auth.uid(); v_state public.kd_state%rowtype;
begin
  if v_user is null or not exists (select 1 from public.kd_owner where user_id = v_user) then
    raise exception 'KD_FORBIDDEN' using errcode = '42501';
  end if;
  insert into public.kd_state(user_id) values (v_user) on conflict do nothing;
  select * into v_state from public.kd_state where user_id = v_user for update;
  if p_import_id is not null and p_import_id = any(v_state.imports) then return public.kd_load(); end if;
  if p_revision is null or p_revision <> v_state.revision then
    raise exception 'KD_CONFLICT' using errcode = '40001';
  end if;
  if p_data is null or jsonb_typeof(p_data->'tasks') is distinct from 'array' or jsonb_typeof(p_data->'entries') is distinct from 'array'
     or (p_data ? 'tag_defs' and jsonb_typeof(p_data->'tag_defs') is distinct from 'array') then
    raise exception 'KD_INVALID_DATA' using errcode = '22023';
  end if;
  if octet_length(p_data::text) > 5000000 or jsonb_array_length(p_data->'entries') > 20000 then
    raise exception 'KD_DATA_LIMIT' using errcode = '22023';
  end if;
  delete from public.kd_entries where user_id = v_user;
  delete from public.kd_tasks where user_id = v_user;
  insert into public.kd_tasks(user_id, id, name, archived, interval_days, tags)
    select v_user, t.id, t.name, t.archived, t.interval_days, coalesce(t.tags, '{}')
    from jsonb_to_recordset(p_data->'tasks') as t(id text, name text, archived boolean, interval_days integer, tags text[]);
  insert into public.kd_entries(user_id, id, task_id, date, created)
    select v_user, e.id, e.task_id, e.date, e.created
    from jsonb_to_recordset(p_data->'entries') as e(id text, task_id text, date date, created bigint);
  if exists (select 1 from public.kd_tasks t where t.user_id = v_user and not exists (select 1 from public.kd_entries e where e.user_id = v_user and e.task_id = t.id)) then
    raise exception 'KD_EMPTY_TASK' using errcode = '22023';
  end if;
  update public.kd_state set revision = revision + 1,
    tag_defs = coalesce(p_data->'tag_defs', tag_defs),
    imports = case when p_import_id is null then imports else array_append(imports, p_import_id) end
    where user_id = v_user;
  return public.kd_load();
end;
$$;
-- create or replace сохраняет выданные права, но повторим их явно.
revoke all on function public.kd_load(), public.kd_save(jsonb, bigint, uuid) from public, anon;
grant execute on function public.kd_load(), public.kd_save(jsonb, bigint, uuid) to authenticated;
commit;

-- Проверка после выполнения (должна вернуть две строки):
-- select table_name, column_name from information_schema.columns
-- where table_schema = 'public' and column_name in ('tag_defs', 'tags') and table_name like 'kd_%';
