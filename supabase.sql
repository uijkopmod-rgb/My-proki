create extension if not exists pgcrypto;

create table if not exists public.scripts (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 2 and 80),
  category text not null default 'ทั่วไป' check (char_length(category) between 1 and 40),
  description text not null default '' check (char_length(description) <= 300),
  youtube_url text,
  cover_url text,
  script_code text not null check (char_length(script_code) between 1 and 80000),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default now()
);

alter table public.scripts enable row level security;

grant select, insert on public.scripts to anon, authenticated;

drop policy if exists "Public can read approved scripts" on public.scripts;
create policy "Public can read approved scripts"
on public.scripts
for select
to anon, authenticated
using (status = 'approved');

drop policy if exists "Public can submit pending scripts" on public.scripts;
create policy "Public can submit pending scripts"
on public.scripts
for insert
to anon, authenticated
with check (status = 'pending');
