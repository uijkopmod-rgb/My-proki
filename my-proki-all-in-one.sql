-- My-proki combined database setup.
-- Includes anonymous profiles, Official owner claim, script publishing,
-- view/search tracking, public script covers, and timed Official moderation.
-- Run this file once in the existing Supabase project.
-- It is designed to preserve existing scripts and cover files.

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null check (char_length(btrim(username)) between 2 and 24),
  created_at timestamptz not null default now()
);

create unique index if not exists profiles_username_ci_unique
  on public.profiles (lower(btrim(username)));

alter table public.scripts
  add column if not exists submitter_id uuid,
  add column if not exists submitter_key uuid,
  add column if not exists script_url text,
  add column if not exists view_count bigint not null default 0;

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

create table if not exists public.script_official_owner (
  slot smallint primary key default 1 check (slot = 1),
  user_id uuid not null unique references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.script_official_owner enable row level security;
revoke all on public.script_official_owner from anon, authenticated;
alter table public.script_admins enable row level security;
revoke all on public.script_admins from anon, authenticated;

-- If an older profile already uses FORTUNE HUB, preserve that profile as the owner.
insert into public.script_official_owner (slot, user_id)
select 1, id
from public.profiles
where upper(regexp_replace(btrim(username), '\s+', ' ', 'g')) = 'FORTUNE HUB'
order by created_at asc
limit 1
on conflict (slot) do nothing;

alter table public.profiles enable row level security;
grant select on public.profiles to anon, authenticated;
drop policy if exists "Public profiles are readable" on public.profiles;
create policy "Public profiles are readable"
on public.profiles for select to anon, authenticated
using (true);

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
    raise exception 'ไม่พบโปรไฟล์อุปกรณ์ กรุณารีเฟรชหน้า';
  end if;

  v_username := regexp_replace(btrim(coalesce(p_username, '')), '\s+', ' ', 'g');
  if char_length(v_username) < 2 or char_length(v_username) > 24 then
    raise exception 'ชื่อโปรไฟล์ต้องมีความยาว 2 ถึง 24 ตัวอักษร';
  end if;

  if upper(v_username) = 'FORTUNE HUB' then
    insert into public.script_official_owner (slot, user_id)
    values (1, auth.uid())
    on conflict (slot) do nothing;

    if not exists (
      select 1 from public.script_official_owner
      where slot = 1 and user_id = auth.uid()
    ) then
      raise exception 'ชื่อ FORTUNE HUB ถูกสงวนไว้สำหรับบัญชีทางการ';
    end if;
  end if;

  insert into public.profiles (id, username)
  values (auth.uid(), v_username)
  on conflict (id) do update
    set username = excluded.username;
end;
$$;

revoke all on function public.set_my_profile(text) from public;
grant execute on function public.set_my_profile(text) to authenticated;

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
    select 1 from public.script_official_owner
    where slot = 1 and user_id = auth.uid()
  );
$$;

revoke all on function public.is_script_admin() from public;
grant execute on function public.is_script_admin() to authenticated;

-- Anonymous sessions have the authenticated role in Supabase.
-- A profile must exist before that session can publish a script.
alter table public.scripts enable row level security;
grant select on public.scripts to anon, authenticated;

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
  and exists (select 1 from public.profiles where profiles.id = auth.uid())
);

-- Only the original Official owner (or an existing trusted script_admins row) may delete scripts.
grant delete on public.scripts to authenticated;
drop policy if exists "Only official admins can delete scripts" on public.scripts;
create policy "Only official admins can delete scripts"
on public.scripts for delete to authenticated
using (public.is_script_admin());

drop policy if exists "Public can read approved scripts" on public.scripts;
create policy "Public can read approved scripts"
on public.scripts for select to anon, authenticated
using (status = 'approved');

-- View counting: one view per browser key and script; do not count the author or Official Admin.
create table if not exists public.script_views (
  script_id uuid not null references public.scripts(id) on delete cascade,
  viewer_key uuid not null,
  created_at timestamptz not null default now(),
  primary key (script_id, viewer_key)
);
alter table public.script_views enable row level security;
revoke all on public.script_views from anon, authenticated;
create unique index if not exists script_views_script_viewer_unique
  on public.script_views (script_id, viewer_key);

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
  if p_script_id is null or p_viewer_key is null then return 0; end if;
  select view_count, submitter_key, submitter_id
    into v_view_count, v_owner_key, v_owner_id
  from public.scripts
  where id = p_script_id and status = 'approved';
  if not found then return 0; end if;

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

-- Search terms used for the Popular chips in Explore.
create table if not exists public.anonymous_script_searches (
  search_term text primary key,
  search_count bigint not null default 0,
  updated_at timestamptz not null default now()
);
alter table public.anonymous_script_searches enable row level security;
revoke all on public.anonymous_script_searches from anon, authenticated;

create or replace function public.record_script_search(p_term text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare v_term text;
begin
  v_term := regexp_replace(btrim(coalesce(p_term, '')), '\s+', ' ', 'g');
  if char_length(v_term) < 2 or char_length(v_term) > 60 then return; end if;
  insert into public.anonymous_script_searches(search_term, search_count, updated_at)
  values (v_term, 1, now())
  on conflict (search_term) do update
    set search_count = public.anonymous_script_searches.search_count + 1,
        updated_at = now();
end;
$$;

create or replace function public.get_popular_script_searches(p_limit integer default 8)
returns table(search_term text, search_count bigint)
language sql
stable
security definer
set search_path = public
as $$
  select s.search_term, s.search_count
  from public.anonymous_script_searches s
  order by s.search_count desc, s.updated_at desc
  limit greatest(1, least(coalesce(p_limit, 8), 20));
$$;
revoke all on function public.record_script_search(text) from public;
revoke all on function public.get_popular_script_searches(integer) from public;
grant execute on function public.record_script_search(text) to anon, authenticated;
grant execute on function public.get_popular_script_searches(integer) to anon, authenticated;

-- Prevent duplicate script titles regardless of case or repeated spaces.
create or replace function public.prevent_duplicate_script_title()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.status = 'approved' then
    perform pg_advisory_xact_lock(hashtext(lower(regexp_replace(btrim(new.title), '\s+', ' ', 'g'))));
    if exists (
      select 1 from public.scripts s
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

-- Cover storage: public image reads, owner-folder uploads, reads, and replacements.
-- This does not delete previously uploaded cover files.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'script-covers',
  'script-covers',
  true,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp', 'image/gif']
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

-- Remove previous My-proki Storage policy names before creating the combined set.
drop policy if exists "Script covers are publicly readable" on storage.objects;
drop policy if exists "Anyone can upload script covers" on storage.objects;
drop policy if exists "Members upload covers into their folder" on storage.objects;
drop policy if exists "My-proki public cover read" on storage.objects;
drop policy if exists "My-proki authenticated cover upload" on storage.objects;
drop policy if exists "My-proki cover owner read" on storage.objects;
drop policy if exists "My-proki cover owner insert" on storage.objects;
drop policy if exists "My-proki cover owner update" on storage.objects;

create policy "Script covers are publicly readable"
on storage.objects
for select
to public
using (bucket_id = 'script-covers');

create policy "My-proki cover owner read"
on storage.objects
for select
to authenticated
using (
  bucket_id = 'script-covers'
  and (storage.foldername(name))[1] = (select auth.jwt() ->> 'sub')
);

create policy "My-proki cover owner insert"
on storage.objects
for insert
to authenticated
with check (
  bucket_id = 'script-covers'
  and (select auth.jwt() ->> 'sub') is not null
  and (storage.foldername(name))[1] = (select auth.jwt() ->> 'sub')
);

create policy "My-proki cover owner update"
on storage.objects
for update
to authenticated
using (
  bucket_id = 'script-covers'
  and (storage.foldername(name))[1] = (select auth.jwt() ->> 'sub')
)
with check (
  bucket_id = 'script-covers'
  and (storage.foldername(name))[1] = (select auth.jwt() ->> 'sub')
);

-- Verify the main schema and Storage bucket.
select id, name, public, file_size_limit, allowed_mime_types
from storage.buckets
where id = 'script-covers';

select policyname, cmd, roles
from pg_policies
where schemaname = 'storage'
  and tablename = 'objects'
  and policyname in (
    'Script covers are publicly readable',
    'My-proki cover owner read',
    'My-proki cover owner insert',
    'My-proki cover owner update'
  )
order by policyname;

-- =====================================================================
-- OFFICIAL MODERATION AND TIMED ACCOUNT BAN SYSTEM
-- =====================================================================

create table if not exists public.script_user_bans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  banned_by uuid references auth.users(id) on delete set null,
  banned_by_username text not null,
  reason text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  constraint script_user_bans_reason_length
    check (reason is null or char_length(reason) <= 500),
  constraint script_user_bans_valid_period
    check (expires_at > created_at)
);

create index if not exists script_user_bans_active_user_idx
  on public.script_user_bans (user_id, expires_at desc)
  where revoked_at is null;

alter table public.script_user_bans enable row level security;
revoke all on public.script_user_bans from anon, authenticated;

-- Allow realtime listeners to read only their own ban rows.
-- Official/Admin accounts can read rows through the same restricted policy.
grant select on public.script_user_bans to authenticated;
drop policy if exists "My-proki ban realtime read" on public.script_user_bans;
create policy "My-proki ban realtime read"
on public.script_user_bans
for select
to authenticated
using (
  user_id = auth.uid()
  or public.is_script_admin()
);

-- Enable Postgres Changes for the ban table in Supabase Realtime.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1
       from pg_publication_tables
       where pubname = 'supabase_realtime'
         and schemaname = 'public'
         and tablename = 'script_user_bans'
     ) then
    execute 'alter publication supabase_realtime add table public.script_user_bans';
  end if;
end;
$$;

create or replace function public.is_my_script_account_banned()
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select auth.uid() is not null and exists (
    select 1
    from public.script_user_bans b
    where b.user_id = auth.uid()
      and b.revoked_at is null
      and b.expires_at > now()
  );
$$;

revoke all on function public.is_my_script_account_banned() from public;
grant execute on function public.is_my_script_account_banned() to authenticated;

create or replace function public.get_my_script_ban()
returns table (
  expires_at timestamptz,
  reason text,
  banned_by_username text,
  created_at timestamptz
)
language sql
stable
security definer
set search_path = public, auth
as $$
  select b.expires_at, b.reason, b.banned_by_username, b.created_at
  from public.script_user_bans b
  where b.user_id = auth.uid()
    and b.revoked_at is null
    and b.expires_at > now()
  order by b.created_at desc
  limit 1;
$$;

revoke all on function public.get_my_script_ban() from public;
grant execute on function public.get_my_script_ban() to authenticated;

create or replace function public.official_list_scripts_for_moderation(p_limit integer default 1000)
returns table (
  script_id uuid,
  title text,
  category text,
  description text,
  script_code text,
  created_at timestamptz,
  cover_url text,
  status text,
  author_id uuid,
  author_username text
)
language plpgsql
security definer
set search_path = public, auth
as $$
begin
  if not public.is_script_admin() then
    raise exception 'ไม่มีสิทธิ์ใช้งานเครื่องมือ Official';
  end if;

  return query
  select
    s.id,
    coalesce(s.title, 'Untitled Script')::text,
    coalesce(s.category::text, 'ทั่วไป'),
    coalesce(s.description, '')::text,
    coalesce(s.script_code, '')::text,
    s.created_at,
    s.cover_url::text,
    s.status::text,
    s.submitter_id,
    p.username::text
  from public.scripts s
  left join public.profiles p on p.id = s.submitter_id
  order by s.created_at desc
  limit greatest(1, least(coalesce(p_limit, 1000), 1000));
end;
$$;

revoke all on function public.official_list_scripts_for_moderation(integer) from public;
grant execute on function public.official_list_scripts_for_moderation(integer) to authenticated;

-- Official-only account list: includes active bans and all past ban records.
create or replace function public.official_list_script_bans(p_limit integer default 1000)
returns table (
  ban_id uuid,
  user_id uuid,
  username text,
  banned_by_username text,
  reason text,
  created_at timestamptz,
  expires_at timestamptz,
  revoked_at timestamptz,
  is_active boolean
)
language plpgsql
security definer
set search_path = public, auth
as $$
begin
  if not public.is_script_admin() then
    raise exception 'ไม่มีสิทธิ์ดูรายชื่อบัญชีที่ถูกแบน';
  end if;

  return query
  select
    b.id,
    b.user_id,
    coalesce(p.username, 'ไม่พบชื่อโปรไฟล์')::text,
    b.banned_by_username,
    b.reason,
    b.created_at,
    b.expires_at,
    b.revoked_at,
    (b.revoked_at is null and b.expires_at > now())
  from public.script_user_bans b
  left join public.profiles p on p.id = b.user_id
  order by b.created_at desc
  limit greatest(1, least(coalesce(p_limit, 1000), 1000));
end;
$$;

revoke all on function public.official_list_script_bans(integer) from public;
grant execute on function public.official_list_script_bans(integer) to authenticated;

create or replace function public.official_delete_script(p_script_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_deleted integer := 0;
begin
  if not public.is_script_admin() then
    raise exception 'ไม่มีสิทธิ์ลบ Script';
  end if;

  delete from public.scripts where id = p_script_id;
  get diagnostics v_deleted = row_count;
  return v_deleted > 0;
end;
$$;

revoke all on function public.official_delete_script(uuid) from public;
grant execute on function public.official_delete_script(uuid) to authenticated;

create or replace function public.official_ban_script_user(
  p_user_id uuid,
  p_duration_seconds integer,
  p_reason text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_target_username text;
  v_admin_username text;
  v_ban_id uuid;
  v_reason text;
begin
  if not public.is_script_admin() then
    raise exception 'ไม่มีสิทธิ์แบนบัญชีผู้ใช้';
  end if;

  if p_user_id is null then
    raise exception 'ไม่พบรหัสบัญชีเป้าหมาย';
  end if;

  if p_user_id = auth.uid() then
    raise exception 'ไม่สามารถแบนบัญชีของตัวเองได้';
  end if;

  if p_duration_seconds is null
     or p_duration_seconds < 1
     or p_duration_seconds > 432000 then
    raise exception 'ระยะเวลาแบนต้องอยู่ระหว่าง 1 วินาทีถึง 5 วัน';
  end if;

  select p.username
  into v_target_username
  from public.profiles p
  where p.id = p_user_id
  for update;

  if not found then
    raise exception 'ไม่พบโปรไฟล์บัญชีนี้';
  end if;

  if exists (
    select 1 from public.script_official_owner o
    where o.slot = 1 and o.user_id = p_user_id
  ) or exists (
    select 1 from public.script_admins a
    where a.user_id = p_user_id
  ) then
    raise exception 'ไม่สามารถแบนบัญชี Official หรือ Admin ได้';
  end if;

  select p.username
  into v_admin_username
  from public.profiles p
  where p.id = auth.uid();

  v_reason := nullif(left(btrim(coalesce(p_reason, '')), 500), '');

  update public.script_user_bans
  set revoked_at = now()
  where user_id = p_user_id
    and revoked_at is null
    and expires_at > now();

  insert into public.script_user_bans (
    user_id, banned_by, banned_by_username, reason, expires_at
  )
  values (
    p_user_id,
    auth.uid(),
    coalesce(v_admin_username, 'OFFICIAL ADMIN'),
    v_reason,
    now() + make_interval(secs => p_duration_seconds::double precision)
  )
  returning id into v_ban_id;

  return v_ban_id;
end;
$$;

revoke all on function public.official_ban_script_user(uuid, integer, text) from public;
grant execute on function public.official_ban_script_user(uuid, integer, text) to authenticated;

create or replace function public.official_revoke_script_ban(p_ban_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_updated integer := 0;
begin
  if not public.is_script_admin() then
    raise exception 'ไม่มีสิทธิ์ยกเลิกการแบน';
  end if;

  update public.script_user_bans
  set revoked_at = now()
  where id = p_ban_id
    and revoked_at is null
    and expires_at > now();

  get diagnostics v_updated = row_count;
  return v_updated > 0;
end;
$$;

revoke all on function public.official_revoke_script_ban(uuid) from public;
grant execute on function public.official_revoke_script_ban(uuid) to authenticated;

-- Block profile edits and script writes while the current account has an active ban.
create or replace function public.reject_banned_script_account_write()
returns trigger
language plpgsql
security definer
set search_path = public, auth
as $$
begin
  if auth.uid() is not null and public.is_my_script_account_banned() then
    raise exception 'บัญชีนี้ถูกระงับการใช้งานชั่วคราว';
  end if;
  return new;
end;
$$;

drop trigger if exists profiles_reject_banned_account_write on public.profiles;
create trigger profiles_reject_banned_account_write
before insert or update on public.profiles
for each row execute function public.reject_banned_script_account_write();

drop trigger if exists scripts_reject_banned_account_write on public.scripts;
create trigger scripts_reject_banned_account_write
before insert or update on public.scripts
for each row execute function public.reject_banned_script_account_write();

-- Re-apply the existing member publish policy with an active-ban condition.
drop policy if exists "Members can publish their own scripts" on public.scripts;
create policy "Members can publish their own scripts"
on public.scripts for insert to authenticated
with check (
  status = 'approved'
  and submitter_id = auth.uid()
  and exists (select 1 from public.profiles where profiles.id = auth.uid())
  and not public.is_my_script_account_banned()
);

-- Keep cover uploads and replacements disabled while a ban is active.
drop policy if exists "My-proki cover owner insert" on storage.objects;
create policy "My-proki cover owner insert"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'script-covers'
  and (select auth.jwt() ->> 'sub') is not null
  and (storage.foldername(name))[1] = (select auth.jwt() ->> 'sub')
  and not public.is_my_script_account_banned()
);

drop policy if exists "My-proki cover owner update" on storage.objects;
create policy "My-proki cover owner update"
on storage.objects for update
using (
  bucket_id = 'script-covers'
  and (storage.foldername(name))[1] = (select auth.jwt() ->> 'sub')
)
with check (
  bucket_id = 'script-covers'
  and (storage.foldername(name))[1] = (select auth.jwt() ->> 'sub')
  and not public.is_my_script_account_banned()
);

-- Verify moderation and realtime objects.
select table_name
from information_schema.tables
where table_schema = 'public'
  and table_name = 'script_user_bans';

select routine_name
from information_schema.routines
where routine_schema = 'public'
  and routine_name in (
    'get_my_script_ban',
    'official_list_scripts_for_moderation',
    'official_list_script_bans',
    'official_delete_script',
    'official_ban_script_user',
    'official_revoke_script_ban',
    'is_my_script_account_banned'
  )
order by routine_name;

select policyname, cmd, roles
from pg_policies
where schemaname = 'public'
  and tablename = 'script_user_bans'
order by policyname;

select schemaname, tablename
from pg_publication_tables
where pubname = 'supabase_realtime'
  and schemaname = 'public'
  and tablename = 'script_user_bans';

-- End of My-proki combined SQL.