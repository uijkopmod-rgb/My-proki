-- My-proki maintenance migration: preserve user profiles and admin identity,
-- fix public cover uploads, display member/admin roles, and prevent duplicate script titles.
-- Run this in the EXISTING Supabase project. It does not delete users, profiles, scripts, or admin rows.

-- Ensure the existing identity tables are present without replacing their data.
create table if not exists public.script_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.script_official_owner (
  slot smallint primary key default 1 check (slot = 1),
  user_id uuid not null unique references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

-- Add a public rank field. Existing profile IDs and usernames are retained.
alter table public.profiles
  add column if not exists role text not null default 'member';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'profiles_role_check'
      and conrelid = 'public.profiles'::regclass
  ) then
    alter table public.profiles
      add constraint profiles_role_check check (role in ('member', 'admin')) not valid;
  end if;
end $$;

-- Preserve every already-trusted admin ID. Never grant admin by display name alone.
update public.profiles p
set role = case
  when exists (select 1 from public.script_admins a where a.user_id = p.id)
    or exists (select 1 from public.script_official_owner o where o.user_id = p.id)
  then 'admin'
  else 'member'
end;

alter table public.profiles validate constraint profiles_role_check;
alter table public.profiles enable row level security;
grant select on public.profiles to anon, authenticated;
revoke insert, update, delete on public.profiles from anon, authenticated;

-- Keep the admin check anchored to trusted database IDs, not the editable username.
create or replace function public.is_script_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.script_admins where user_id = auth.uid()
  ) or exists (
    select 1 from public.script_official_owner where slot = 1 and user_id = auth.uid()
  );
$$;
revoke all on function public.is_script_admin() from public;
grant execute on function public.is_script_admin() to authenticated;

-- Existing admins can keep/change their profile name; non-admins cannot claim FORTUNE HUB.
-- Username uniqueness is checked under a transaction lock, so simultaneous changes cannot collide.
create or replace function public.set_my_profile(p_username text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_username text;
  v_normalized text;
begin
  if auth.uid() is null then
    raise exception 'ไม่พบโปรไฟล์อุปกรณ์ กรุณารีเฟรชหน้า';
  end if;

  v_username := regexp_replace(btrim(coalesce(p_username, '')), '\s+', ' ', 'g');
  v_normalized := lower(v_username);

  if char_length(v_username) < 2 or char_length(v_username) > 24 then
    raise exception 'ชื่อโปรไฟล์ต้องมีความยาว 2 ถึง 24 ตัวอักษร';
  end if;

  if upper(v_username) = 'FORTUNE HUB' and not public.is_script_admin() then
    raise exception 'ชื่อ FORTUNE HUB สงวนไว้สำหรับบัญชีทางการ';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_normalized, 0));

  if exists (
    select 1 from public.profiles p
    where p.id <> auth.uid()
      and lower(regexp_replace(btrim(p.username), '\s+', ' ', 'g')) = v_normalized
  ) then
    raise exception 'ชื่อโปรไฟล์นี้ถูกใช้งานแล้ว กรุณาเลือกชื่ออื่น';
  end if;

  insert into public.profiles (id, username, role)
  values (auth.uid(), v_username, case when public.is_script_admin() then 'admin' else 'member' end)
  on conflict (id) do update
    set username = excluded.username,
        role = case when public.is_script_admin() then 'admin' else 'member' end;
end;
$$;
revoke all on function public.set_my_profile(text) from public;
grant execute on function public.set_my_profile(text) to authenticated;

-- Backfill and keep ranks current for all currently trusted Admin IDs.
update public.profiles p
set role = case
  when exists (select 1 from public.script_admins a where a.user_id = p.id)
    or exists (select 1 from public.script_official_owner o where o.user_id = p.id)
  then 'admin' else 'member' end;

-- Rebuild the script-title guard. It serializes same-title submissions to avoid race conditions.
create or replace function public.prevent_duplicate_script_title()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_title text;
begin
  v_title := lower(regexp_replace(btrim(coalesce(new.title, '')), '\s+', ' ', 'g'));
  if new.status = 'approved' then
    perform pg_advisory_xact_lock(hashtextextended(v_title, 1));
    if exists (
      select 1 from public.scripts s
      where s.id is distinct from new.id
        and s.status = 'approved'
        and lower(regexp_replace(btrim(s.title), '\s+', ' ', 'g')) = v_title
    ) then
      raise exception 'มีสคริปต์ชื่อนี้อยู่แล้ว กรุณาใช้ชื่ออื่น';
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists scripts_prevent_duplicate_title on public.scripts;
create trigger scripts_prevent_duplicate_title
before insert or update of title, status on public.scripts
for each row execute function public.prevent_duplicate_script_title();

-- Fix the Storage bucket and policies for anonymous-authenticated users.
-- Supabase anonymous Auth sessions use the authenticated database role.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'script-covers', 'script-covers', true, 5242880,
  array['image/jpeg', 'image/png', 'image/webp', 'image/gif']
)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- Remove only prior cover policies, not files or bucket contents.
drop policy if exists "Script covers are publicly readable" on storage.objects;
drop policy if exists "Members upload covers into their folder" on storage.objects;
drop policy if exists "Anyone can upload script covers" on storage.objects;
drop policy if exists "My-proki public cover read" on storage.objects;
drop policy if exists "My-proki authenticated cover upload" on storage.objects;

create policy "My-proki public cover read"
on storage.objects for select to public
using (bucket_id = 'script-covers');

create policy "My-proki authenticated cover upload"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'script-covers'
  and auth.uid() is not null
  and (storage.foldername(name))[1] = auth.uid()::text
);

-- Profiles remain publicly readable, but users must use the RPC to change names.
drop policy if exists "Public profiles are readable" on public.profiles;
create policy "Public profiles are readable"
on public.profiles for select to anon, authenticated
using (true);
