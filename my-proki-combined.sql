-- My-proki anonymous profiles and one-time Official owner claim.
-- Run this in the existing Supabase project. It does not delete existing scripts.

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
-- This combines the original main-file behavior with the supplemental Storage permissions.
-- Public reads remain enabled; authenticated users can also inspect and update objects in their own folder.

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
-- This affects policy definitions only; it does not delete files or database rows.
drop policy if exists "Script covers are publicly readable" on storage.objects;
drop policy if exists "Anyone can upload script covers" on storage.objects;
drop policy if exists "Members upload covers into their folder" on storage.objects;
drop policy if exists "My-proki public cover read" on storage.objects;
drop policy if exists "My-proki authenticated cover upload" on storage.objects;
drop policy if exists "My-proki cover owner read" on storage.objects;
drop policy if exists "My-proki cover owner insert" on storage.objects;
drop policy if exists "My-proki cover owner update" on storage.objects;

-- Keep the original main-file behavior: images in this public bucket are publicly readable.
create policy "Script covers are publicly readable"
on storage.objects
for select
to public
using (bucket_id = 'script-covers');

-- Preserve the supplemental owner-folder read permission for authenticated sessions.
-- The policy is additive and does not narrow public image access above.
create policy "My-proki cover owner read"
on storage.objects
for select
to authenticated
using (
  bucket_id = 'script-covers'
  and (storage.foldername(name))[1] = (select auth.jwt() ->> 'sub')
);

-- Supabase anonymous Auth users use the authenticated Postgres role.
-- A user may upload only into a folder named with that user's Auth UUID.
create policy "My-proki cover owner insert"
on storage.objects
for insert
to authenticated
with check (
  bucket_id = 'script-covers'
  and (select auth.jwt() ->> 'sub') is not null
  and (storage.foldername(name))[1] = (select auth.jwt() ->> 'sub')
);

-- Allow replacing/updating an object only inside the same user's own folder.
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

-- Verification: the bucket and the four combined policies should be listed.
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
