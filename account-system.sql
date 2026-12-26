-- Run this once in Supabase SQL Editor after the existing supabase.sql.
-- Requires the existing public.scripts, public.script_views, and public.script_admins tables/functions.

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null check (char_length(btrim(username)) between 2 and 24),
  created_at timestamptz not null default now()
);

create unique index if not exists profiles_username_ci_unique
  on public.profiles (lower(btrim(username)));

alter table public.scripts
  add column if not exists submitter_id uuid;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'scripts_submitter_profile_fkey'
      and conrelid = 'public.scripts'::regclass
  ) then
    alter table public.scripts
      add constraint scripts_submitter_profile_fkey
      foreign key (submitter_id) references public.profiles(id) on delete set null;
  end if;
end $$;

create table if not exists public.script_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;
alter table public.script_admins enable row level security;

revoke all on public.script_admins from anon, authenticated;
grant select on public.profiles to anon, authenticated;

drop policy if exists "Public profiles are readable" on public.profiles;
create policy "Public profiles are readable"
on public.profiles for select to anon, authenticated
using (true);

create or replace function public.is_script_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.script_admins
    where user_id = auth.uid()
  );
$$;

revoke all on function public.is_script_admin() from public;
grant execute on function public.is_script_admin() to authenticated;

create or replace function public.set_my_profile(p_username text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_username text;
begin
  if auth.uid() is null then
    raise exception 'กรุณาเข้าสู่ระบบก่อนตั้งค่าโปรไฟล์';
  end if;

  v_username := regexp_replace(btrim(coalesce(p_username, '')), '\s+', ' ', 'g');

  if char_length(v_username) < 2 or char_length(v_username) > 24 then
    raise exception 'ชื่อโปรไฟล์ต้องมีความยาว 2 ถึง 24 ตัวอักษร';
  end if;

  if upper(v_username) = 'FORTUNE HUB' and not public.is_script_admin() then
    raise exception 'ชื่อ FORTUNE HUB สงวนไว้สำหรับบัญชีทางการ';
  end if;

  insert into public.profiles (id, username)
  values (auth.uid(), v_username)
  on conflict (id) do update
    set username = excluded.username;
end;
$$;

revoke all on function public.set_my_profile(text) from public;
grant execute on function public.set_my_profile(text) to authenticated;

-- Publishing requires a signed-in user with a profile.
drop policy if exists "Public can submit approved scripts" on public.scripts;
drop policy if exists "Public can submit pending scripts" on public.scripts;
drop policy if exists "Members can publish their own scripts" on public.scripts;

revoke insert on public.scripts from anon;
grant insert on public.scripts to authenticated;

create policy "Members can publish their own scripts"
on public.scripts for insert to authenticated
with check (
  status = 'approved'
  and submitter_id = auth.uid()
  and exists (
    select 1 from public.profiles
    where profiles.id = auth.uid()
  )
);

-- Only the trusted Admin UID stored in script_admins can delete scripts.
grant delete on public.scripts to authenticated;
drop policy if exists "Only official admins can delete scripts" on public.scripts;
create policy "Only official admins can delete scripts"
on public.scripts for delete to authenticated
using (public.is_script_admin());

-- Avoid duplicate published titles, including case and repeated whitespace.
create or replace function public.prevent_duplicate_script_title()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.status = 'approved' then
    perform pg_advisory_xact_lock(hashtext(lower(regexp_replace(btrim(new.title), '\s+', ' ', 'g'))));
    if exists (
      select 1
      from public.scripts s
      where s.id is distinct from new.id
        and s.status = 'approved'
        and lower(regexp_replace(btrim(s.title), '\s+', ' ', 'g')) =
            lower(regexp_replace(btrim(new.title), '\s+', ' ', 'g'))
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

-- Extend view protection: do not count the script owner or an official Admin.
create or replace function public.record_script_view(p_script_id uuid, p_viewer_key uuid)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner_key uuid;
  v_owner_id uuid;
  v_view_count bigint;
  v_inserted integer := 0;
begin
  if p_script_id is null or p_viewer_key is null then
    return 0;
  end if;

  select view_count, submitter_key, submitter_id
    into v_view_count, v_owner_key, v_owner_id
  from public.scripts
  where id = p_script_id and status = 'approved';

  if not found then
    return 0;
  end if;

  if (v_owner_key is not null and v_owner_key = p_viewer_key)
     or (auth.uid() is not null and auth.uid() = v_owner_id)
     or public.is_script_admin() then
    return coalesce(v_view_count, 0);
  end if;

  insert into public.script_views (script_id, viewer_key)
  values (p_script_id, p_viewer_key)
  on conflict (script_id, viewer_key) do nothing;

  get diagnostics v_inserted = row_count;
  if v_inserted > 0 then
    update public.scripts
    set view_count = coalesce(view_count, 0) + 1
    where id = p_script_id and status = 'approved'
    returning view_count into v_view_count;
  end if;

  return coalesce(v_view_count, 0);
end;
$$;

revoke all on function public.record_script_view(uuid, uuid) from public;
grant execute on function public.record_script_view(uuid, uuid) to anon, authenticated;

-- Public covers; uploads are restricted to the folder belonging to the signed-in user.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'script-covers',
  'script-covers',
  true,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp', 'image/gif']
)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Script covers are publicly readable" on storage.objects;
create policy "Script covers are publicly readable"
on storage.objects for select to public
using (bucket_id = 'script-covers');

drop policy if exists "Anyone can upload script covers" on storage.objects;
drop policy if exists "Members upload covers into their folder" on storage.objects;
create policy "Members upload covers into their folder"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'script-covers'
  and (storage.foldername(name))[1] = auth.uid()::text
);
