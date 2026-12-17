-- Gym Log sync. Run once in Supabase: SQL Editor > New query > paste > Run.
-- Adds one new table. Nothing else in the project is touched.
create table if not exists public.gym_records (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  kind text not null,
  id text not null,
  data jsonb not null,
  rev bigint not null default 1,
  updated_at timestamptz not null default clock_timestamp(),
  primary key (user_id, kind, id)
);
create index if not exists gym_records_changed on public.gym_records (user_id, updated_at);
alter table public.gym_records enable row level security;
drop policy if exists "own rows" on public.gym_records;
create policy "own rows" on public.gym_records
  for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());
revoke all on public.gym_records from anon;
grant select, insert, update, delete on public.gym_records to authenticated;

-- The server stamps every change, so device clocks don't matter
create or replace function public.gym_records_stamp() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := clock_timestamp();
  new.rev := case when tg_op = 'UPDATE' then old.rev + 1 else 1 end;
  return new;
end $$;
drop trigger if exists gym_records_stamp on public.gym_records;
create trigger gym_records_stamp before insert or update on public.gym_records
  for each row execute function public.gym_records_stamp();
