-- Gym Log sync. Run once in Supabase: SQL Editor > New query > paste > Run.
-- The result shows your private sync code. Copy it and keep it somewhere safe.
--
-- Everything is kept in its own schema, "gym". This script does not read, change or
-- delete any other table, rule or function in the project.
-- The app can't reach the tables directly: only the two functions below can, and only with the code.

create schema if not exists gym;
revoke all on schema gym from public, anon, authenticated;

create table if not exists gym.access (
  id int primary key default 1 check (id = 1),
  code_hash text not null
);
create table if not exists gym.records (
  kind text not null check (kind in ('days', 'ex')),
  id text not null check (length(id) <= 200),
  data jsonb not null,
  rev bigint not null default 1,
  updated_at timestamptz not null,
  primary key (kind, id)
);
create index if not exists records_changed on gym.records (updated_at);
alter table gym.access enable row level security;
alter table gym.records enable row level security;
revoke all on all tables in schema gym from public, anon, authenticated;

-- Rows changed since a moment (or one single row), oldest change first
create or replace function public.gym_pull(
  p_code text, p_since timestamptz default null, p_full boolean default true,
  p_kind text default null, p_id text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from gym.access a where a.code_hash = encode(sha256(convert_to(coalesce(p_code, ''), 'UTF8')), 'hex')) then
    raise exception 'wrong sync code';
  end if;
  return (
    select coalesce(jsonb_agg(
      case when p_full then jsonb_build_object('kind', r.kind, 'id', r.id, 'rev', r.rev, 'updated_at', r.updated_at, 'data', r.data)
           else jsonb_build_object('kind', r.kind, 'id', r.id, 'updated_at', r.updated_at) end
      order by r.updated_at), '[]'::jsonb)
    from (
      select * from gym.records g
      where (p_since is null or g.updated_at >= p_since)
        and (p_kind is null or (g.kind = p_kind and g.id = p_id))
      order by g.updated_at limit 400
    ) r
  );
end $$;

-- Save rows. Each says which version it was based on (rev 0 = new). A row that another device
-- changed in the meantime is left alone and missing from the answer, so the app merges and retries.
create or replace function public.gym_push(p_code text, p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r jsonb;
  t timestamptz;
  saved jsonb := '[]'::jsonb;
begin
  if not exists (select 1 from gym.access a where a.code_hash = encode(sha256(convert_to(coalesce(p_code, ''), 'UTF8')), 'hex')) then
    raise exception 'wrong sync code';
  end if;
  if jsonb_array_length(p_rows) > 100 or length(p_rows::text) > 4000000 then
    raise exception 'too much data in one go';
  end if;
  if (select count(*) from gym.records) > 20000 then
    raise exception 'gym storage is full';
  end if;
  for r in select value from jsonb_array_elements(p_rows) loop
    t := null;
    if (r ->> 'rev')::bigint = 0 then
      insert into gym.records (kind, id, data, updated_at)
      values (r ->> 'kind', r ->> 'id', r -> 'data', clock_timestamp())
      on conflict (kind, id) do nothing
      returning updated_at into t;
    else
      update gym.records g set data = r -> 'data', rev = g.rev + 1, updated_at = clock_timestamp()
      where g.kind = r ->> 'kind' and g.id = r ->> 'id' and g.rev = (r ->> 'rev')::bigint
      returning g.updated_at into t;
    end if;
    if t is not null then
      saved := saved || jsonb_build_object('kind', r ->> 'kind', 'id', r ->> 'id', 'updated_at', t);
    end if;
  end loop;
  return saved;
end $$;

revoke all on function public.gym_pull(text, timestamptz, boolean, text, text) from public, authenticated;
revoke all on function public.gym_push(text, jsonb) from public, authenticated;
grant execute on function public.gym_pull(text, timestamptz, boolean, text, text) to anon;
grant execute on function public.gym_push(text, jsonb) to anon;
notify pgrst, 'reload schema';

-- Make the code the first time. Only a fingerprint of it is stored, so it can't be shown again later.
-- Lost it? Run:  delete from gym.access;  then run this whole script again for a new code.
-- Your workouts are kept; enter the new code on each device.
with c as materialized (
  select upper(replace(gen_random_uuid()::text, '-', '')) as code
), i as (
  insert into gym.access (id, code_hash)
  select 1, encode(sha256(convert_to(code, 'UTF8')), 'hex') from c
  on conflict (id) do nothing
  returning 1
)
select case when exists (select 1 from i) then regexp_replace(code, '(.{4})(?=.)', '\1-', 'g')
       else 'Already set up. Use the code from the first time.' end as your_sync_code
from c;
