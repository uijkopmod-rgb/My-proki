create extension if not exists pgcrypto;

create table if not exists public.scripts (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 2 and 80),
  category text not null default 'ทั่วไป' check (char_length(category) between 1 and 40),
  description text not null default '' check (char_length(description) <= 300),
  youtube_url text,
  cover_url text,
  script_url text,
  script_code text not null check (char_length(script_code) between 1 and 80000),
  status text not null default 'approved' check (status in ('pending', 'approved', 'rejected')),
  submitter_key uuid,
  view_count bigint not null default 0 check (view_count >= 0),
  created_at timestamptz not null default now()
);

alter table public.scripts add column if not exists script_url text;
alter table public.scripts add column if not exists submitter_key uuid;
alter table public.scripts add column if not exists view_count bigint not null default 0;
alter table public.scripts alter column status set default 'approved';
update public.scripts set status = 'approved' where status = 'pending';
update public.scripts set view_count = 0 where view_count is null;

create index if not exists scripts_approved_views_idx
  on public.scripts (status, view_count desc, created_at desc);

create or replace function public.prevent_duplicate_script_title()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  new.title := regexp_replace(trim(coalesce(new.title, '')), '\s+', ' ', 'g');
  perform pg_advisory_xact_lock(hashtextextended(lower(new.title), 0));

  if exists (
    select 1 from public.scripts s
    where lower(regexp_replace(btrim(s.title), '\s+', ' ', 'g')) = lower(new.title)
      and s.id is distinct from new.id
  ) then
    raise exception 'มีชื่อสคริปต์นี้อยู่แล้ว กรุณาใช้ชื่ออื่น'
      using errcode = '23505';
  end if;

  return new;
end;
$$;

drop trigger if exists scripts_prevent_duplicate_title on public.scripts;
create trigger scripts_prevent_duplicate_title
before insert or update of title on public.scripts
for each row execute function public.prevent_duplicate_script_title();
revoke all on function public.prevent_duplicate_script_title() from public;

-- Add a unique index when the existing data has no duplicate titles.
-- The trigger above still blocks new duplicates if older rows already collide.
do $$
begin
  if not exists (
    select lower(regexp_replace(btrim(title), '\s+', ' ', 'g'))
    from public.scripts
    group by lower(regexp_replace(btrim(title), '\s+', ' ', 'g'))
    having count(*) > 1
  ) then
    create unique index if not exists scripts_title_unique_ci_idx
      on public.scripts (lower(regexp_replace(btrim(title), '\s+', ' ', 'g')));
  end if;
end;
$$;

alter table public.scripts enable row level security;
grant select, insert on public.scripts to anon, authenticated;
revoke update, delete on public.scripts from anon, authenticated;

drop policy if exists "Public can read approved scripts" on public.scripts;
create policy "Public can read approved scripts"
on public.scripts for select to anon, authenticated
using (status = 'approved');

drop policy if exists "Public can submit pending scripts" on public.scripts;
drop policy if exists "Public can submit approved scripts" on public.scripts;
create policy "Public can submit approved scripts"
on public.scripts for insert to anon, authenticated
with check (status = 'approved' and submitter_key is not null and view_count = 0);

create table if not exists public.script_views (
  script_id uuid not null references public.scripts(id) on delete cascade,
  viewer_key uuid not null,
  viewed_at timestamptz not null default now(),
  primary key (script_id, viewer_key)
);
alter table public.script_views enable row level security;
revoke all on public.script_views from anon, authenticated;

create or replace function public.record_script_view(p_script_id uuid, p_viewer_key uuid)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner_key uuid;
  v_view_count bigint;
  v_inserted integer := 0;
begin
  if p_script_id is null or p_viewer_key is null then
    return 0;
  end if;

  select view_count, submitter_key
    into v_view_count, v_owner_key
  from public.scripts
  where id = p_script_id and status = 'approved';

  if not found then
    return 0;
  end if;

  if v_owner_key is not null and v_owner_key = p_viewer_key then
    return coalesce(v_view_count, 0);
  end if;

  insert into public.script_views (script_id, viewer_key)
  values (p_script_id, p_viewer_key)
  on conflict (script_id, viewer_key) do nothing;

  get diagnostics v_inserted = row_count;
  if v_inserted > 0 then
    update public.scripts
    set view_count = coalesce(view_count, 0) + 1
    where id = p_script_id
    returning view_count into v_view_count;
  end if;

  return coalesce(v_view_count, 0);
end;
$$;
revoke all on function public.record_script_view(uuid, uuid) from public;
grant execute on function public.record_script_view(uuid, uuid) to anon, authenticated;

create table if not exists public.script_search_terms (
  term text primary key check (char_length(term) between 2 and 60),
  search_count bigint not null default 0 check (search_count >= 0),
  updated_at timestamptz not null default now()
);
alter table public.script_search_terms enable row level security;
revoke all on public.script_search_terms from anon, authenticated;

create or replace function public.record_script_search(p_term text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_term text;
begin
  v_term := lower(regexp_replace(trim(coalesce(p_term, '')), '\s+', ' ', 'g'));
  if char_length(v_term) < 2 or char_length(v_term) > 60 then
    return;
  end if;

  insert into public.script_search_terms (term, search_count, updated_at)
  values (v_term, 1, now())
  on conflict (term) do update
    set search_count = public.script_search_terms.search_count + 1,
        updated_at = now();
end;
$$;
revoke all on function public.record_script_search(text) from public;
grant execute on function public.record_script_search(text) to anon, authenticated;

-- The Admin login feature has been removed from this site.
drop function if exists public.is_script_admin();
drop table if exists public.script_admins;

create or replace function public.get_popular_script_searches(p_limit integer default 8)
returns table(search_term text, search_count bigint)
language sql
stable
security definer
set search_path = public
as $$
  select term, script_search_terms.search_count
  from public.script_search_terms
  order by script_search_terms.search_count desc, updated_at desc
  limit greatest(1, least(coalesce(p_limit, 8), 10));
$$;
revoke all on function public.get_popular_script_searches(integer) from public;
grant execute on function public.get_popular_script_searches(integer) to anon, authenticated;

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
create policy "Anyone can upload script covers"
on storage.objects for insert to anon, authenticated
with check (bucket_id = 'script-covers');
