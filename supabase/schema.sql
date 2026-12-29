-- إعداد موقع الصور والمحادثات الخاصة
-- شغّل هذا الملف مرة واحدة في Supabase SQL Editor.

create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default 'Guest',
  avatar_url text,
  is_owner boolean not null default false,
  is_blocked boolean not null default false,
  last_seen timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.posts (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references public.profiles(id) on delete cascade,
  image_path text not null,
  thumb_path text,
  caption text check (char_length(coalesce(caption, '')) <= 300),
  status text not null default 'visible' check (status in ('visible', 'hidden')),
  created_at timestamptz not null default now()
);

create table if not exists public.conversations (
  id uuid primary key default gen_random_uuid(),
  guest_id uuid not null references public.profiles(id) on delete cascade,
  owner_id uuid not null references public.profiles(id) on delete cascade,
  last_message_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (guest_id, owner_id),
  check (guest_id <> owner_id)
);

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  sender_id uuid not null references public.profiles(id) on delete cascade,
  kind text not null check (kind in ('text', 'image')),
  body text check (char_length(coalesce(body, '')) <= 2000),
  image_path text,
  read_at timestamptz,
  created_at timestamptz not null default now(),
  check (
    (kind = 'text' and nullif(trim(coalesce(body, '')), '') is not null and image_path is null)
    or
    (kind = 'image' and image_path is not null)
  )
);

create table if not exists public.reports (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts(id) on delete cascade,
  reporter_id uuid not null references public.profiles(id) on delete cascade,
  reason text,
  created_at timestamptz not null default now(),
  unique (post_id, reporter_id)
);

-- Compatibility with databases that already have older versions of these tables
-- (create table if not exists above does not add columns to existing tables).
alter table public.profiles add column if not exists username text;
alter table public.profiles add column if not exists is_online boolean not null default false;
alter table public.profiles add column if not exists last_seen timestamptz;
alter table public.profiles add column if not exists last_seen_at timestamptz;
alter table public.profiles alter column display_name set default 'Guest';
alter table public.posts add column if not exists thumb_path text;
alter table public.posts add column if not exists status text not null default 'visible';
alter table public.conversations add column if not exists last_message_at timestamptz not null default now();
alter table public.conversations add column if not exists updated_at timestamptz not null default now();
alter table public.conversations add column if not exists owner_id uuid references public.profiles(id) on delete cascade;
alter table public.messages add column if not exists conversation_id uuid references public.conversations(id) on delete cascade;
alter table public.messages add column if not exists sender_id uuid references public.profiles(id) on delete cascade;
alter table public.messages add column if not exists sender_username text;
alter table public.messages add column if not exists kind text not null default 'text';
alter table public.messages add column if not exists image_path text;
alter table public.messages add column if not exists read_at timestamptz;
alter table public.reports add column if not exists post_id uuid references public.posts(id) on delete cascade;

create index if not exists posts_created_idx on public.posts (created_at desc);
create index if not exists posts_author_idx on public.posts (author_id);
create index if not exists conversations_last_idx on public.conversations (last_message_at desc);
create index if not exists messages_conversation_idx on public.messages (conversation_id, created_at);
create index if not exists messages_unread_idx on public.messages (read_at) where read_at is null;

create or replace function public.is_owner()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and is_owner = true
  );
$$;

create or replace function public.is_blocked()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and is_blocked = true
  );
$$;

create or replace function public.protect_profile_flags()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null
     and not public.is_owner()
     and (new.is_owner is distinct from old.is_owner
          or new.is_blocked is distinct from old.is_blocked) then
    raise exception 'لا يمكن تغيير صلاحيات الحساب';
  end if;
  return new;
end;
$$;

drop trigger if exists protect_profile_flags_trigger on public.profiles;
create trigger protect_profile_flags_trigger
before update on public.profiles
for each row execute function public.protect_profile_flags();

create or replace function public.limit_posts()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if (select count(*) from public.posts
      where author_id = new.author_id
        and created_at > now() - interval '1 minute') >= 3 then
    raise exception 'انتظر قليلًا قبل نشر صورة أخرى';
  end if;
  return new;
end;
$$;

drop trigger if exists limit_posts_trigger on public.posts;
create trigger limit_posts_trigger
before insert on public.posts
for each row execute function public.limit_posts();

create or replace function public.limit_messages()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if (select count(*) from public.messages
      where sender_id = new.sender_id
        and created_at > now() - interval '1 minute') >= 30 then
    raise exception 'انتظر قليلًا قبل إرسال المزيد';
  end if;
  return new;
end;
$$;

drop trigger if exists limit_messages_trigger on public.messages;
create trigger limit_messages_trigger
before insert on public.messages
for each row execute function public.limit_messages();

create or replace function public.touch_conversation()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.conversations
  set last_message_at = new.created_at
  where id = new.conversation_id;
  return new;
end;
$$;

drop trigger if exists touch_conversation_trigger on public.messages;
create trigger touch_conversation_trigger
after insert on public.messages
for each row execute function public.touch_conversation();

-- Supabase no longer exposes new public tables to the Data API automatically.
-- Grant only the operations the app uses; RLS policies below restrict the rows.
grant select on public.profiles, public.posts to anon;
grant select, insert, update on public.profiles to authenticated;
grant select, insert, update, delete on public.posts to authenticated;
grant select, insert, update on public.conversations to authenticated;
grant select, insert, update on public.messages to authenticated;
grant select, insert on public.reports to authenticated;
grant select, insert, update, delete
  on public.profiles, public.posts, public.conversations, public.messages, public.reports
  to service_role;
grant execute on function public.is_owner(), public.is_blocked() to anon, authenticated;

alter table public.profiles enable row level security;
alter table public.posts enable row level security;
alter table public.conversations enable row level security;
alter table public.messages enable row level security;
alter table public.reports enable row level security;

drop policy if exists "profiles are readable" on public.profiles;
create policy "profiles are readable"
on public.profiles for select
to anon, authenticated
using (true);

drop policy if exists "users create own profile" on public.profiles;
create policy "users create own profile"
on public.profiles for insert
to authenticated
with check (id = auth.uid() and is_owner = false and is_blocked = false);

drop policy if exists "users or owner update profiles" on public.profiles;
create policy "users or owner update profiles"
on public.profiles for update
to authenticated
using (id = auth.uid() or public.is_owner())
with check (id = auth.uid() or public.is_owner());

drop policy if exists "visible posts are readable" on public.posts;
create policy "visible posts are readable"
on public.posts for select
to anon, authenticated
using (status = 'visible' or author_id = auth.uid() or public.is_owner());

drop policy if exists "users publish own posts" on public.posts;
create policy "users publish own posts"
on public.posts for insert
to authenticated
with check (author_id = auth.uid() and status = 'visible' and not public.is_blocked());

drop policy if exists "author or owner updates posts" on public.posts;
create policy "author or owner updates posts"
on public.posts for update
to authenticated
using (author_id = auth.uid() or public.is_owner())
with check (author_id = auth.uid() or public.is_owner());

drop policy if exists "author or owner deletes posts" on public.posts;
create policy "author or owner deletes posts"
on public.posts for delete
to authenticated
using (author_id = auth.uid() or public.is_owner());

drop policy if exists "participants read conversations" on public.conversations;
create policy "participants read conversations"
on public.conversations for select
to authenticated
using (guest_id = auth.uid() or owner_id = auth.uid());

drop policy if exists "guest starts conversation with owner" on public.conversations;
create policy "guest starts conversation with owner"
on public.conversations for insert
to authenticated
with check (
  guest_id = auth.uid()
  and not public.is_blocked()
  and exists (
    select 1 from public.profiles
    where id = owner_id and is_owner = true
  )
);

drop policy if exists "participants update conversations" on public.conversations;
create policy "participants update conversations"
on public.conversations for update
to authenticated
using (guest_id = auth.uid() or owner_id = auth.uid())
with check (guest_id = auth.uid() or owner_id = auth.uid());

drop policy if exists "participants read messages" on public.messages;
create policy "participants read messages"
on public.messages for select
to authenticated
using (exists (
  select 1 from public.conversations c
  where c.id = conversation_id
    and (c.guest_id = auth.uid() or c.owner_id = auth.uid())
));

drop policy if exists "participants send messages" on public.messages;
create policy "participants send messages"
on public.messages for insert
to authenticated
with check (
  sender_id = auth.uid()
  and not public.is_blocked()
  and exists (
    select 1 from public.conversations c
    where c.id = conversation_id
      and (c.guest_id = auth.uid() or c.owner_id = auth.uid())
  )
);

drop policy if exists "receiver marks messages read" on public.messages;
create policy "receiver marks messages read"
on public.messages for update
to authenticated
using (
  sender_id <> auth.uid()
  and exists (
    select 1 from public.conversations c
    where c.id = conversation_id
      and (c.guest_id = auth.uid() or c.owner_id = auth.uid())
  )
)
with check (
  sender_id <> auth.uid()
  and exists (
    select 1 from public.conversations c
    where c.id = conversation_id
      and (c.guest_id = auth.uid() or c.owner_id = auth.uid())
  )
);

drop policy if exists "users report posts" on public.reports;
create policy "users report posts"
on public.reports for insert
to authenticated
with check (reporter_id = auth.uid() and not public.is_blocked());

drop policy if exists "owner reads reports" on public.reports;
create policy "owner reads reports"
on public.reports for select
to authenticated
using (public.is_owner());

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('public-posts', 'public-posts', true, 5242880, array['image/webp', 'image/jpeg', 'image/png']),
  ('private-chat', 'private-chat', false, 5242880, array['image/webp', 'image/jpeg', 'image/png'])
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "public post images are readable" on storage.objects;
create policy "public post images are readable"
on storage.objects for select
to anon, authenticated
using (bucket_id = 'public-posts');

drop policy if exists "users upload own public images" on storage.objects;
create policy "users upload own public images"
on storage.objects for insert
to authenticated
with check (
  bucket_id = 'public-posts'
  and (storage.foldername(name))[1] = auth.uid()::text
  and not public.is_blocked()
);

drop policy if exists "users delete own public images" on storage.objects;
create policy "users delete own public images"
on storage.objects for delete
to authenticated
using (
  bucket_id = 'public-posts'
  and ((storage.foldername(name))[1] = auth.uid()::text or public.is_owner())
);

drop policy if exists "participants read private images" on storage.objects;
create policy "participants read private images"
on storage.objects for select
to authenticated
using (
  bucket_id = 'private-chat'
  and exists (
    select 1 from public.conversations c
    where c.id::text = (storage.foldername(name))[1]
      and (c.guest_id = auth.uid() or c.owner_id = auth.uid())
  )
);

drop policy if exists "participants upload private images" on storage.objects;
create policy "participants upload private images"
on storage.objects for insert
to authenticated
with check (
  bucket_id = 'private-chat'
  and (storage.foldername(name))[2] = auth.uid()::text
  and not public.is_blocked()
  and exists (
    select 1 from public.conversations c
    where c.id::text = (storage.foldername(name))[1]
      and (c.guest_id = auth.uid() or c.owner_id = auth.uid())
  )
);

drop policy if exists "senders delete private images" on storage.objects;
create policy "senders delete private images"
on storage.objects for delete
to authenticated
using (
  bucket_id = 'private-chat'
  and ((storage.foldername(name))[2] = auth.uid()::text or public.is_owner())
);

do $$
begin
  begin
    alter publication supabase_realtime add table public.posts;
  exception when duplicate_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.profiles;
  exception when duplicate_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.conversations;
  exception when duplicate_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.messages;
  exception when duplicate_object then null;
  end;
end $$;

notify pgrst, 'reload schema';

-- Group chat + private chats between any members (2026-12-20)
create table if not exists public.group_messages (
  id uuid primary key default gen_random_uuid(),
  sender_id uuid not null references public.profiles(id) on delete cascade,
  kind text not null default 'text',
  body text,
  image_path text,
  created_at timestamptz not null default now()
);
create index if not exists group_messages_created_idx on public.group_messages (created_at);
grant select, insert, delete on public.group_messages to authenticated;
alter table public.group_messages enable row level security;
drop policy if exists "members read group messages" on public.group_messages;
create policy "members read group messages" on public.group_messages
  for select to authenticated using (true);
drop policy if exists "members send group messages" on public.group_messages;
create policy "members send group messages" on public.group_messages
  for insert to authenticated
  with check (sender_id = auth.uid() and not public.is_blocked());
drop policy if exists "sender or owner deletes group messages" on public.group_messages;
create policy "sender or owner deletes group messages" on public.group_messages
  for delete to authenticated
  using (sender_id = auth.uid() or public.is_owner());
drop policy if exists "guest starts conversation with owner" on public.conversations;
drop policy if exists "members start private conversations" on public.conversations;
create policy "members start private conversations" on public.conversations
  for insert to authenticated with check (
    guest_id = auth.uid()
    and owner_id <> auth.uid()
    and not public.is_blocked()
    and exists (select 1 from public.profiles where id = owner_id)
  );
do $$ begin
  if not exists (select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public'
      and tablename = 'group_messages') then
    alter publication supabase_realtime add table public.group_messages;
  end if;
end $$;
notify pgrst, 'reload schema';

-- Guest marker so the members list can hide offline guests (2026-12-20).
alter table public.profiles add column if not exists is_guest boolean not null default false;
update public.profiles set is_guest = true where display_name like 'Guest%';

-- Emoji reactions on public posts (2026-12-20), Telegram-style counts.
create table if not exists public.reactions (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  emoji text not null check (char_length(emoji) between 1 and 16),
  created_at timestamptz not null default now(),
  unique (post_id, user_id, emoji)
);
create index if not exists reactions_post_idx on public.reactions (post_id);
alter table public.reactions enable row level security;
grant select, insert, delete on public.reactions to authenticated;
drop policy if exists "members read reactions" on public.reactions;
create policy "members read reactions" on public.reactions for select to authenticated using (true);
drop policy if exists "members add own reactions" on public.reactions;
create policy "members add own reactions" on public.reactions for insert to authenticated
  with check (user_id = auth.uid() and not public.is_blocked());
drop policy if exists "own or owner deletes reactions" on public.reactions;
create policy "own or owner deletes reactions" on public.reactions for delete to authenticated
  using (user_id = auth.uid() or public.is_owner());
do $$ begin
  alter publication supabase_realtime add table public.reactions;
exception when duplicate_object then null; end $$;

-- Member-to-member conversations: drop the legacy one-conversation-per-guest
-- constraint, keep one conversation per pair of members (2026-12-20).
alter table public.conversations drop constraint if exists conversations_guest_id_key;
create unique index if not exists conversations_pair_unique_idx
  on public.conversations (least(guest_id, owner_id), greatest(guest_id, owner_id));

-- @username system + profile cover (2026-12-20).
alter table public.profiles add column if not exists username_changed_at timestamptz;
alter table public.profiles add column if not exists cover_url text;
alter table public.profiles drop constraint if exists profiles_username_format;
alter table public.profiles add constraint profiles_username_format check (
  username is null or (
    char_length(username) between 3 and 24
    and username ~ '^[a-z0-9]([a-z0-9._]{1,22}[a-z0-9])?$'
    and username !~ '[._]{2}'
  )
);
create unique index if not exists profiles_username_unique_idx
  on public.profiles (lower(username)) where username is not null;
create or replace function public.guard_username()
returns trigger language plpgsql as $$
declare stem text;
begin
  if new.username is not null then
    new.username := lower(new.username);
    stem := regexp_replace(new.username, '[._0-9]', '', 'g');
    if stem in ('admin','administrator','support','owner','dmca','login','signup','account','photos','chats','home','api','www','root','system','moderator','mod','help','about','terms','privacy','guest','user','users','profile','settings','official')
       or (stem = 'kttatsa' and not coalesce(new.is_owner, false)) then
      raise exception 'username reserved';
    end if;
    if old.username is distinct from new.username then
      new.username_changed_at := now();
    end if;
  end if;
  return new;
end $$;
drop trigger if exists profiles_guard_username on public.profiles;
create trigger profiles_guard_username
  before insert or update of username on public.profiles
  for each row execute function public.guard_username();

-- Admin panel (2026-12-29): owner can dismiss reports.
grant delete on public.reports to authenticated;
drop policy if exists "owner deletes reports" on public.reports;
create policy "owner deletes reports" on public.reports
  for delete to authenticated using (public.is_owner());
notify pgrst, 'reload schema';

-- is_guest must match the auth account type (2026-12-30): old guest
-- profiles named "مستخدم" kept the default false and looked registered.
create or replace function public.sync_profile_is_guest()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  select coalesce(is_anonymous, false) into new.is_guest
  from auth.users where id = new.id;
  return new;
end $$;
drop trigger if exists profiles_sync_is_guest on public.profiles;
create trigger profiles_sync_is_guest
  before insert on public.profiles
  for each row execute function public.sync_profile_is_guest();
update public.profiles p set is_guest = coalesce(u.is_anonymous, false)
from auth.users u
where u.id = p.id and p.is_guest is distinct from coalesce(u.is_anonymous, false);

-- Anonymous publishing (2026-12-30): author identity masked in feed view,
-- direct posts reads hide anonymous rows from everyone but author/owner.
alter table public.posts add column if not exists is_anonymous boolean not null default false;
drop policy if exists "visible posts are readable" on public.posts;
create policy "visible posts are readable" on public.posts for select to anon, authenticated
using ((status = 'visible' and not is_anonymous) or author_id = auth.uid() or public.is_owner());
create or replace view public.posts_feed as
select p.id, p.image_path, p.thumb_path, p.caption, p.status, p.created_at, p.is_anonymous,
  (p.author_id = auth.uid()) as is_mine,
  case when p.is_anonymous and p.author_id <> auth.uid() and not public.is_owner() then null else p.author_id end as author_id,
  case when p.is_anonymous and p.author_id <> auth.uid() and not public.is_owner() then null else pr.display_name end as author_display_name,
  case when p.is_anonymous and p.author_id <> auth.uid() and not public.is_owner() then null else pr.avatar_url end as author_avatar_url,
  case when p.is_anonymous and p.author_id <> auth.uid() and not public.is_owner() then false else coalesce(pr.is_owner,false) end as author_is_owner,
  case when p.is_anonymous and p.author_id <> auth.uid() and not public.is_owner() then null else pr.username end as author_username
from public.posts p left join public.profiles pr on pr.id = p.author_id
where p.status = 'visible';
grant select on public.posts_feed to anon, authenticated;
notify pgrst, 'reload schema';
