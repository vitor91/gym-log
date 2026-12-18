-- Gym Log rest alarm (adds to supabase-setup.sql). Only the gym schema is touched.
-- Each phone that turned on lock-screen alerts has one row: where to send the push, and when.
create table if not exists gym.alarm (
  ep text primary key check (length(ep) <= 1000),
  sub jsonb not null,
  ring_at timestamptz,
  tok text,
  msg jsonb,
  updated_at timestamptz not null default now()
);
alter table gym.alarm enable row level security;
revoke all on gym.alarm from public, anon, authenticated;
