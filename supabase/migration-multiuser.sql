-- Миграция «Для всех» для «Как давно». Выполняется ОДИН раз в SQL Editor проекта kladovaya,
-- ПОСЛЕ migration-tags.sql и migration-notes.sql. Не трогает таблицы «Кладовой» и твои записи.
-- 1) Облако открывается для любого вошедшего человека: каждый видит и меняет ТОЛЬКО свои записи.
-- 2) Добавляет хранение своего круга года (kd_state.dial) — он одинаковый на всех устройствах.
begin;

alter table public.kd_state
  add column if not exists dial jsonb
  check (dial is null or (jsonb_typeof(dial) = 'array' and jsonb_array_length(dial) = 13));

-- Чтение — только своих строк, без условия «есть владелец».
drop policy if exists state_read on public.kd_state;
drop policy if exists tasks_read on public.kd_tasks;
drop policy if exists entries_read on public.kd_entries;
create policy state_read on public.kd_state for select to authenticated using (user_id = (select auth.uid()));
create policy tasks_read on public.kd_tasks for select to authenticated using (user_id = (select auth.uid()));
create policy entries_read on public.kd_entries for select to authenticated using (user_id = (select auth.uid()));

create or replace function public.kd_load() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_user uuid := auth.uid(); v_result jsonb;
begin
  if v_user is null then
    raise exception 'KD_FORBIDDEN' using errcode = '42501';
  end if;
  insert into public.kd_state(user_id) values (v_user) on conflict do nothing;
  select jsonb_build_object(
    'revision', s.revision, 'imports', to_jsonb(s.imports), 'tag_defs', s.tag_defs, 'notes_supported', true,
    'dial_supported', true, 'dial', s.dial,
    'tasks', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'archived', t.archived, 'interval_days', t.interval_days, 'tags', to_jsonb(t.tags)) order by t.id) from public.kd_tasks t where t.user_id = v_user), '[]'::jsonb),
    'entries', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'task_id', e.task_id, 'date', to_char(e.date, 'YYYY-MM-DD'), 'created', e.created, 'note', e.note) order by e.id) from public.kd_entries e where e.user_id = v_user), '[]'::jsonb)
  ) into v_result from public.kd_state s where s.user_id = v_user;
  return v_result;
end;
$$;

create or replace function public.kd_save(p_data jsonb, p_revision bigint, p_import_id uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_user uuid := auth.uid(); v_state public.kd_state%rowtype;
begin
  if v_user is null then
    raise exception 'KD_FORBIDDEN' using errcode = '42501';
  end if;
  insert into public.kd_state(user_id) values (v_user) on conflict do nothing;
  select * into v_state from public.kd_state where user_id = v_user for update;
  if p_import_id is not null and p_import_id = any(v_state.imports) then return public.kd_load(); end if;
  if p_revision is null or p_revision <> v_state.revision then
    raise exception 'KD_CONFLICT' using errcode = '40001';
  end if;
  if p_data is null or jsonb_typeof(p_data->'tasks') is distinct from 'array' or jsonb_typeof(p_data->'entries') is distinct from 'array'
     or (p_data ? 'tag_defs' and jsonb_typeof(p_data->'tag_defs') is distinct from 'array')
     or (p_data ? 'dial' and (jsonb_typeof(p_data->'dial') is distinct from 'array' or jsonb_array_length(p_data->'dial') <> 13
         or exists (select 1 from jsonb_array_elements(p_data->'dial') x where jsonb_typeof(x) <> 'number'))) then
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
  insert into public.kd_entries(user_id, id, task_id, date, created, note)
    select v_user, e.id, e.task_id, e.date, e.created, nullif(btrim(e.note), '')
    from jsonb_to_recordset(p_data->'entries') as e(id text, task_id text, date date, created bigint, note text);
  if exists (select 1 from public.kd_tasks t where t.user_id = v_user and not exists (select 1 from public.kd_entries e where e.user_id = v_user and e.task_id = t.id)) then
    raise exception 'KD_EMPTY_TASK' using errcode = '22023';
  end if;
  update public.kd_state set revision = revision + 1,
    tag_defs = coalesce(p_data->'tag_defs', tag_defs),
    dial = case when p_data ? 'dial' then p_data->'dial' else dial end,
    imports = case when p_import_id is null then imports else array_append(imports, p_import_id) end
    where user_id = v_user;
  return public.kd_load();
end;
$$;
revoke all on function public.kd_load(), public.kd_save(jsonb, bigint, uuid) from public, anon;
grant execute on function public.kd_load(), public.kd_save(jsonb, bigint, uuid) to authenticated;
commit;

-- Проверка после выполнения (должна вернуть true):
-- select position('dial_supported' in pg_get_functiondef('public.kd_load()'::regprocedure)) > 0;
