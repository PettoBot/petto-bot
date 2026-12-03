-- Petto bot schema
-- Apply this schema to Petto's Discloud PostgreSQL database with psql.
-- The bot uses its private database connection and the dashboard API applies
-- its own request authentication and rate limiting.

-- ---------------------------------------------------------------------------
-- premium_entitlements / premium_slot_assignments: account-level Premium
-- ---------------------------------------------------------------------------
-- Premium belongs to the Discord user who owns the subscription. A user can
-- spend the slots included in that entitlement on the servers they manage.
-- There is deliberately no free-plan row: absence of an active entitlement
-- means Free, so a billing outage can never accidentally unlock Premium.
create table if not exists premium_entitlements (
  id                       bigserial primary key,
  user_id                  text not null,
  provider                 text not null default 'discord',
  provider_subscription_id text unique,
  plan_key                 text not null default 'premium-1',
  status                   text not null default 'pending' check (status in ('pending', 'active', 'past_due', 'canceled', 'expired')),
  slot_limit               integer not null default 0 check (slot_limit >= 0 and slot_limit <= 1000),
  current_period_end       timestamptz,
  metadata                 jsonb not null default '{}'::jsonb,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now()
);

create index if not exists idx_premium_entitlements_user on premium_entitlements(user_id);
create index if not exists idx_premium_entitlements_active on premium_entitlements(user_id, status) where status = 'active';
create index if not exists idx_premium_entitlements_updated_id on premium_entitlements(updated_at desc, id desc) where user_id is not null;
alter table premium_entitlements enable row level security;

-- A guild can only have one active Premium owner at a time. Reassigning a
-- slot is an explicit dashboard action and keeps the old row as history.
create table if not exists premium_slot_assignments (
  id             bigserial primary key,
  entitlement_id bigint not null references premium_entitlements(id) on delete cascade,
  user_id        text not null,
  guild_id       text not null,
  status         text not null default 'active' check (status in ('active', 'released')),
  assigned_at    timestamptz not null default now(),
  released_at    timestamptz,
  unique (entitlement_id, guild_id)
);

create unique index if not exists idx_premium_one_active_owner_per_guild
  on premium_slot_assignments(guild_id) where status = 'active';
create index if not exists idx_premium_assignments_user on premium_slot_assignments(user_id, status);
create index if not exists idx_premium_assignments_guild on premium_slot_assignments(guild_id, status);
alter table premium_slot_assignments enable row level security;

-- A Premium granted by hand to a person from the dashboard was saved with the owner of Petto as its holder (`user_id`), so the bot showed it as the owner's: the person had no
-- Premium (no role, no slots) and the owner had it. The person is in its key (`manual:user:<id>`): it is the holder now, and the same for the slots it holds.
update premium_entitlements
   set user_id = substring(provider_subscription_id from '^manual:user:([0-9]+)$'), updated_at = now()
 where provider = 'manual'
   and provider_subscription_id ~ '^manual:user:[0-9]+$'
   and user_id <> substring(provider_subscription_id from '^manual:user:([0-9]+)$');
update premium_slot_assignments a
   set user_id = e.user_id
  from premium_entitlements e
 where a.entitlement_id = e.id
   and e.provider = 'manual'
   and e.provider_subscription_id ~ '^manual:user:[0-9]+$'
   and a.user_id <> e.user_id;

-- Before billing is connected, this table lets a user select the servers they
-- want Premium on without pretending that a payment happened. Requests are
-- harmless and can be removed once Discord entitlements are live.
create table if not exists premium_slot_requests (
  id           bigserial primary key,
  user_id      text not null,
  guild_id     text not null,
  status       text not null default 'pending' check (status in ('pending', 'approved', 'declined', 'canceled')),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (user_id, guild_id)
);

create index if not exists idx_premium_requests_user on premium_slot_requests(user_id, status);
alter table premium_slot_requests enable row level security;

-- ---------------------------------------------------------------------------
-- guilds: per-server configuration
-- ---------------------------------------------------------------------------
create table if not exists guilds (
  guild_id          text primary key,
  prefix            text not null default '!',
  mute_role_id      text,
  language          text not null default 'en',
  bot_nickname      text,
  bot_avatar_url    text,
  bot_banner_url    text,
  bot_description   text,
  setup_channel_id  text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

-- Older databases created before bot_nickname/bot_avatar_url existed.
alter table guilds add column if not exists bot_nickname text;
alter table guilds add column if not exists bot_avatar_url text;
alter table guilds add column if not exists bot_banner_url text;
alter table guilds add column if not exists bot_description text;
-- The Premium display name style of the bot in this server: { fontId, effectId, colors: [decimal, ...] }.
alter table guilds add column if not exists bot_name_style jsonb;
alter table guilds add column if not exists setup_channel_id text;
alter table guilds add column if not exists invites_paused_until timestamptz;
-- The four compliance_* columns are no longer used (see guild_compliance_scores); scripts/purge-compliance-data.js resets them.
alter table guilds add column if not exists compliance_ignored boolean not null default false;
alter table guilds add column if not exists compliance_ignored_by text;
alter table guilds add column if not exists compliance_ignored_at timestamptz;
alter table guilds add column if not exists compliance_ignore_reason text;
-- The language Petto answers in on this server: 'en', 'es' or 'pt-BR' (other values are read as 'en').
alter table guilds add column if not exists language text not null default 'en';
-- Who chose that language: 'auto' (Petto found it when it joined: the locale or the words of the server), 'manual' (`!language`, the dashboard or
-- the buttons of the setup message) or null (a server that was here before this column; its language is never offered for change).
alter table guilds add column if not exists language_source text;

-- The command prefixes of a server; the first one is the main one. The old `prefix` column keeps that first one for older code.
alter table guilds add column if not exists prefixes text[];
-- A server that still uses the default `!` gets `!` and `petto`; a server with a custom prefix keeps exactly that one. Only a missing or
-- empty list is filled, so a list somebody already edited is never touched, and running this again changes nothing.
update guilds
  set prefixes = case when prefix = '!' then array['!', 'petto'] else array[prefix] end
  where prefixes is null or cardinality(prefixes) = 0;
-- Servers created from now on start with the defaults (this does not change the rows that exist).
alter table guilds alter column prefixes set default array['!', 'petto'];

-- Keeps the two columns telling the same: something that still writes only `prefix` (an older dashboard or bot) sets the list to that
-- single prefix, and a row with no list, or whose `prefix` is not the first of its list, is made to agree.
create or replace function guilds_sync_prefixes() returns trigger language plpgsql as $$
begin
  if new.prefixes is null or cardinality(new.prefixes) = 0 then
    new.prefixes := case when new.prefix = '!' then array['!', 'petto'] else array[new.prefix] end;
  elsif tg_op = 'UPDATE' then
    if new.prefix is distinct from old.prefix and new.prefixes is not distinct from old.prefixes then
      new.prefixes := array[new.prefix];
    end if;
  elsif new.prefix is distinct from new.prefixes[1] then
    new.prefixes := array[new.prefix];
  end if;
  return new;
end;
$$;
drop trigger if exists guilds_sync_prefixes on guilds;
create trigger guilds_sync_prefixes before insert or update of prefix, prefixes on guilds
  for each row execute function guilds_sync_prefixes();

-- NO LONGER USED. Petto used to score servers for shop words (guild_compliance_scores, and the compliance_* columns of `guilds`) and alert the team.
-- That was removed: nothing reads or writes this table any more. It is left here so a boot never drops stored data; the owner can empty it with
-- scripts/purge-compliance-data.js (a dry run unless it gets --yes).
create table if not exists guild_compliance_scores (
  guild_id            text primary key references guilds(guild_id) on delete cascade,
  score               integer not null default 0 check (score between 0 and 16),
  confidence          text not null default 'low',
  actionable          boolean not null default false,
  labels              jsonb not null default '[]'::jsonb,
  families            jsonb not null default '[]'::jsonb,
  first_detected_at   timestamptz not null default now(),
  last_detected_at    timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create index if not exists idx_guild_compliance_scores_score on guild_compliance_scores (score desc, last_detected_at desc);
alter table guild_compliance_scores enable row level security;

-- Named sets of roles for /role group give|take <name> <member> — bulk-assign/remove several
-- roles at once instead of listing them out every time.
create table if not exists role_groups (
  guild_id   text not null references guilds(guild_id) on delete cascade,
  name       text not null,
  role_ids   text[] not null default '{}',
  created_at timestamptz not null default now(),
  primary key (guild_id, name)
);
alter table role_groups enable row level security;

-- Roles automatically given to new members on join. `target` lets a row apply to everyone,
-- humans only, or bots only, so one server can have e.g. a human-only "Member" role and a
-- separate bot-only "Bots" role without needing two different features.
create table if not exists join_roles (
  guild_id   text not null references guilds(guild_id) on delete cascade,
  role_id    text not null,
  target     text not null default 'all' check (target in ('all', 'humans', 'bots')),
  created_at timestamptz not null default now(),
  primary key (guild_id, role_id)
);
-- `after_rules`: the role waits until the member accepts the rules of the server (Membership Screening) instead of being given at the join.
alter table join_roles add column if not exists after_rules boolean not null default false;
alter table join_roles enable row level security;

-- Auto-creates a thread off every new message in a configured channel, optionally posting a
-- starter message inside it (same {variable}/{reactreply:} text as welcome/leave/boost).
create table if not exists auto_threads (
  guild_id       text not null references guilds(guild_id) on delete cascade,
  channel_id     text not null,
  name_template  text not null default '{user_name}',
  message_text   text,
  embed_template text,
  archive_minutes integer not null default 60 check (archive_minutes in (60, 1440, 4320, 10080)),
  created_at     timestamptz not null default now(),
  primary key (guild_id, channel_id)
);
alter table auto_threads enable row level security;

-- Sanctions are logged via the 'sanctions' category of the /logs system (log_entries/log_webhooks)
-- instead of a single fixed channel, so this column from an earlier design is no longer used.
alter table guilds drop column if exists mod_log_channel_id;

alter table guilds enable row level security;

-- ---------------------------------------------------------------------------
-- mod_actions: the numbered case log (ban, kick, mute, unmute, unban, warn, ...)
-- ---------------------------------------------------------------------------
create table if not exists mod_actions (
  id            bigserial primary key,
  guild_id      text not null references guilds(guild_id) on delete cascade,
  case_number   integer not null,
  user_id       text not null,
  moderator_id  text not null,
  type          text not null check (type in ('ban', 'unban', 'kick', 'mute', 'unmute', 'tempban', 'tempmute', 'warn', 'softban', 'jail', 'unjail', 'hardban')),
  reason        text,
  created_at    timestamptz not null default now(),
  expires_at    timestamptz,
  active        boolean not null default true,
  unique (guild_id, case_number)
);

-- Who or what applied the case: a moderator, automod, the honeypot, warn escalation, automatic expiry, anti-nuke or a role trigger.
alter table mod_actions add column if not exists source text not null default 'moderator';
-- Links to the proof of a case (screenshots, message links), added by the staff.
alter table mod_actions add column if not exists evidence text[] not null default '{}';

-- `create table if not exists` above is a no-op against an already-migrated database, so the
-- CHECK constraint (added here for tempban/tempmute/softban) needs its own idempotent migration step.
alter table mod_actions drop constraint if exists mod_actions_type_check;
alter table mod_actions add constraint mod_actions_type_check
  check (type in ('ban', 'unban', 'kick', 'mute', 'unmute', 'tempban', 'tempmute', 'warn', 'softban', 'jail', 'unjail', 'hardban'));

-- Lockdown: close the channels, pause the invites and raise the verification while a raid lasts, and put it all back after.
create table if not exists lockdown_config (
  guild_id            text primary key references guilds(guild_id) on delete cascade,
  channel_ids         text[] not null default '{}',
  pause_invites       boolean not null default true,
  raise_verification  boolean not null default false,
  auto_end_minutes    integer not null default 0,
  announce_channel_id text,
  message             text,
  updated_at          timestamptz not null default now()
);
alter table lockdown_config enable row level security;

create table if not exists lockdowns (
  guild_id          text primary key references guilds(guild_id) on delete cascade,
  started_by        text not null,
  reason            text,
  started_at        timestamptz not null default now(),
  ends_at           timestamptz,
  locked            jsonb not null default '[]'::jsonb,
  previous_level    integer,
  invites_paused    boolean not null default false
);
alter table lockdowns enable row level security;

-- Anti scam: hijacked accounts spamming fake giveaways (the MrBeast scam), fake withdrawals and casinos. Nothing is on until a
-- server turns it on, and it starts by only alerting.
create table if not exists scam_config (
  guild_id            text primary key references guilds(guild_id) on delete cascade,
  enabled             boolean not null default false,
  action              text not null default 'alert' check (action in ('alert', 'timeout', 'kick', 'ban')),
  timeout_minutes     integer not null default 120,
  delete_messages     boolean not null default true,
  delete_minutes      integer not null default 15,
  channels_threshold  integer not null default 3,
  window_seconds      integer not null default 30,
  scan_text           boolean not null default true,
  scan_new_accounts   boolean not null default true,
  new_account_hours   integer not null default 72,
  dm_user             boolean not null default true,
  alert_channel_id    text,
  ping_role_id        text,
  exempt_role_ids     text[] not null default '{}',
  exempt_channel_ids  text[] not null default '{}',
  caught              integer not null default 0,
  updated_at          timestamptz not null default now()
);
alter table scam_config enable row level security;

create table if not exists scam_events (
  id          bigserial primary key,
  guild_id    text not null references guilds(guild_id) on delete cascade,
  user_id     text not null,
  user_name   text,
  signal      text not null,
  detail      text,
  channels    integer not null default 1,
  action      text not null default 'alert',
  deleted     integer not null default 0,
  created_at  timestamptz not null default now()
);
create index if not exists idx_scam_events_guild on scam_events(guild_id, created_at desc);
alter table scam_events enable row level security;

-- Filters of Petto's own AutoMod made from templates (links, invites, emojis...). They act after the message is sent and use
-- the same sanctions as the rest of the moderation. Nothing exists until a server adds one.
create table if not exists automod_rules (
  id                bigserial primary key,
  guild_id          text not null references guilds(guild_id) on delete cascade,
  name              text not null,
  template          text not null,
  options           jsonb not null default '{}'::jsonb,
  action            text not null default 'delete' check (action in ('delete', 'warn', 'mute', 'kick')),
  mute_minutes      integer not null default 10,
  exempt_role_ids   text[] not null default '{}',
  exempt_channel_ids text[] not null default '{}',
  enabled           boolean not null default true,
  hits              integer not null default 0,
  created_at        timestamptz not null default now()
);
create index if not exists idx_automod_rules_guild on automod_rules(guild_id);
alter table automod_rules enable row level security;

-- A hard ban only the server owner and the antinuke admins can lift. Anyone else who unbans the user gets the ban put back.
create table if not exists hard_bans (
  guild_id   text not null references guilds(guild_id) on delete cascade,
  user_id    text not null,
  banned_by  text not null,
  reason     text,
  created_at timestamptz not null default now(),
  primary key (guild_id, user_id)
);
alter table hard_bans enable row level security;

-- Forced nicknames: Petto puts this nickname back whenever the member (or anyone) changes it, and again when they rejoin.
create table if not exists forced_nicknames (
  guild_id   text not null references guilds(guild_id) on delete cascade,
  user_id    text not null,
  nickname   text not null check (char_length(nickname) between 1 and 32),
  set_by     text not null,
  created_at timestamptz not null default now(),
  primary key (guild_id, user_id)
);
alter table forced_nicknames enable row level security;

-- Temporary roles: given by !role temp and taken away by the expiry job when the time is up.
create table if not exists temp_roles (
  guild_id   text not null references guilds(guild_id) on delete cascade,
  user_id    text not null,
  role_id    text not null,
  set_by     text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  primary key (guild_id, user_id, role_id)
);
create index if not exists idx_temp_roles_expires on temp_roles(expires_at);
alter table temp_roles enable row level security;

-- Restricted commands: when a command has rows here, only members with one of these roles (or an administrator) can use it.
create table if not exists command_restrictions (
  guild_id   text not null references guilds(guild_id) on delete cascade,
  command    text not null,
  role_id    text not null,
  created_by text,
  created_at timestamptz not null default now(),
  primary key (guild_id, command, role_id)
);
alter table command_restrictions enable row level security;

-- Join passes: a one-time pass that lets one account join without being stopped by the anti-raid checks (new account, no avatar, raid).
create table if not exists join_passes (
  guild_id   text not null references guilds(guild_id) on delete cascade,
  user_id    text not null,
  created_by text not null,
  created_at timestamptz not null default now(),
  primary key (guild_id, user_id)
);
alter table join_passes enable row level security;

-- The roles of !imute (no files or embeds) and !rmute (no reactions or external emojis), made the first time they are used.
alter table guilds add column if not exists image_mute_role_id text;
alter table guilds add column if not exists reaction_mute_role_id text;

create index if not exists idx_mod_actions_guild_user on mod_actions(guild_id, user_id);
create index if not exists idx_mod_actions_guild_created on mod_actions(guild_id, created_at desc);
create index if not exists idx_mod_actions_expires on mod_actions(expires_at) where expires_at is not null and active;

alter table mod_actions enable row level security;

-- Jail: a restricted role plus a channel to talk to staff. Jailing saves the member's roles so they can be
-- restored on release, and the row is written before any role changes so a crash never loses them.
create table if not exists jail_config (
  guild_id         text primary key references guilds(guild_id) on delete cascade,
  jail_role_id     text,
  jail_channel_id  text,
  updated_at       timestamptz not null default now()
);

alter table jail_config enable row level security;

create table if not exists jailed_members (
  guild_id        text not null references guilds(guild_id) on delete cascade,
  user_id         text not null,
  case_number     integer,
  saved_role_ids  text[] not null default '{}',
  jailed_by       text not null,
  reason          text,
  jailed_at       timestamptz not null default now(),
  expires_at      timestamptz,
  primary key (guild_id, user_id)
);

create index if not exists idx_jailed_members_expires on jailed_members(expires_at) where expires_at is not null;

alter table jailed_members enable row level security;

-- Durable per-server case counters. The counter survives case deletion, so deleting
-- the latest case never causes its number to be reused.
create table if not exists guild_case_counters (
  guild_id          text primary key references guilds(guild_id) on delete cascade,
  last_case_number  integer not null default 0 check (last_case_number >= 0)
);

alter table guild_case_counters enable row level security;

-- Atomically allocates the next case number for this guild and inserts the case.
-- The MAX() guard only repairs a missing/stale counter; normal numbering comes
-- from guild_case_counters and therefore never mixes numbers between servers.
-- The old six-argument version is dropped first: a new signature next to it would make every call ambiguous.
drop function if exists create_mod_case(text, text, text, text, text, timestamptz);
create or replace function create_mod_case(
  p_guild_id      text,
  p_user_id       text,
  p_moderator_id  text,
  p_type          text,
  p_reason        text default null,
  p_expires_at    timestamptz default null,
  p_source        text default 'moderator'
) returns mod_actions
language plpgsql
as $$
declare
  v_case_number integer;
  v_row mod_actions;
begin
  perform pg_advisory_xact_lock(hashtext(p_guild_id));

  insert into guild_case_counters (guild_id, last_case_number)
  values (p_guild_id, 0)
  on conflict (guild_id) do nothing;

  update guild_case_counters
     set last_case_number = greatest(
       last_case_number,
       coalesce((select max(case_number) from mod_actions where guild_id = p_guild_id), 0)
     ) + 1
   where guild_id = p_guild_id
   returning last_case_number into v_case_number;

  insert into mod_actions (guild_id, case_number, user_id, moderator_id, type, reason, expires_at, source)
  values (p_guild_id, v_case_number, p_user_id, p_moderator_id, p_type, p_reason, p_expires_at, coalesce(p_source, 'moderator'))
  returning * into v_row;

  return v_row;
end;
$$;

-- ---------------------------------------------------------------------------
-- warns: dedicated warn history (each warn also creates a mod_actions case)
-- ---------------------------------------------------------------------------
create table if not exists warns (
  id            bigserial primary key,
  guild_id      text not null references guilds(guild_id) on delete cascade,
  case_number   integer,
  user_id       text not null,
  moderator_id  text not null,
  reason        text,
  created_at    timestamptz not null default now(),
  active        boolean not null default true
);

create index if not exists idx_warns_guild_user on warns(guild_id, user_id);

alter table warns enable row level security;

-- ---------------------------------------------------------------------------
-- Audit logging system: per-channel webhooks deliver embeds for 8 event
-- categories (messages/members/roles/channels/invites/emojis/voice/server).
-- Ported from the legacy "bli" bot's src/handlers/logs/* + /log command.
-- ---------------------------------------------------------------------------

-- One webhook per (guild, channel) that log entries for that channel post through.
create table if not exists log_webhooks (
  guild_id      text not null references guilds(guild_id) on delete cascade,
  channel_id    text not null,
  webhook_id    text not null,
  webhook_token text not null,
  created_at    timestamptz not null default now(),
  primary key (guild_id, channel_id)
);

alter table log_webhooks enable row level security;

-- Which event categories are routed to which channel, with an optional per-entry color override.
create table if not exists log_entries (
  guild_id   text not null references guilds(guild_id) on delete cascade,
  channel_id text not null,
  event      text not null check (event in ('messages', 'members', 'roles', 'channels', 'invites', 'emojis', 'voice', 'server', 'sanctions', 'verification', 'automod', 'tickets', 'webhooks', 'threads', 'integrations', 'commands', 'forms')),
  color      integer,
  created_at timestamptz not null default now(),
  primary key (guild_id, channel_id, event)
);

-- `create table if not exists` above is a no-op against an already-migrated database, so the
-- CHECK constraint (added here for the 'sanctions'/'verification'/'automod'/'tickets'/'forms' categories) needs its own idempotent migration step.
alter table log_entries drop constraint if exists log_entries_event_check;
alter table log_entries add constraint log_entries_event_check
  check (event in ('messages', 'members', 'roles', 'channels', 'invites', 'emojis', 'voice', 'server', 'sanctions', 'verification', 'automod', 'tickets', 'webhooks', 'threads', 'integrations', 'commands', 'forms', 'forums'));

create index if not exists idx_log_entries_guild_event on log_entries(guild_id, event);

alter table log_entries enable row level security;

-- User or channel IDs excluded from logging (e.g. a bot's own spam channel, a muted troll).
create table if not exists log_ignored (
  guild_id  text not null references guilds(guild_id) on delete cascade,
  target_id text not null,
  primary key (guild_id, target_id)
);

alter table log_ignored enable row level security;

-- ---------------------------------------------------------------------------
-- notes: non-punitive staff annotations on a user (distinct from mod_actions —
-- a note doesn't get a case number and isn't a sanction, just a record for staff).
-- ---------------------------------------------------------------------------
create table if not exists notes (
  id           bigserial primary key,
  guild_id     text not null references guilds(guild_id) on delete cascade,
  user_id      text not null,
  moderator_id text not null,
  note         text not null,
  created_at   timestamptz not null default now()
);

create index if not exists idx_notes_guild_user on notes(guild_id, user_id);

alter table notes enable row level security;

-- ---------------------------------------------------------------------------
-- embed_templates: named, reusable embeds built via /embed (structured fields +
-- an interactive modal panel). `data` mirrors the shape EmbedBuilder expects:
-- { title, description, color, url, thumbnail, image, timestamp, author, footer, fields }.
-- ---------------------------------------------------------------------------
create table if not exists embed_templates (
  id         bigserial primary key,
  guild_id   text not null references guilds(guild_id) on delete cascade,
  name       text not null,
  data       jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (guild_id, name)
);

create index if not exists idx_embed_templates_guild on embed_templates(guild_id);

alter table embed_templates enable row level security;

-- ---------------------------------------------------------------------------
-- image_cards: pictures drawn for a message (welcome, tickets, ...). `data` is the card
-- described in src/utils/cardSchema.js. A message template points at a card by name.
-- card_assets: pictures uploaded for cards (backgrounds and layers), kept as bytes
-- after being decoded and written again, so what is stored is always a clean PNG, JPEG or WebP.
-- ---------------------------------------------------------------------------
create table if not exists image_cards (
  id         bigserial primary key,
  guild_id   text not null references guilds(guild_id) on delete cascade,
  name       text not null,
  data       jsonb not null default '{}'::jsonb,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (guild_id, name)
);

create index if not exists idx_image_cards_guild on image_cards(guild_id);

alter table image_cards enable row level security;

create table if not exists card_assets (
  id         bigserial primary key,
  guild_id   text not null references guilds(guild_id) on delete cascade,
  name       text not null,
  mime       text not null,
  width      integer not null,
  height     integer not null,
  size       integer not null,
  bytes      bytea not null,
  created_by text,
  created_at timestamptz not null default now()
);

create index if not exists idx_card_assets_guild on card_assets(guild_id);

alter table card_assets enable row level security;

-- ---------------------------------------------------------------------------
-- verification_config: Cloudflare Turnstile join-gate settings per guild.
-- Verification tokens themselves are stateless (signed + expiring, see
-- src/utils/verifyToken.js) — nothing about an in-flight verification is stored.
-- ---------------------------------------------------------------------------
create table if not exists verification_config (
  guild_id           text primary key references guilds(guild_id) on delete cascade,
  enabled            boolean not null default false,
  unverified_role_id text,
  verified_role_id   text,
  updated_at         timestamptz not null default now()
);

alter table verification_config enable row level security;

-- One row per redeemed magic-link token (jti = the token's unique id, embedded
-- in its signed payload). Tokens are otherwise stateless — this table exists
-- solely to make a link single-use: redeeming it twice is rejected once its
-- jti shows up here, even though the signature itself would still be valid
-- until the token's own expiry.
create table if not exists verification_redemptions (
  jti         text primary key,
  guild_id    text not null references guilds(guild_id) on delete cascade,
  user_id     text not null,
  redeemed_at timestamptz not null default now()
);

alter table verification_redemptions enable row level security;

-- ---------------------------------------------------------------------------
-- Automod: word filter / anti-spam / anti-raid, all detected locally (regex,
-- in-memory join/message tracking) — no per-message external API calls.
-- ---------------------------------------------------------------------------
create table if not exists automod_config (
  guild_id              text primary key references guilds(guild_id) on delete cascade,
  word_filter_enabled   boolean not null default false,
  word_filter_action    text not null default 'warn' check (word_filter_action in ('warn', 'mute', 'kick', 'delete')),
  banned_words          text[] not null default '{}',
  anti_spam_enabled     boolean not null default false,
  max_mentions          integer not null default 5,
  allowed_invite_codes  text[] not null default '{}',
  anti_raid_enabled     boolean not null default false,
  raid_join_threshold   integer not null default 6,
  raid_window_seconds   integer not null default 10,
  raid_action           text not null default 'alert' check (raid_action in ('alert', 'kick', 'lockdown')),
  -- Roles that bypass the word filter / anti-spam checks above entirely.
  immune_role_ids       text[] not null default '{}',
  -- New-account detection on join.
  anti_alt_enabled      boolean not null default false,
  anti_alt_min_age_days integer not null default 7,
  anti_alt_action       text not null default 'kick' check (anti_alt_action in ('kick', 'flag')),
  updated_at            timestamptz not null default now()
);

-- `create table if not exists` is a no-op against an already-migrated database, so columns
-- added after the first release of this table need their own idempotent migration step.
alter table automod_config add column if not exists word_filter_action text not null default 'warn';
alter table automod_config drop constraint if exists automod_config_word_filter_action_check;
alter table automod_config add constraint automod_config_word_filter_action_check check (word_filter_action in ('warn', 'mute', 'kick', 'delete'));
alter table automod_config add column if not exists immune_role_ids text[] not null default '{}';
alter table automod_config drop constraint if exists automod_config_raid_action_check;
alter table automod_config add constraint automod_config_raid_action_check check (raid_action in ('alert', 'kick', 'lockdown'));
alter table automod_config add column if not exists repeat_threshold integer not null default 3;
alter table automod_config add column if not exists repeat_window_seconds integer not null default 10;
alter table automod_config add column if not exists caps_percent integer not null default 70;
alter table automod_config add column if not exists caps_min_length integer not null default 12;
alter table automod_config add column if not exists max_message_length integer not null default 0;
alter table automod_config add column if not exists max_lines integer not null default 0;
alter table automod_config add column if not exists exempt_channel_ids text[] not null default '{}';
alter table automod_config add column if not exists spam_repeat boolean not null default true;
-- Domains the "All links" filter lets through (normalized by utils/linkDomains.js, at most 50).
alter table automod_config add column if not exists allowed_link_domains text[] not null default '{}';
alter table automod_config add column if not exists spam_mentions boolean not null default true;
alter table automod_config add column if not exists spam_invites boolean not null default true;
alter table automod_config add column if not exists spam_caps boolean not null default true;
-- Strikes: after this many automod hits in the window the member is muted (0 keeps it off).
alter table automod_config add column if not exists strike_limit integer not null default 0;
alter table automod_config add column if not exists strike_window_minutes integer not null default 10;
alter table automod_config add column if not exists strike_mute_minutes integer not null default 10;
alter table automod_config add column if not exists anti_alt_enabled boolean not null default false;
alter table automod_config add column if not exists anti_alt_min_age_days integer not null default 7;
alter table automod_config add column if not exists anti_alt_action text not null default 'kick';
alter table automod_config drop constraint if exists automod_config_anti_alt_action_check;
alter table automod_config add constraint automod_config_anti_alt_action_check check (anti_alt_action in ('kick', 'flag'));
-- Anti-raid: accounts that join with the default avatar (no profile picture).
alter table automod_config add column if not exists no_avatar_enabled boolean not null default false;
alter table automod_config add column if not exists no_avatar_action text not null default 'kick';
alter table automod_config drop constraint if exists automod_config_no_avatar_action_check;
alter table automod_config add constraint automod_config_no_avatar_action_check check (no_avatar_action in ('kick', 'flag'));

alter table automod_config enable row level security;

-- Channels where ANY message is treated as a violation (e.g. an announcements-only
-- channel) — independent of the word filter / anti-spam toggles above.
create table if not exists automod_silent_channels (
  guild_id   text not null references guilds(guild_id) on delete cascade,
  channel_id text not null,
  action     text not null default 'warn' check (action in ('warn', 'mute', 'kick')),
  created_at timestamptz not null default now(),
  primary key (guild_id, channel_id)
);

alter table automod_silent_channels enable row level security;

-- Links Google Safe Browsing flagged in explicit !am link checks, kept so they are not asked twice. Ordinary
-- messages query this table/cache and never call an external reputation service.
create table if not exists malicious_links (
  normalized_url       text primary key,
  hostname             text not null,
  threat_types         text[] not null default '{}',
  source               text not null default 'public_threat_feeds',
  reported_by          text,
  first_seen_guild_id  text,
  first_seen_channel_id text,
  first_seen_at        timestamptz not null default now(),
  last_checked_at      timestamptz not null default now(),
  dev_alerted_at       timestamptz
);

create index if not exists malicious_links_hostname_idx on malicious_links (hostname);
alter table malicious_links enable row level security;

-- Honeypot bait channels. A message in one of these channels is treated as a
-- security violation and the configured punishment is applied automatically.
create table if not exists honeypots (
  guild_id       text not null references guilds(guild_id) on delete cascade,
  channel_id     text not null,
  punishment     text not null default 'softban' check (punishment in ('ban', 'softban', 'kick')),
  panel_message_id text,
  -- Number of unique members whose first Honeypot message was claimed.
  caught_count   integer not null default 0 check (caught_count >= 0),
  -- Legacy message-hit counter retained for existing databases and tooling.
  trigger_count  integer not null default 0 check (trigger_count >= 0),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  primary key (guild_id, channel_id)
);

alter table honeypots add column if not exists caught_count integer not null default 0;

alter table honeypots enable row level security;

-- One durable claim per member and Honeypot. This prevents a burst of messages
-- from creating repeated sanctions, even across concurrent workers/restarts.
create table if not exists honeypot_user_triggers (
  guild_id   text not null,
  channel_id text not null,
  user_id    text not null,
  message_id text,
  punishment text not null check (punishment in ('ban', 'softban', 'kick')),
  created_at timestamptz not null default now(),
  primary key (guild_id, channel_id, user_id),
  foreign key (guild_id, channel_id)
    references honeypots(guild_id, channel_id) on delete cascade
);

create index if not exists idx_honeypot_user_triggers_guild
  on honeypot_user_triggers(guild_id, created_at desc);

alter table honeypot_user_triggers enable row level security;

create or replace function claim_honeypot_user(
  p_guild_id text,
  p_channel_id text,
  p_user_id text,
  p_message_id text,
  p_punishment text
) returns boolean
language plpgsql
as $$
begin
  insert into honeypot_user_triggers (guild_id, channel_id, user_id, message_id, punishment)
    values (p_guild_id, p_channel_id, p_user_id, p_message_id, p_punishment)
    on conflict (guild_id, channel_id, user_id) do nothing;

  if not found then
    return false;
  end if;

  update honeypots
    set caught_count = caught_count + 1,
        updated_at = now()
    where guild_id = p_guild_id and channel_id = p_channel_id;

  return true;
end;
$$;

-- Keep the counter atomic when multiple spam messages arrive at once.
create or replace function increment_honeypot_trigger(
  p_guild_id text,
  p_channel_id text
) returns honeypots
language plpgsql
as $$
declare
  v_row honeypots;
begin
  update honeypots
    set trigger_count = trigger_count + 1,
        updated_at = now()
    where guild_id = p_guild_id and channel_id = p_channel_id
    returning * into v_row;

  return v_row;
end;
$$;

-- ---------------------------------------------------------------------------
-- Anti-nuke: detects a single executor (compromised staff account or malicious
-- bot) performing a burst of destructive actions (bans, channel deletes, role
-- deletes) and responds automatically — quarantine (strip roles) for a human,
-- ban for a bot. The guild owner and any whitelisted id are never auto-actioned.
-- ---------------------------------------------------------------------------
create table if not exists antinuke_config (
  guild_id         text primary key references guilds(guild_id) on delete cascade,
  enabled          boolean not null default false,
  action_threshold integer not null default 5,
  window_seconds   integer not null default 10,
  whitelist_ids    text[] not null default '{}',
  updated_at       timestamptz not null default now()
);

alter table antinuke_config enable row level security;
alter table antinuke_config add column if not exists whitelist_role_ids text[] not null default '{}';
alter table antinuke_config add column if not exists alert_channel_id text;
-- Trusted admins (the owner's: they can change the anti-nuke and are never touched), "owner only" for changing it, the DM to
-- the owner when a protection acts, and panic mode (a lockdown that starts by itself when several protections act or a raid
-- starts, and ends by itself). Panic mode starts off; the DM starts on (it only happens when a protection the server turned on acts).
alter table antinuke_config add column if not exists admin_ids text[] not null default '{}';
alter table antinuke_config add column if not exists owner_only boolean not null default false;
alter table antinuke_config add column if not exists dm_owner boolean not null default true;
alter table antinuke_config add column if not exists panic_enabled boolean not null default false;
alter table antinuke_config add column if not exists panic_threshold integer not null default 2;
alter table antinuke_config add column if not exists panic_window_minutes integer not null default 10;
alter table antinuke_config add column if not exists panic_lockdown_minutes integer not null default 30;
alter table antinuke_config add column if not exists panic_on_raid boolean not null default true;

-- One row per protection the server tuned. A protection without a row keeps the older behavior (the single switch above
-- for the protections that existed, off for the new ones), so nothing starts protecting or punishing by surprise.
create table if not exists antinuke_rules (
  guild_id           text not null references guilds(guild_id) on delete cascade,
  rule               text not null,
  enabled            boolean not null default false,
  threshold          integer not null default 3,
  window_seconds     integer not null default 10,
  action             text not null default 'quarantine' check (action in ('alert', 'quarantine', 'kick', 'ban')),
  alert_channel_id   text,
  whitelist_ids      text[] not null default '{}',
  whitelist_role_ids text[] not null default '{}',
  updated_at         timestamptz not null default now(),
  primary key (guild_id, rule)
);
alter table antinuke_rules enable row level security;

-- Every time a protection acted, with what can be put back (deleted channels and roles, lifted bans, the roles taken away).
create table if not exists antinuke_events (
  id             bigserial primary key,
  guild_id       text not null references guilds(guild_id) on delete cascade,
  rule           text not null,
  executor_id    text not null,
  executor_name  text,
  action_count   integer not null default 0,
  action         text not null default 'alert',
  detail         text,
  restorable     jsonb not null default '[]'::jsonb,
  previous_roles text[] not null default '{}',
  restored_at    timestamptz,
  created_at     timestamptz not null default now()
);
create index if not exists idx_antinuke_events_guild on antinuke_events(guild_id, created_at desc);
alter table antinuke_events enable row level security;

-- Server configuration snapshots. The JSON is deliberately limited to Discord
-- configuration and never contains bot credentials, access tokens, or message content.
create table if not exists guild_backups (
  id             bigserial primary key,
  guild_id       text not null references guilds(guild_id) on delete cascade,
  backup_number  bigint,
  created_by     text not null,
  label          text not null default 'Manual backup',
  source         text not null default 'manual' check (source in ('manual', 'scheduled')),
  snapshot      jsonb not null,
  created_at    timestamptz not null default now()
);

-- `id` is an internal database key. `backup_number` is the number shown to
-- server staff and must start at 1 independently inside each guild.
alter table guild_backups add column if not exists backup_number bigint;
alter table guild_backups add column if not exists source text not null default 'manual';
alter table guild_backups drop constraint if exists guild_backups_source_check;
alter table guild_backups add constraint guild_backups_source_check check (source in ('manual', 'scheduled'));

with numbered as (
  select backups.id,
    coalesce(existing.max_number, 0)
      + row_number() over (partition by backups.guild_id order by backups.created_at asc, backups.id asc) as number
  from guild_backups as backups
  left join (
    select guild_id, max(backup_number) as max_number
    from guild_backups
    group by guild_id
  ) as existing on existing.guild_id = backups.guild_id
  where backups.backup_number is null
)
update guild_backups as backups
set backup_number = numbered.number
from numbered
where backups.id = numbered.id;

alter table guild_backups alter column backup_number set not null;
create unique index if not exists idx_guild_backups_guild_number on guild_backups(guild_id, backup_number);
create index if not exists idx_guild_backups_guild_created on guild_backups(guild_id, created_at desc);
alter table guild_backups enable row level security;

-- Allocate the visible number atomically per guild.
create or replace function create_guild_backup(
  p_guild_id text,
  p_created_by text,
  p_label text,
  p_source text,
  p_snapshot jsonb
) returns guild_backups
language plpgsql
as $$
declare
  v_row guild_backups;
  v_number bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_guild_id, 0));
  select coalesce(max(backup_number), 0) + 1 into v_number
  from guild_backups
  where guild_id = p_guild_id;

  insert into guild_backups (guild_id, backup_number, created_by, label, source, snapshot)
  values (p_guild_id, v_number, p_created_by, coalesce(nullif(p_label, ''), case when p_source = 'scheduled' then 'Scheduled backup' else 'Manual backup' end), p_source, p_snapshot)
  returning * into v_row;

  return v_row;
end;
$$;

create table if not exists guild_backup_audit (
  id             bigserial primary key,
  guild_id       text not null references guilds(guild_id) on delete cascade,
  actor_id       text not null,
  action         text not null,
  backup_number  bigint,
  metadata       jsonb not null default '{}'::jsonb,
  created_at     timestamptz not null default now()
);

create index if not exists idx_guild_backup_audit_guild_created on guild_backup_audit(guild_id, created_at desc);
alter table guild_backup_audit enable row level security;

-- ---------------------------------------------------------------------------
-- warn_escalation_rules: "at warning #N, do X automatically" — checked against
-- the user's live active-warn count every time a warn is added (manual or automod).
-- ---------------------------------------------------------------------------
create table if not exists warn_escalation_rules (
  guild_id    text not null references guilds(guild_id) on delete cascade,
  warn_count  integer not null check (warn_count > 0),
  action      text not null check (action in ('mute', 'tempmute', 'kick', 'ban')),
  duration_ms bigint,
  primary key (guild_id, warn_count)
);

-- Jail was added as an escalation action after the first release.
alter table warn_escalation_rules drop constraint if exists warn_escalation_rules_action_check;
alter table warn_escalation_rules add constraint warn_escalation_rules_action_check check (action in ('mute', 'tempmute', 'kick', 'ban', 'jail'));

alter table warn_escalation_rules enable row level security;

-- ---------------------------------------------------------------------------
-- role_triggers: "a member who is given this role (or holds it when they finish Discord's onboarding) gets this action".
-- At most 25 per server (checked by the command). `on_event`: role_added, onboarding or either.
-- ---------------------------------------------------------------------------
create table if not exists role_triggers (
  guild_id    text not null references guilds(guild_id) on delete cascade,
  role_id     text not null,
  action      text not null check (action in ('warn', 'mute', 'jail', 'kick', 'ban', 'remove_role')),
  duration_ms bigint,
  reason      text,
  on_event    text not null default 'role_added' check (on_event in ('role_added', 'onboarding', 'either')),
  created_at  timestamptz not null default now(),
  primary key (guild_id, role_id)
);

alter table role_triggers enable row level security;

-- The circuit breaker of the role triggers of one server: how many actions may fire in a minute before its rules pause. No row means the default for the size of the
-- server (utils/roleTriggers.js `defaultLimit`). Set with `/protect roletrigger limit` or from the dashboard.
create table if not exists role_trigger_settings (
  guild_id    text primary key references guilds(guild_id) on delete cascade,
  max_actions integer not null check (max_actions between 1 and 500),
  updated_at  timestamptz not null default now()
);

alter table role_trigger_settings enable row level security;

-- role_quotas: "a member who holds this role must send at least `min_messages` messages in each period of `period_days` days; after `max_strikes` periods
-- in a row below it, the role is taken away". Only a number per member and period is kept (never what was said), and only for members who hold a role with a
-- quota; the row of a member is deleted when they lose the role. Set with `!rolequota` or from the dashboard; the job at jobs/roleQuotaJob.js closes each period.
create table if not exists role_quotas (
  guild_id          text not null references guilds(guild_id) on delete cascade,
  role_id           text not null,
  period_days       integer not null default 7 check (period_days between 1 and 90),
  min_messages      integer not null check (min_messages between 1 and 100000),
  max_strikes       integer not null default 3 check (max_strikes between 1 and 20),
  notify_dm         boolean not null default true,
  report_channel_id text,
  period_started_at timestamptz not null default now(),
  last_run_at       timestamptz,
  last_met          integer,
  last_missed       integer,
  last_removed      integer,
  created_at        timestamptz not null default now(),
  primary key (guild_id, role_id)
);

-- Where the messages count and the reminder before a period ends. `channel_mode` 'all' counts every channel Petto can see, 'only' counts only `channel_ids`, 'except' counts
-- every channel but `channel_ids` (a channel id may also be a category, or the channel of a thread). `remind_hours` 0 is no reminder; otherwise members who are below the
-- quota are told that many hours before the period ends, once (`reminded_period` is the period that was already reminded).
alter table role_quotas add column if not exists channel_mode text not null default 'all' check (channel_mode in ('all', 'only', 'except'));
alter table role_quotas add column if not exists channel_ids text[] not null default '{}';
alter table role_quotas add column if not exists remind_hours integer not null default 0 check (remind_hours between 0 and 72);
alter table role_quotas add column if not exists reminded_period timestamptz;

alter table role_quotas enable row level security;

-- The count of each member who holds a role with a quota: the messages of the period that is running, the periods in a row below the quota, since when they
-- hold the role (null: from before Petto looked; a member who got the role during the period is not judged for it) and until when they are excused.
create table if not exists role_quota_members (
  guild_id      text not null,
  role_id       text not null,
  user_id       text not null,
  messages      integer not null default 0,
  strikes       integer not null default 0,
  since         timestamptz,
  excused_until timestamptz,
  last_result   text check (last_result in ('met', 'missed', 'excused', 'new')),
  primary key (guild_id, role_id, user_id),
  foreign key (guild_id, role_id) references role_quotas(guild_id, role_id) on delete cascade
);

alter table role_quota_members enable row level security;

-- ---------------------------------------------------------------------------
-- report_config: destination channel for member-submitted reports (both the
-- /report slash command and the "Report Message" context-menu command).
-- ---------------------------------------------------------------------------
create table if not exists report_config (
  guild_id                     text primary key references guilds(guild_id) on delete cascade,
  channel_id                   text,
  enabled                      boolean not null default false,
  anonymous_reporting_enabled  boolean not null default false,
  urgent_role_id               text,
  updated_at                   timestamptz not null default now()
);

alter table report_config add column if not exists anonymous_reporting_enabled boolean not null default false;
alter table report_config add column if not exists urgent_role_id text;

alter table report_config enable row level security;

-- Report system settings added after the first release.
alter table report_config add column if not exists ping_role_id text;
alter table report_config add column if not exists cooldown_seconds integer not null default 60;
alter table report_config add column if not exists daily_limit integer not null default 10;
alter table report_config add column if not exists require_reason boolean not null default false;
alter table report_config add column if not exists notify_reporter boolean not null default true;
alter table report_config add column if not exists auto_thread boolean not null default false;
alter table report_config drop constraint if exists report_config_cooldown_check;
alter table report_config add constraint report_config_cooldown_check check (cooldown_seconds between 0 and 86400);
alter table report_config drop constraint if exists report_config_daily_limit_check;
alter table report_config add constraint report_config_daily_limit_check check (daily_limit between 0 and 100);

-- Members who may not submit reports (abuse of the report channel).
create table if not exists report_blocked_users (
  guild_id    text not null references guilds(guild_id) on delete cascade,
  user_id     text not null,
  blocked_by  text not null,
  reason      text,
  created_at  timestamptz not null default now(),
  primary key (guild_id, user_id)
);

alter table report_blocked_users enable row level security;

-- Every submitted report, numbered per server like moderation cases. The card in the report channel is
-- rebuilt from this row whenever staff claim, resolve or dismiss it.
create table if not exists guild_report_counters (
  guild_id            text primary key references guilds(guild_id) on delete cascade,
  last_report_number  integer not null default 0 check (last_report_number >= 0)
);

alter table guild_report_counters enable row level security;

create table if not exists reports (
  id                 bigserial primary key,
  guild_id           text not null references guilds(guild_id) on delete cascade,
  report_number      integer not null,
  reporter_id        text not null,
  reported_user_id   text not null,
  category           text not null default 'other',
  reason             text,
  source_channel_id  text,
  message_link       text,
  message_content    text,
  image_urls         text[] not null default '{}',
  anonymous          boolean not null default false,
  urgent             boolean not null default false,
  status             text not null default 'open' check (status in ('open', 'claimed', 'resolved', 'dismissed')),
  handled_by         text,
  handled_at         timestamptz,
  report_channel_id  text,
  report_message_id  text,
  created_at         timestamptz not null default now(),
  unique (guild_id, report_number)
);

create index if not exists idx_reports_guild_status on reports(guild_id, status, report_number desc);
create index if not exists idx_reports_guild_reporter on reports(guild_id, reporter_id, created_at desc);
create index if not exists idx_reports_guild_reported on reports(guild_id, reported_user_id);

alter table reports enable row level security;

-- The discussion thread of a report, why staff closed it, and whether the reporter was invited to the thread.
alter table reports add column if not exists thread_id text;
alter table reports add column if not exists resolution_note text;
alter table reports add column if not exists reporter_invited_at timestamptz;
alter table report_config add column if not exists notify_on_claim boolean not null default false;
-- Who reopened a closed report, and why.
alter table reports add column if not exists reopened_by text;
alter table reports add column if not exists reopen_note text;

-- Allocates the next report number for the server and inserts the report in one step. The advisory lock keeps
-- two simultaneous reports from receiving the same number, the same pattern create_mod_case() uses.
create or replace function create_report(
  p_guild_id          text,
  p_reporter_id       text,
  p_reported_user_id  text,
  p_category          text,
  p_reason            text,
  p_source_channel_id text,
  p_message_link      text,
  p_message_content   text,
  p_image_urls        text[],
  p_anonymous         boolean,
  p_urgent            boolean
) returns reports
language plpgsql
as $$
declare
  v_number integer;
  v_row reports;
begin
  perform pg_advisory_xact_lock(hashtext('report:' || p_guild_id));

  insert into guild_report_counters (guild_id, last_report_number)
  values (p_guild_id, 0)
  on conflict (guild_id) do nothing;

  update guild_report_counters
     set last_report_number = greatest(
       last_report_number,
       coalesce((select max(report_number) from reports where guild_id = p_guild_id), 0)
     ) + 1
   where guild_id = p_guild_id
   returning last_report_number into v_number;

  insert into reports (guild_id, report_number, reporter_id, reported_user_id, category, reason, source_channel_id, message_link, message_content, image_urls, anonymous, urgent)
  values (p_guild_id, v_number, p_reporter_id, p_reported_user_id, p_category, p_reason, p_source_channel_id, p_message_link, p_message_content, coalesce(p_image_urls, '{}'), p_anonymous, p_urgent)
  returning * into v_row;

  return v_row;
end;
$$;


-- ---------------------------------------------------------------------------
-- Ticket system: panels (the message members click), categories (a panel's
-- buttons/options, each with its own support roles + parent channel category +
-- optional /embed welcome message), and tickets (one row per opened ticket,
-- guild-wide sequential numbering via create_ticket(), same advisory-lock
-- pattern as create_mod_case()). Panel/category embeds can point at a saved
-- embed_templates row by name, so /embed and /ticket share the same content.
-- ---------------------------------------------------------------------------
create table if not exists ticket_panels (
  id             bigserial primary key,
  guild_id       text not null references guilds(guild_id) on delete cascade,
  channel_id     text not null,
  message_id     text,
  title          text,
  description    text,
  embed_template text,
  style          text not null default 'button' check (style in ('button', 'select')),
  created_at     timestamptz not null default now()
);
alter table ticket_panels add column if not exists color integer;
alter table ticket_panels add column if not exists image_url text;
alter table ticket_panels add column if not exists footer text;
alter table ticket_panels add column if not exists placeholder text;

create index if not exists idx_ticket_panels_guild on ticket_panels(guild_id);

alter table ticket_panels enable row level security;

-- Reusable ticket intake forms. A Discord modal holds up to five parts; the field schema is kept as JSONB so the form can evolve without
-- another table or column. Each field is { id, type, label, required, ... }: type is short_text or long_text (placeholder), select (options, max),
-- radio (options), checkboxes (options, max), check, file (accept "images" or "any", max 1-5), user, role or channel (max), or display (content).
-- A field with no other key is a text question exactly as forms have always stored it (see src/utils/ticketFormFields.js).
create table if not exists ticket_forms (
  id                 bigserial primary key,
  guild_id           text not null references guilds(guild_id) on delete cascade,
  name               text not null,
  title              text not null default 'Ticket details',
  fields             jsonb not null default '[]'::jsonb,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (guild_id, name)
);

create index if not exists idx_ticket_forms_guild on ticket_forms(guild_id);

alter table ticket_forms enable row level security;

create table if not exists ticket_categories (
  id                     bigserial primary key,
  guild_id               text not null references guilds(guild_id) on delete cascade,
  panel_id               bigint references ticket_panels(id) on delete set null,
  key                    text not null,
  label                  text not null,
  emoji                  text,
  button_style           text not null default 'primary' check (button_style in ('primary', 'secondary', 'success', 'danger')),
  description            text,
  parent_channel_id      text,
  support_role_ids       text[] not null default '{}',
  ping_role_ids          text[] not null default '{}',
  welcome_embed_template text,
  naming_pattern         text not null default 'ticket-{number}',
  max_open_per_user      integer not null default 1,
  form_id                bigint references ticket_forms(id) on delete set null,
  required_role_ids      text[] not null default '{}',
  created_at             timestamptz not null default now(),
  unique (guild_id, key)
);

create index if not exists idx_ticket_categories_guild on ticket_categories(guild_id);
create index if not exists idx_ticket_categories_panel on ticket_categories(panel_id);

alter table ticket_categories enable row level security;

alter table ticket_categories add column if not exists form_id bigint references ticket_forms(id) on delete set null;
alter table ticket_categories add column if not exists required_role_ids text[] not null default '{}';

create table if not exists tickets (
  id            bigserial primary key,
  guild_id      text not null references guilds(guild_id) on delete cascade,
  ticket_number integer not null,
  category_id   bigint not null references ticket_categories(id) on delete cascade,
  channel_id    text,
  opener_id     text not null,
  claimed_by    text,
  status        text not null default 'open' check (status in ('open', 'closed')),
  close_reason  text,
  closed_by     text,
  created_at    timestamptz not null default now(),
  closed_at     timestamptz,
  form_id       bigint references ticket_forms(id) on delete set null,
  form_answers  jsonb not null default '{}'::jsonb,
  -- Full rendered transcript HTML (see utils/ticketTranscript.js), persisted so the web transcript
  -- viewer can serve it even after the ticket channel itself has been deleted.
  transcript_html text,
  unique (guild_id, ticket_number)
);

create index if not exists idx_tickets_guild_status on tickets(guild_id, status);
create index if not exists idx_tickets_channel on tickets(channel_id);
create index if not exists idx_tickets_guild_opener on tickets(guild_id, opener_id);

-- `create table if not exists` above is a no-op against an already-migrated database.
alter table tickets add column if not exists transcript_html text;
alter table tickets add column if not exists staff_message_count integer not null default 0;
alter table tickets add column if not exists last_activity_at timestamptz not null default now();
alter table tickets add column if not exists form_id bigint references ticket_forms(id) on delete set null;
alter table tickets add column if not exists form_answers jsonb not null default '{}'::jsonb;

alter table tickets enable row level security;

-- Staff extras: the priority of a ticket, internal notes, and a plain welcome text per category (no saved embed needed).
alter table tickets add column if not exists priority text not null default 'normal' check (priority in ('low', 'normal', 'high', 'urgent'));
alter table ticket_categories add column if not exists welcome_message text;

create table if not exists ticket_notes (
  id         bigserial primary key,
  guild_id   text not null references guilds(guild_id) on delete cascade,
  ticket_id  bigint not null references tickets(id) on delete cascade,
  author_id  text not null,
  note       text not null,
  created_at timestamptz not null default now()
);
create index if not exists idx_ticket_notes_ticket on ticket_notes(ticket_id);
alter table ticket_notes enable row level security;

-- Guild-wide ticket behavior (one row per guild), separate from per-category config in
-- ticket_categories: claim rules, close rules, autoclose, and post-close ratings.
create table if not exists ticket_settings (
  guild_id                      text primary key references guilds(guild_id) on delete cascade,
  claim_mode                    text not null default 'shared' check (claim_mode in ('shared', 'exclusive')),
  ping_on_claim                 boolean not null default false,
  roles_to_add_on_claim         text[] not null default '{}',
  close_requires_support_role   boolean not null default false,
  close_requires_reason         boolean not null default false,
  hide_closing_user             boolean not null default false,
  dm_user_on_close              boolean not null default true,
  default_close_reason          text,
  log_staff_message_counts      boolean not null default false,
  autoclose_leave               boolean not null default false,
  autoclose_inactivity_enabled  boolean not null default false,
  autoclose_inactivity_hours    integer not null default 168,
  rating_enabled                boolean not null default false,
  rating_mode                   text not null default 'rating_only' check (rating_mode in ('rating_only', 'rating_comment')),
  rating_log_channel_id         text,
  opened_log_channel_id         text,
  closed_log_channel_id         text,
  blocked_role_ids              text[] not null default '{}',
  global_limit                  integer not null default 0,
  hours_enabled                 boolean not null default false,
  hours_timezone                text not null default 'America/Bogota',
  hours_start                   text not null default '09:00',
  hours_end                     text not null default '21:00',
  hours_days                    integer[] not null default '{1,2,3,4,5}',
  hours_block                   boolean not null default false,
  hours_message                 text,
  updated_at                    timestamptz not null default now()
);
alter table ticket_settings add column if not exists global_limit integer not null default 0;
alter table ticket_settings add column if not exists hours_enabled boolean not null default false;
alter table ticket_settings add column if not exists hours_timezone text not null default 'America/Bogota';
alter table ticket_settings add column if not exists hours_start text not null default '09:00';
alter table ticket_settings add column if not exists hours_end text not null default '21:00';
alter table ticket_settings add column if not exists hours_days integer[] not null default '{1,2,3,4,5}';
alter table ticket_settings add column if not exists hours_block boolean not null default false;
alter table ticket_settings add column if not exists hours_message text;
alter table ticket_settings add column if not exists unclaimed_reminder_minutes integer not null default 0;
alter table tickets add column if not exists reminded_at timestamptz;
alter table ticket_settings add column if not exists auto_delete_closed_hours integer not null default 0;
alter table ticket_settings add column if not exists transcript_channel_id text;
alter table ticket_settings add column if not exists transcript_mode text not null default 'auto';

-- Quick replies of the staff of tickets: a text saved with a name, sent in a ticket with one command.
create table if not exists ticket_replies (
  guild_id   text not null references guilds(guild_id) on delete cascade,
  name       text not null,
  content    text not null,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (guild_id, name)
);

create index if not exists idx_ticket_settings_autoclose_enabled
  on ticket_settings(guild_id) where autoclose_inactivity_enabled;

alter table ticket_settings enable row level security;

-- Per-server ticket access blacklist, separate from the existing blocked-role
-- shortcut in ticket_settings so staff can block individual users as well.
create table if not exists ticket_blacklist (
  id          bigserial primary key,
  guild_id    text not null references guilds(guild_id) on delete cascade,
  target_type text not null check (target_type in ('user', 'role')),
  target_id   text not null,
  reason      text,
  created_at  timestamptz not null default now(),
  unique (guild_id, target_type, target_id)
);

create index if not exists idx_ticket_blacklist_guild on ticket_blacklist(guild_id);

alter table ticket_blacklist enable row level security;

create table if not exists ticket_ratings (
  id         bigserial primary key,
  guild_id   text not null references guilds(guild_id) on delete cascade,
  ticket_id  bigint not null references tickets(id) on delete cascade,
  user_id    text not null,
  rating     integer not null check (rating between 1 and 5),
  comment    text,
  created_at timestamptz not null default now(),
  unique (ticket_id)
);

create index if not exists idx_ticket_ratings_guild on ticket_ratings(guild_id);

alter table ticket_ratings enable row level security;

-- ---------------------------------------------------------------------------
-- member_events_config: welcome / leave / boost announcement messages.
-- Ported from "bli" (WelcomeSettings) and "urubot" (bienvenidas.js), ideas from
-- both merged: each trigger can use plain text (variables resolved via
-- utils/embedVariables.js, same engine /embed uses) or point at a saved
-- /embed template by name, same integration pattern as ticket categories.
--
-- Boost fires per Discord's own MessageType.GuildBoost system message (one per
-- individual boost, not just "started boosting" — a member can apply more than
-- one boost, and this catches every one of them, not just the first), matching
-- urubot's approach; boost_level_* fires separately on GuildBoostTier1/2/3
-- (the server reaching a new boost tier), an occasional, more notable event.
-- ---------------------------------------------------------------------------
create table if not exists member_events_config (
  guild_id                   text primary key references guilds(guild_id) on delete cascade,
  welcome_channel_id         text,
  welcome_message            text,
  welcome_embed_template     text,
  leave_channel_id           text,
  leave_message              text,
  leave_embed_template       text,
  boost_channel_id           text,
  boost_message              text,
  boost_embed_template       text,
  boost_level_message        text,
  boost_level_embed_template text,
  updated_at                 timestamptz not null default now()
);

alter table member_events_config enable row level security;

-- member_event_variants: more messages for the welcome, the goodbye and the boost announcement. The one in member_events_config is the first; these are the others, and each time
-- the event happens Petto picks one of them at random (never the same twice in a row). At most 24 here (25 with the first); the dashboard and the commands keep to that.
create table if not exists member_event_variants (
  id             bigserial primary key,
  guild_id       text not null references guilds(guild_id) on delete cascade,
  kind           text not null check (kind in ('welcome', 'leave', 'boost')),
  position       integer not null default 0,
  message        text check (message is null or char_length(message) <= 4000),
  embed_template text check (embed_template is null or char_length(embed_template) <= 100),
  created_at     timestamptz not null default now(),
  check (message is not null or embed_template is not null)
);
create index if not exists idx_member_event_variants_guild on member_event_variants(guild_id, kind, position, id);
alter table member_event_variants enable row level security;

-- aged_roles: "after N days in the server, give this role" (and take another one away). Looked at about every hour (jobs/agedRolesJob.js).
create table if not exists aged_roles (
  id             bigserial primary key,
  guild_id       text not null references guilds(guild_id) on delete cascade,
  role_id        text not null,
  days           integer not null check (days between 1 and 3650),
  remove_role_id text,
  target         text not null default 'humans' check (target in ('humans', 'all', 'bots')),
  enabled        boolean not null default true,
  created_at     timestamptz not null default now(),
  unique (guild_id, role_id, days)
);
create index if not exists idx_aged_roles_guild on aged_roles(guild_id);
alter table aged_roles enable row level security;

-- ---------------------------------------------------------------------------
-- bump_reminders: reminds the server to /bump again (DISBOARD) after the
-- cooldown, with an optional thank-you message, channel autolock between
-- bumps, and autoclean of chatter in the bump channel. Ported from "bli".
-- ---------------------------------------------------------------------------
create table if not exists bump_reminders (
  guild_id      text primary key references guilds(guild_id) on delete cascade,
  channel_id    text,
  message       text not null default 'It''s time to **/bump** the server!',
  thankyou      text not null default '{user.mention} successfully bumped! Bump again {nextBump}.',
  pingable      boolean not null default false,
  autolock      boolean not null default false,
  autoclean     boolean not null default false,
  next_bump_at  timestamptz,
  last_bumper_id text,
  updated_at    timestamptz not null default now()
);

create index if not exists idx_bump_reminders_due
  on bump_reminders(next_bump_at) where channel_id is not null and next_bump_at is not null;

alter table bump_reminders enable row level security;

-- Atomically allocates the next guild-wide ticket number, same advisory-lock
-- technique as create_mod_case() (different lock key so the two features never
-- contend with each other), and inserts the ticket row without a channel_id yet
-- — the caller creates the Discord channel next, then fills channel_id in.
create or replace function create_ticket(
  p_guild_id     text,
  p_category_id  bigint,
  p_opener_id    text
) returns tickets
language plpgsql
as $$
declare
  v_number integer;
  v_row tickets;
begin
  perform pg_advisory_xact_lock(hashtext(p_guild_id || ':ticket'));

  select coalesce(max(ticket_number), 0) + 1
    into v_number
    from tickets
    where guild_id = p_guild_id;

  insert into tickets (guild_id, ticket_number, category_id, opener_id)
  values (p_guild_id, v_number, p_category_id, p_opener_id)
  returning * into v_row;

  return v_row;
end;
$$;

-- ---------------------------------------------------------------------------
-- Booster roles: a custom, self-colored role each server booster can create for
-- themselves (color/name/icon, optionally shared with other members) — ported
-- from "bli"'s boosterrole.js/BoosterRole/BoosterRoleConfig, with one addition
-- the user asked for: admins can directly create/edit/remove ANY member's
-- booster role too (bli only ever let the booster themselves touch it).
-- ---------------------------------------------------------------------------
create table if not exists booster_roles (
  id                 bigserial primary key,
  guild_id           text not null references guilds(guild_id) on delete cascade,
  user_id            text not null,
  role_id            text not null,
  color              text,
  color2             text,
  shared_with        text[] not null default '{}',
  color_cooldown_at  timestamptz,
  icon_cooldown_at   timestamptz,
  rename_cooldown_at timestamptz,
  created_at         timestamptz not null default now(),
  unique (guild_id, user_id)
);

create index if not exists idx_booster_roles_guild on booster_roles(guild_id);

alter table booster_roles enable row level security;

create table if not exists booster_role_config (
  guild_id            text primary key references guilds(guild_id) on delete cascade,
  base_role_id        text,
  role_limit          integer not null default 1,
  share_max           integer not null default 0,
  filtered_words      text[] not null default '{}',
  color_cooldown_ms   bigint not null default 0,
  icon_cooldown_ms    bigint not null default 0,
  rename_cooldown_ms  bigint not null default 0,
  updated_at          timestamptz not null default now()
);

alter table booster_role_config enable row level security;

-- Set from the dashboard's Booster roles page: whether boosters may make their own role at all, whether they may use a second color
-- (gradient) and a role icon, and what happens to a booster role when its owner stops boosting: `keep` (nothing; `cleanup` by hand),
-- `remove` (the role is taken off the owner and the people it is shared with, and given back if they boost again) or `delete`.
alter table booster_role_config add column if not exists enabled boolean not null default true;
alter table booster_role_config add column if not exists allow_gradient boolean not null default true;
alter table booster_role_config add column if not exists allow_icon boolean not null default true;
alter table booster_role_config add column if not exists on_unboost text not null default 'keep';

-- ---------------------------------------------------------------------------
-- Leveling / XP / rank / leaderboard. Ported from "bli" (LevelConfig/LevelUser,
-- the a*x^3+b*x^2+c*x XP curve, the embed-style rank/leaderboard — no image
-- rank card) and "urubot" (_config.js's actual admin surface: rates, rewards,
-- multipliers, ignored channels, notify alerts, join bonus, manual xp/level
-- management, role_mode) — bli defined a very configurable schema but never
-- actually exposed most of it through a command; this ports the schema AND
-- builds the admin commands bli was missing, which is the whole point of
-- "super configurable" here.
-- ---------------------------------------------------------------------------
create table if not exists level_config (
  guild_id           text primary key references guilds(guild_id) on delete cascade,
  enabled            boolean not null default false,
  xp_min             integer not null default 15,
  xp_max             integer not null default 25,
  xp_per_vc_minute   integer not null default 5,
  cooldown_seconds   integer not null default 60,
  -- XP curve: totalXpForLevel(level) = round((a*level^3 + b*level^2 + c*level) * difficulty / rounding) * rounding
  curve_a            numeric not null default 1,
  curve_b            numeric not null default 50,
  curve_c            numeric not null default 100,
  difficulty         numeric not null default 2.5,
  rounding           integer not null default 50,
  max_level          integer not null default 1000,
  notify_mode        text not null default 'reply' check (notify_mode in ('off', 'reply', 'channel', 'dm')),
  notify_channel_id  text,
  notify_message     text not null default '{user} just leveled up to **{level}**!',
  notify_embed       boolean not null default false,
  notify_embed_template text,
  notify_every       integer not null default 1,
  role_mode          text not null default 'highest' check (role_mode in ('highest', 'all')),
  ignored_channel_ids text[] not null default '{}',
  join_xp            integer not null default 0,
  join_level         integer not null default 0,
  updated_at         timestamptz not null default now()
);

alter table level_config add column if not exists notify_embed_template text;
alter table level_config add column if not exists voice_enabled boolean not null default true;
alter table level_config add column if not exists voice_curve_a numeric not null default 1;
alter table level_config add column if not exists voice_curve_b numeric not null default 50;
alter table level_config add column if not exists voice_curve_c numeric not null default 100;
alter table level_config add column if not exists voice_difficulty numeric not null default 2.5;
alter table level_config add column if not exists voice_rounding integer not null default 50;
alter table level_config add column if not exists voice_max_level integer not null default 1000;
alter table level_config add column if not exists voice_notify_mode text not null default 'off';
alter table level_config add column if not exists voice_notify_channel_id text;
alter table level_config add column if not exists voice_notify_message text not null default '{user} reached voice level **{level}**!';
alter table level_config add column if not exists voice_notify_embed boolean not null default false;
alter table level_config add column if not exists voice_notify_embed_template text;
alter table level_config add column if not exists voice_notify_every integer not null default 1;
alter table level_config add column if not exists voice_role_mode text not null default 'highest';
alter table level_config add column if not exists voice_ignored_channel_ids text[] not null default '{}';

-- Remove Petto's old star from untouched default level-up messages while preserving
-- custom messages configured by server administrators.
update level_config
set notify_message = '{user} just leveled up to **{level}**!'
where notify_message = '{EMOJI} {user} just leveled up to **{level}**!';

update level_config
set voice_notify_message = '{user} reached voice level **{level}**!'
where voice_notify_message = '{EMOJI} {user} reached voice level **{level}**!';

alter table level_config enable row level security;

-- Account-wide chat XP is separate from per-server leveling: it has no server rewards, announcements, voice XP, or custom rank cards.
-- The public-ranking choice belongs to the Discord user and defaults to visible, as they requested.
create table if not exists global_level_users (
  user_id text primary key,
  xp bigint not null default 0 check (xp >= 0),
  display_name text,
  avatar_url text,
  show_on_leaderboard boolean not null default true,
  last_awarded_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_global_level_users_board on global_level_users(xp desc, user_id) where show_on_leaderboard = true;
create index if not exists idx_global_level_users_award_cooldown on global_level_users(last_awarded_at);

create table if not exists level_users (
  guild_id   text not null references guilds(guild_id) on delete cascade,
  user_id    text not null,
  xp         bigint not null default 0,
  level      integer not null default 0,
  messages   bigint not null default 0,
  vc_minutes bigint not null default 0,
  updated_at timestamptz not null default now(),
  primary key (guild_id, user_id)
);

create index if not exists idx_level_users_leaderboard on level_users(guild_id, xp desc);
alter table level_users enable row level security;
alter table level_users add column if not exists voice_xp bigint not null default 0;
alter table level_users add column if not exists voice_level integer not null default 0;
create index if not exists idx_level_users_voice_leaderboard on level_users(guild_id, voice_xp desc);

create table if not exists level_rewards (
  guild_id text not null references guilds(guild_id) on delete cascade,
  level    integer not null check (level > 0),
  role_id  text not null,
  primary key (guild_id, level)
);

alter table level_rewards enable row level security;

create table if not exists level_multipliers (
  guild_id    text not null references guilds(guild_id) on delete cascade,
  target_id   text not null,
  target_type text not null check (target_type in ('role', 'channel')),
  multiplier  numeric not null check (multiplier >= 0),
  primary key (guild_id, target_id)
);

alter table level_multipliers enable row level security;

-- Atomically upserts + increments a user's XP/message/vc counters in one round
-- trip (plain UPDATE ... SET xp = xp + n is already row-atomic in Postgres —
-- this just avoids a separate read-then-write for the insert-if-missing case).
create or replace function add_level_xp(
  p_guild_id    text,
  p_user_id     text,
  p_xp_gain     bigint,
  p_message_inc bigint default 0,
  p_vc_inc      bigint default 0
) returns level_users
language plpgsql
as $$
declare
  v_row level_users;
begin
  insert into level_users (guild_id, user_id, xp, messages, vc_minutes)
  values (p_guild_id, p_user_id, p_xp_gain, p_message_inc, p_vc_inc)
  on conflict (guild_id, user_id) do update
    set xp = level_users.xp + excluded.xp,
        messages = level_users.messages + excluded.messages,
        vc_minutes = level_users.vc_minutes + excluded.vc_minutes,
        updated_at = now()
  returning * into v_row;

  return v_row;
end;
$$;

-- Voice XP has its own total and level so /rank voice and /top voice do not mix
-- time spent in voice with message XP.
create or replace function add_voice_xp(
  p_guild_id      text,
  p_user_id       text,
  p_voice_xp_gain bigint,
  p_vc_inc        bigint default 0
) returns level_users
language plpgsql
as $$
declare
  v_row level_users;
begin
  insert into level_users (guild_id, user_id, voice_xp, vc_minutes)
  values (p_guild_id, p_user_id, greatest(p_voice_xp_gain, 0), greatest(p_vc_inc, 0))
  on conflict (guild_id, user_id) do update
    set voice_xp = level_users.voice_xp + excluded.voice_xp,
        vc_minutes = level_users.vc_minutes + excluded.vc_minutes,
        updated_at = now()
  returning * into v_row;

  return v_row;
end;
$$;

-- ---------------------------------------------------------------------------
-- The rest of this file ports the remaining standalone systems from "bli":
-- AFK, autoresponder, sticky messages, ping-on-join. DM-on-join reuses the
-- existing member_events_config table (two new columns) plus utils/
-- memberEventMessage.js's sendMemberEvent() instead of a new table. "steal"
-- and "disable command" need no schema at all (steal is a stateless action;
-- disabled_commands is its own small table below).
-- ---------------------------------------------------------------------------

create table if not exists afk_status (
  guild_id text not null references guilds(guild_id) on delete cascade,
  user_id  text not null,
  reason   text not null default 'AFK',
  set_at   timestamptz not null default now(),
  primary key (guild_id, user_id)
);

alter table afk_status enable row level security;

-- Read queries only look at the last 3 days, and jobs/afkMentionsJob.js deletes
-- what is older once an hour (idx_afk_mentions_created makes that cheap).
create table if not exists afk_mentions (
  id           bigserial primary key,
  guild_id     text not null references guilds(guild_id) on delete cascade,
  afk_user_id  text not null,
  mentioned_by text not null,
  channel_id   text not null,
  message_link text,
  content      text,
  created_at   timestamptz not null default now()
);

create index if not exists idx_afk_mentions_lookup on afk_mentions(guild_id, afk_user_id, created_at desc);
create index if not exists idx_afk_mentions_created on afk_mentions(created_at);

alter table afk_mentions enable row level security;

create table if not exists auto_responders (
  id             bigserial primary key,
  guild_id       text not null references guilds(guild_id) on delete cascade,
  ar_id          text not null,
  trigger        text not null,
  reply          text not null,
  match_mode     text not null default 'contains' check (match_mode in ('contains', 'startsWith', 'endsWith', 'exact', 'regex')),
  reply_type     text not null default 'text' check (reply_type in ('text', 'embed')),
  delete_trigger boolean not null default false,
  channel_ids    text[] not null default '{}',
  embed_title    text,
  embed_color    integer,
  embed_footer   text,
  embed_template text,
  created_at     timestamptz not null default now(),
  unique (guild_id, ar_id)
);

create index if not exists idx_auto_responders_guild on auto_responders(guild_id);
alter table auto_responders add column if not exists embed_template text;
alter table auto_responders add column if not exists reply_to_trigger boolean not null default false;
alter table auto_responders add column if not exists role_ids text[] not null default '{}';
alter table auto_responders add column if not exists ping_user boolean not null default false;
-- An autoresponder can delete its own previous reply in the channel before sending the new one.
alter table auto_responders add column if not exists delete_previous boolean not null default false;

alter table auto_responders enable row level security;

create table if not exists sticky_messages (
  guild_id   text not null references guilds(guild_id) on delete cascade,
  channel_id text not null,
  message_id text,
  content    text not null,
  primary key (guild_id, channel_id)
);

-- A sticky message can be a saved embed (also a Components V2 design) instead of text.
alter table sticky_messages add column if not exists embed_template text;

alter table sticky_messages enable row level security;

create table if not exists sticky_roles_config (
  guild_id text primary key references guilds(guild_id) on delete cascade,
  enabled  boolean not null default false
);

alter table sticky_roles_config enable row level security;

-- One row per member who's left while sticky roles was on, consumed (deleted) the moment
-- they rejoin and their roles are restored, or ignored/dropped once stale (see MAX_AGE_MS
-- in guildMemberAddStickyRoles.js) so a years-old snapshot can't hand back a role setup
-- nobody remembers granting.
create table if not exists sticky_role_snapshots (
  guild_id text not null references guilds(guild_id) on delete cascade,
  user_id  text not null,
  role_ids text[] not null default '{}',
  left_at  timestamptz not null default now(),
  primary key (guild_id, user_id)
);

alter table sticky_role_snapshots enable row level security;

-- Message link embeds: a server that turns it on gets an embed of a message when a member posts its link. Off by default: a server
-- with no row (or enabled = false) sees no change. `ignored_channels`: channels where links are not opened (and whose messages
-- are never opened).
create table if not exists message_link_settings (
  guild_id         text primary key references guilds(guild_id) on delete cascade,
  enabled          boolean not null default false,
  ignored_channels text[] not null default '{}',
  updated_at       timestamptz not null default now()
);

alter table message_link_settings enable row level security;

create table if not exists poj_config (
  guild_id text primary key references guilds(guild_id) on delete cascade,
  enabled  boolean not null default true
);

alter table poj_config enable row level security;

create table if not exists poj_channels (
  guild_id        text not null references guilds(guild_id) on delete cascade,
  channel_id      text not null,
  delete_after_ms integer not null default 5000,
  primary key (guild_id, channel_id)
);

alter table poj_channels enable row level security;

create table if not exists disabled_commands (
  id         bigserial primary key,
  guild_id   text not null references guilds(guild_id) on delete cascade,
  command    text not null,
  channel_id text -- null = disabled server-wide
);

create index if not exists idx_disabled_commands_lookup on disabled_commands(guild_id, command);

-- One spelling for the bot and the dashboard: the real command name in lower case, without a prefix, and each rule once.
-- Older rows written by hand on the dashboard (`Suggest`, `!suggest`, twice) are tidied before the unique index; rows saved
-- with an alias (`sug`) are rewritten to the real name by the bot when it starts (src/db/disabledCommands.js canonicalizeStored).
delete from disabled_commands where btrim(command, E' \t!/.?$') = '';
delete from disabled_commands a using disabled_commands b
 where a.guild_id = b.guild_id and a.channel_id is not distinct from b.channel_id and a.id > b.id
   and lower(btrim(a.command, E' \t!/.?$')) = lower(btrim(b.command, E' \t!/.?$'));
update disabled_commands set command = lower(btrim(command, E' \t!/.?$')) where command <> lower(btrim(command, E' \t!/.?$'));
create unique index if not exists uq_disabled_commands_rule on disabled_commands (guild_id, command, (coalesce(channel_id, '')));

alter table disabled_commands enable row level security;

-- DM-on-join reuses member_events_config (welcome/leave/boost already live there).
alter table member_events_config add column if not exists dm_join_message text;
alter table member_events_config add column if not exists dm_join_embed_template text;

-- ── Giveaways ──────────────────────────────────────────────────────────────

create table if not exists giveaway_presets (
  id       bigserial primary key,
  guild_id text not null references guilds(guild_id) on delete cascade,
  name     text not null,
  unique (guild_id, name)
);

create index if not exists idx_giveaway_presets_guild on giveaway_presets(guild_id);

alter table giveaway_presets enable row level security;

create table if not exists giveaway_preset_roles (
  preset_id        bigint not null references giveaway_presets(id) on delete cascade,
  role_id          text not null,
  claim_time_ms    integer not null default 0,
  entries          integer not null default 0,
  claim_time_stack boolean not null default false,
  entries_stack    boolean not null default false,
  primary key (preset_id, role_id)
);

alter table giveaway_preset_roles enable row level security;

create table if not exists giveaway_templates (
  id       bigserial primary key,
  guild_id text not null references guilds(guild_id) on delete cascade,
  name     text not null,
  data     jsonb not null default '{}'::jsonb,
  unique (guild_id, name)
);

create index if not exists idx_giveaway_templates_guild on giveaway_templates(guild_id);

alter table giveaway_templates enable row level security;

create table if not exists giveaway_config (
  guild_id               text primary key references guilds(guild_id) on delete cascade,
  embed_template         text,
  reaction               text not null default '🎉',
  entry_mode             text not null default 'button' check (entry_mode in ('reaction', 'button')),
  winner_message         text,
  deny_message           text,
  claim_time_message     text,
  claim_time_over_message text,
  accept_message         text,
  no_entries_message     text
);

alter table giveaway_config enable row level security;

-- Optional destinations and event switches for the server's giveaway audit messages.
create table if not exists giveaway_log_defaults (
  guild_id text primary key references guilds(guild_id) on delete cascade,
  channel_id text,
  updated_at timestamptz not null default now()
);

alter table giveaway_log_defaults enable row level security;

create table if not exists giveaway_log_settings (
  guild_id text not null references guilds(guild_id) on delete cascade,
  event text not null check (event in ('created', 'ended', 'rerolled', 'started', 'deleted', 'edited', 'blacklist_added', 'blacklist_removed')),
  enabled boolean not null default false,
  destination_type text not null default 'channel' check (destination_type in ('channel', 'webhook')),
  channel_id text,
  webhook_url text,
  color integer not null default 5793266 check (color between 0 and 16777215),
  updated_at timestamptz not null default now(),
  primary key (guild_id, event),
  check ((destination_type = 'channel' and webhook_url is null) or (destination_type = 'webhook' and webhook_url is not null))
);

alter table giveaway_log_settings enable row level security;

create table if not exists giveaway_blacklist (
  guild_id text not null references guilds(guild_id) on delete cascade,
  user_id text not null,
  reason text,
  added_by text,
  added_at timestamptz not null default now(),
  primary key (guild_id, user_id)
);

alter table giveaway_blacklist enable row level security;

create table if not exists giveaways (
  id             bigserial primary key,
  guild_id       text not null references guilds(guild_id) on delete cascade,
  channel_id     text not null,
  message_id     text,
  host_id        text not null,
  prize          text not null,
  winners_count  integer not null default 1,
  ends_at        timestamptz not null,
  claim_time_ms  integer,
  entry_mode     text not null default 'button' check (entry_mode in ('reaction', 'button')),
  reaction       text not null default '🎉',
  preset_id      bigint references giveaway_presets(id) on delete set null,
  embed_template text,
  ended          boolean not null default false,
  created_at     timestamptz not null default now()
);

create index if not exists idx_giveaways_active on giveaways(ends_at) where not ended;
create index if not exists idx_giveaways_guild on giveaways(guild_id);

alter table giveaways enable row level security;

create table if not exists giveaway_entries (
  giveaway_id bigint not null references giveaways(id) on delete cascade,
  user_id     text not null,
  weight      integer not null default 1,
  entered_at  timestamptz not null default now(),
  primary key (giveaway_id, user_id)
);

alter table giveaway_entries enable row level security;

create table if not exists giveaway_winners (
  id               bigserial primary key,
  giveaway_id      bigint not null references giveaways(id) on delete cascade,
  user_id          text not null,
  status           text not null default 'pending' check (status in ('pending', 'claimed', 'denied', 'expired')),
  claim_expires_at timestamptz,
  won_at           timestamptz not null default now()
);

create index if not exists idx_giveaway_winners_giveaway on giveaway_winners(giveaway_id);
create index if not exists idx_giveaway_winners_claim_pending on giveaway_winners(claim_expires_at) where status = 'pending' and claim_expires_at is not null;

alter table giveaway_winners enable row level security;

-- ── Reaction roles ───────────────────────────────────────────────────────

create table if not exists reaction_roles (
  id         bigserial primary key,
  guild_id   text not null references guilds(guild_id) on delete cascade,
  channel_id text not null,
  message_id text not null,
  emoji      text not null,
  role_id    text not null,
  mode       text not null default 'toggle' check (mode in ('toggle', 'add', 'remove')),
  interaction_type text not null default 'reaction',
  button_label text,
  unique (message_id, emoji)
);

alter table reaction_roles add column if not exists interaction_type text not null default 'reaction';
alter table reaction_roles add column if not exists button_label text;
-- How a button looks and where it goes (the dashboard builder sets them): its color (1 blurple, 2 gray, 3 green, 4 red; empty = by mode),
-- the row of the message (0 to 4; empty = filled in order) and its place in the row. A button label of '' means only the emoji.
-- An emoji that starts with "label:" is a button with no emoji (it keeps the pair message + emoji unique).
alter table reaction_roles add column if not exists button_style smallint check (button_style between 1 and 4);
alter table reaction_roles add column if not exists button_row smallint check (button_row between 0 and 4);
alter table reaction_roles add column if not exists button_position smallint;

create index if not exists idx_reaction_roles_message on reaction_roles(message_id);
create index if not exists idx_reaction_roles_guild on reaction_roles(guild_id);

alter table reaction_roles enable row level security;

-- ── Reaction triggers ────────────────────────────────────────────────────────

create table if not exists reaction_triggers (
  id         bigserial primary key,
  guild_id   text not null references guilds(guild_id) on delete cascade,
  emoji      text not null,
  trigger    text not null,
  owner_id   text not null,
  match_mode text not null default 'contains' check (match_mode in ('contains', 'startsWith', 'endsWith', 'exact')),
  channel_ids text[] not null default '{}',
  role_ids    text[] not null default '{}',
  case_sensitive boolean not null default false,
  cooldown_seconds integer not null default 0 check (cooldown_seconds between 0 and 86400),
  enabled    boolean not null default true,
  created_at timestamptz not null default now(),
  unique (guild_id, emoji, trigger)
);

alter table reaction_triggers add column if not exists match_mode text not null default 'contains';
alter table reaction_triggers add column if not exists channel_ids text[] not null default '{}';
alter table reaction_triggers add column if not exists role_ids text[] not null default '{}';
alter table reaction_triggers add column if not exists case_sensitive boolean not null default false;
alter table reaction_triggers add column if not exists cooldown_seconds integer not null default 0;
alter table reaction_triggers add column if not exists enabled boolean not null default true;

create index if not exists idx_reaction_triggers_guild on reaction_triggers(guild_id);
create index if not exists idx_reaction_triggers_match on reaction_triggers(guild_id, trigger);

alter table reaction_triggers enable row level security;

create table if not exists reaction_message_configs (
  id         bigserial primary key,
  guild_id   text not null references guilds(guild_id) on delete cascade,
  channel_id text not null,
  emojis     text[] not null default '{}',
  created_at timestamptz not null default now(),
  unique (guild_id, channel_id)
);

create index if not exists idx_reaction_message_configs_guild on reaction_message_configs(guild_id);

alter table reaction_message_configs enable row level security;

-- ── Managed webhooks ─────────────────────────────────────────────────────────

create table if not exists managed_webhooks (
  id           bigserial primary key,
  guild_id     text not null references guilds(guild_id) on delete cascade,
  channel_id   text not null,
  webhook_id   text not null unique,
  webhook_token text not null,
  name         text not null,
  created_by   text not null,
  default_username text,
  default_avatar_url text,
  default_message text,
  default_embed jsonb,
  enabled      boolean not null default true,
  created_at   timestamptz not null default now()
);

alter table managed_webhooks add column if not exists default_username text;
alter table managed_webhooks add column if not exists default_avatar_url text;
alter table managed_webhooks add column if not exists default_message text;
alter table managed_webhooks add column if not exists default_embed jsonb;
alter table managed_webhooks add column if not exists enabled boolean not null default true;

create index if not exists idx_managed_webhooks_guild on managed_webhooks(guild_id);

alter table managed_webhooks enable row level security;

-- ── Live counters ────────────────────────────────────────────────────────────

create table if not exists server_counters (
  id              bigserial primary key,
  guild_id        text not null references guilds(guild_id) on delete cascade,
  channel_id      text not null,
  counter_option  text not null,
  channel_type    text not null check (channel_type in ('voice', 'text', 'category', 'announce', 'stage')),
  created_by      text not null,
  name_template  text not null default '{option}: {value}',
  prefix         text not null default '',
  suffix         text not null default '',
  parent_id      text,
  interval_seconds integer not null default 60 check (interval_seconds between 60 and 86400),
  enabled        boolean not null default true,
  last_updated_at timestamptz,
  created_at      timestamptz not null default now(),
  unique (guild_id, channel_id)
);

alter table server_counters add column if not exists name_template text not null default '{option}: {value}';
alter table server_counters add column if not exists prefix text not null default '';
alter table server_counters add column if not exists suffix text not null default '';
alter table server_counters add column if not exists parent_id text;
alter table server_counters add column if not exists interval_seconds integer not null default 60;
alter table server_counters add column if not exists enabled boolean not null default true;
alter table server_counters add column if not exists last_updated_at timestamptz;
-- Counters 2: number format, a role or a goal or a time zone for the types that need one, the renames of the last ten
-- minutes (so a restart keeps under Discord's limit of two renames per ten minutes), and the problem said to the staff.
alter table server_counters add column if not exists number_format text not null default 'plain';
alter table server_counters add column if not exists target_id text;
alter table server_counters add column if not exists goal integer;
alter table server_counters add column if not exists timezone text;
alter table server_counters add column if not exists rename_times jsonb not null default '[]'::jsonb;
alter table server_counters add column if not exists last_name text;
alter table server_counters add column if not exists problem text;
alter table server_counters add column if not exists problem_at timestamptz;
alter table server_counters drop constraint if exists server_counters_number_format_check;
alter table server_counters add constraint server_counters_number_format_check check (number_format in ('plain', 'grouped', 'compact'));

create index if not exists idx_server_counters_guild on server_counters(guild_id);

alter table server_counters enable row level security;

-- ── Custom commands ──────────────────────────────────────────────────────

create table if not exists custom_commands (
  id             bigserial primary key,
  guild_id       text not null references guilds(guild_id) on delete cascade,
  name           text not null,
  response       text,
  embed_template text,
  created_at     timestamptz not null default now(),
  unique (guild_id, name)
);

create index if not exists idx_custom_commands_guild on custom_commands(guild_id);

alter table custom_commands enable row level security;

-- What custom commands written in code remember (also created on demand, in the dedicated database when there is one).
create table if not exists custom_command_data (
  guild_id   text not null,
  user_id    text not null default '',
  key        text not null,
  value      jsonb not null,
  expires_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (guild_id, user_id, key)
);
create index if not exists idx_custom_command_data_top on custom_command_data(guild_id, key);
create index if not exists idx_custom_command_data_expires on custom_command_data(expires_at) where expires_at is not null;
alter table custom_command_data enable row level security;

-- Commands written in code (Petto Code). When `code` is set it runs instead of the response and the embed.
alter table custom_commands add column if not exists code text;
alter table custom_commands add column if not exists created_by text;
-- What starts a command: the prefix of Petto ('command'), its own prefix, the start of a message, a whole message, or words inside.
alter table custom_commands add column if not exists trigger_type text not null default 'command';
alter table custom_commands add column if not exists trigger_text text;
-- The number of a command in its server (1, 2, 3...), so code can call another command by number (callCC 75) as well as by name.
alter table custom_commands add column if not exists number integer;
with ranked_numbers as (
  select id, guild_id, number,
         row_number() over (partition by guild_id, number order by id) as occurrence
  from custom_commands
  where number is not null
), maximum_numbers as (
  select guild_id, max(number) as max_number
  from custom_commands
  where number is not null
  group by guild_id
), rows_to_number as (
  select c.id, c.guild_id
  from custom_commands c
  left join ranked_numbers r on r.id = c.id
  where c.number is null or r.occurrence > 1
), assigned_numbers as (
  select r.id,
         coalesce(m.max_number, 0) + row_number() over (partition by r.guild_id order by r.id) as next_number
  from rows_to_number r
  left join maximum_numbers m on m.guild_id = r.guild_id
)
update custom_commands c
set number = a.next_number::integer
from assigned_numbers a
where c.id = a.id;
create unique index if not exists idx_custom_commands_number on custom_commands(guild_id, number);
-- The commands that also run after this one (set from the dashboard, without writing code): their names.
alter table custom_commands add column if not exists links jsonb not null default '[]'::jsonb;
-- A command written in several files in the dashboard: `code` is all of them joined with a line break (what runs), `files` says where each one starts (name and size).
alter table custom_commands add column if not exists files jsonb not null default '[]'::jsonb;
-- The options of a command written in code: where its mistakes are shown, and the roles and channels where it may (or may not) be used.
alter table custom_commands add column if not exists options jsonb not null default '{}'::jsonb;
alter table custom_commands drop constraint if exists custom_commands_trigger_type_check;
alter table custom_commands add constraint custom_commands_trigger_type_check check (trigger_type in ('command', 'prefix', 'startswith', 'exact', 'contains'));

-- ── Configurable command aliases ─────────────────────────────────────────

create table if not exists command_aliases (
  id         bigserial primary key,
  guild_id   text not null references guilds(guild_id) on delete cascade,
  name       text not null,
  command    text not null,
  created_at timestamptz not null default now(),
  unique (guild_id, name)
);

create index if not exists idx_command_aliases_guild on command_aliases(guild_id);

alter table command_aliases enable row level security;

-- ── Repeating timers ──────────────────────────────────────────────────────

create table if not exists auto_messages (
  id          bigserial primary key,
  guild_id    text not null references guilds(guild_id) on delete cascade,
  channel_id  text not null,
  interval_ms bigint not null check (interval_ms >= 600000),
  message     text not null,
  next_run_at timestamptz not null,
  created_at  timestamptz not null default now(),
  unique (guild_id, channel_id)
);

create index if not exists idx_auto_messages_due on auto_messages(next_run_at);

-- A timer can delete the message it sent the time before, so the channel only ever has the latest one.
alter table auto_messages add column if not exists delete_previous boolean not null default false;
alter table auto_messages add column if not exists last_message_id text;
-- A timer can send a saved embed (also a Components V2 design) instead of, or with, its text.
alter table auto_messages add column if not exists embed_template text;
-- A timer can also post at a time of day instead of every N minutes: every day, or every week on one weekday (0 = Sunday), at `at_time`
-- ('HH:MM', 24-hour) in `timezone` (an IANA name like 'America/Bogota', 'UTC', or an offset like 'UTC-5'). Scheduled timers keep
-- `interval_ms` at a day or a week, and the bot works out `next_run_at` from the schedule after each run (src/utils/timerSchedule.js).
alter table auto_messages add column if not exists schedule text not null default 'interval';
alter table auto_messages add column if not exists at_time text;
alter table auto_messages add column if not exists timezone text not null default 'UTC';
alter table auto_messages add column if not exists weekday smallint;
alter table auto_messages drop constraint if exists auto_messages_schedule_check;
alter table auto_messages add constraint auto_messages_schedule_check check (
  schedule in ('interval', 'daily', 'weekly')
  and (schedule = 'interval' or at_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
  and (schedule <> 'weekly' or weekday between 0 and 6)
  and (weekday is null or weekday between 0 and 6)
  and char_length(timezone) between 1 and 64
);

-- Each server numbers its own timers 1, 2, 3... (`number`; `id` stays the internal key). Rows from before get their number in the order they
-- were made; a new row (from the bot or the dashboard) gets the next one of its server.
alter table auto_messages add column if not exists number integer;
with numbered as (
  select a.id, coalesce((select max(m.number) from auto_messages m where m.guild_id = a.guild_id), 0)
    + row_number() over (partition by a.guild_id order by a.id) as n
  from auto_messages a where a.number is null
)
update auto_messages t set number = numbered.n from numbered where t.id = numbered.id;
create unique index if not exists auto_messages_guild_number on auto_messages (guild_id, number);
create or replace function auto_messages_set_number() returns trigger
language plpgsql
as $$
begin
  if new.number is null then
    perform pg_advisory_xact_lock(hashtext('auto_messages:' || new.guild_id));
    select coalesce(max(number), 0) + 1 into new.number from auto_messages where guild_id = new.guild_id;
  end if;
  return new;
end;
$$;
drop trigger if exists auto_messages_number on auto_messages;
create trigger auto_messages_number before insert on auto_messages for each row execute function auto_messages_set_number();
-- Why the last send failed (Discord's answer), shown in !timer view/list and the dashboard; cleared by the next send that works.
alter table auto_messages add column if not exists last_error text;
-- A paused timer keeps its settings and sends nothing until it is resumed.
alter table auto_messages add column if not exists paused boolean not null default false;

alter table auto_messages enable row level security;

-- ── Starboard ─────────────────────────────────────────────────────────────

create table if not exists starboards (
  guild_id            text primary key references guilds(guild_id) on delete cascade,
  channel_id          text,
  threshold           integer not null default 3 check (threshold between 1 and 100),
  emoji               text not null default '⭐',
  selfstar            boolean not null default false,
  color               integer not null default 16760839,
  timestamp           boolean not null default true,
  jumpurl             boolean not null default true,
  attachments         boolean not null default true,
  ignored_channel_ids text[] not null default '{}',
  ignored_role_ids    text[] not null default '{}',
  ignored_user_ids    text[] not null default '{}',
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create table if not exists starboard_entries (
  guild_id            text not null references guilds(guild_id) on delete cascade,
  source_message_id   text not null,
  starboard_message_id text not null,
  count               integer not null default 0,
  updated_at          timestamptz not null default now(),
  primary key (guild_id, source_message_id)
);

create index if not exists idx_starboard_entries_guild on starboard_entries(guild_id);

alter table starboards enable row level security;
alter table starboard_entries enable row level security;

-- ── VoiceMaster temporary channels ───────────────────────────────────────

create table if not exists voice_configs (
  guild_id          text primary key references guilds(guild_id) on delete cascade,
  creator_channel_id text not null,
  panel_channel_id   text not null,
  panel_message_id   text,
  category_id        text,
  default_limit      integer not null default 0 check (default_limit between 0 and 99),
  default_name       text not null default '{user.name}',
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

create table if not exists voice_temp_channels (
  guild_id         text not null references guilds(guild_id) on delete cascade,
  channel_id       text primary key,
  owner_id         text not null,
  trusted_user_ids text[] not null default '{}',
  banned_user_ids  text[] not null default '{}',
  is_locked        boolean not null default false,
  is_ghosted       boolean not null default false,
  user_limit       integer not null default 0 check (user_limit between 0 and 99),
  created_at       timestamptz not null default now()
);

create index if not exists idx_voice_temp_guild on voice_temp_channels(guild_id);

-- Permissions of the temporary rooms; everything starts off, so a server keeps behaving as before until it turns something on.
alter table voice_configs add column if not exists sync_category_permissions boolean not null default false;
alter table voice_configs add column if not exists access_role_ids text[] not null default '{}';
alter table voice_configs add column if not exists privacy_mode text not null default 'public' check (privacy_mode in ('public', 'locked', 'hidden'));
alter table voice_configs add column if not exists owner_permissions text[] not null default '{manage_channels,move_members}';

alter table voice_configs enable row level security;
alter table voice_temp_channels enable row level security;

-- ── Reminders ────────────────────────────────────────────────────────────

create table if not exists reminders (
  id         bigserial primary key,
  guild_id   text not null references guilds(guild_id) on delete cascade,
  channel_id text not null,
  user_id    text not null,
  message    text not null,
  remind_at  timestamptz not null,
  sent       boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists idx_reminders_due on reminders(remind_at) where not sent;
create index if not exists idx_reminders_user on reminders(guild_id, user_id) where not sent;

alter table reminders enable row level security;

-- ── Invite tracking ──────────────────────────────────────────────────────

create table if not exists invite_uses (
  guild_id   text not null references guilds(guild_id) on delete cascade,
  inviter_id text not null,
  joins      integer not null default 0,
  leaves     integer not null default 0,
  primary key (guild_id, inviter_id)
);

alter table invite_uses enable row level security;

create table if not exists member_invites (
  guild_id    text not null references guilds(guild_id) on delete cascade,
  user_id     text not null,
  inviter_id  text,
  invite_code text,
  joined_at   timestamptz not null default now(),
  left_at     timestamptz,
  primary key (guild_id, user_id)
);

alter table member_invites enable row level security;
-- Fake joins (a very new account, or somebody who came back) are counted apart, so they do not inflate the invites.
alter table member_invites add column if not exists fake boolean not null default false;
alter table member_invites add column if not exists source text not null default 'invite';
alter table invite_uses add column if not exists fake integer not null default 0;
alter table invite_uses add column if not exists bonus integer not null default 0;

-- The old four-argument version is dropped first: a new signature next to it would make every call ambiguous.
drop function if exists increment_invite_stat(text, text, integer, integer);
create or replace function increment_invite_stat(p_guild_id text, p_inviter_id text, p_joins_delta integer, p_leaves_delta integer, p_fake_delta integer default 0, p_bonus_delta integer default 0)
returns void as $$
begin
  insert into invite_uses (guild_id, inviter_id, joins, leaves, fake, bonus)
  values (p_guild_id, p_inviter_id, greatest(p_joins_delta, 0), greatest(p_leaves_delta, 0), greatest(p_fake_delta, 0), p_bonus_delta)
  on conflict (guild_id, inviter_id) do update
    set joins = invite_uses.joins + excluded.joins,
        leaves = invite_uses.leaves + excluded.leaves,
        fake = invite_uses.fake + excluded.fake,
        bonus = invite_uses.bonus + excluded.bonus;
end;
$$ language plpgsql;

-- ---------------------------------------------------------------------------
-- bot_status: one row per gateway shard, overwritten on every heartbeat by the instance (primary or worker) that holds the shard.
-- Read by the marketing site's /status page at build time.
-- ---------------------------------------------------------------------------
create table if not exists bot_status (
  shard_id     integer primary key,
  status       text not null,
  guild_count  integer not null default 0,
  ping_ms      integer,
  updated_at   timestamptz not null default now()
);

alter table bot_status enable row level security;

-- What the status page shows for each shard besides its state: the members of its servers, and the name and place of the instance that holds it (PETTO_CLUSTER_NAME, PETTO_CLUSTER_LOCATION).
alter table bot_status add column if not exists member_count integer not null default 0;
alter table bot_status add column if not exists cluster_name text;
alter table bot_status add column if not exists cluster_location text;

-- Small settings of the bot itself, changed from Discord by the team (for example the status dot), so they survive a restart.
create table if not exists bot_settings (
  key        text primary key,
  value      text,
  updated_at timestamptz not null default now()
);
alter table bot_settings enable row level security;

-- Votes for the bot on the lists that tell us about them (top.gg first). One row per vote; (source, vote_id) is unique so a vote that the list
-- sends again after a timeout is not counted twice.
create table if not exists bot_votes (
  id         bigserial primary key,
  source     text not null,
  vote_id    text not null,
  user_id    text not null,
  weight     integer not null default 1,
  voted_at   timestamptz not null default now(),
  expires_at timestamptz,
  unique (source, vote_id)
);
create index if not exists idx_bot_votes_user on bot_votes(user_id);
-- The vote boost reads the latest votes of one person on every first message after a pause.
create index if not exists idx_bot_votes_user_voted on bot_votes (user_id, voted_at desc);
alter table bot_votes enable row level security;


-- ---------------------------------------------------------------------------
-- status_checks: one row for each check of a service (the bot, the website and dashboard, the database), every 2 minutes, from each
-- place that checks it (source: 'bot' is this process, 'web' is the website). The public status page turns them into a daily history.
-- slot is the start of the 2 minute window the check belongs to, so two checkers (or a repeated one) land on the same row. Kept about
-- 100 days (the website prunes it). Only added, never changed.
-- ---------------------------------------------------------------------------
create table if not exists status_checks (
  slot        timestamptz not null,
  service     text not null,
  source      text not null,
  ok          boolean not null,
  latency_ms  integer,
  detail      text,
  primary key (slot, service, source)
);
create index if not exists status_checks_service_slot_idx on status_checks (service, slot desc);
alter table status_checks enable row level security;

-- status_days: the state of each service on each UTC day, worked out from status_checks by the website (one small row per day and service,
-- so the public page never reads the checks themselves). state: up, warn, down or nodata.
create table if not exists status_days (
  day           date not null,
  service       text not null,
  state         text not null,
  checks        integer not null default 0,
  failed        integer not null default 0,
  unconfirmed   integer not null default 0,
  down_minutes  integer not null default 0,
  gap_minutes   integer not null default 0,
  avg_ms        integer,
  max_ms        integer,
  updated_at    timestamptz not null default now(),
  primary key (day, service)
);
alter table status_days enable row level security;

-- ---------------------------------------------------------------------------
-- bot_host: one singleton row with process-level stats (uptime, memory),
-- overwritten on every heartbeat alongside bot_status.
-- ---------------------------------------------------------------------------
create table if not exists bot_host (
  id              integer primary key default 1,
  uptime_seconds  integer not null,
  memory_mb       numeric not null,
  node_version    text,
  updated_at      timestamptz not null default now(),
  constraint bot_host_singleton check (id = 1)
);

alter table bot_host enable row level security;


-- ---------------------------------------------------------------------------
-- activity_stats: per-guild, per-channel, per-day counters powering the
-- dashboard's activity chart and top-channels tables. Purely observational,
-- no per-guild opt-out (same footprint as the log system, not a behavior
-- change like leveling), grows from whenever this shipped, no backfill.
-- ---------------------------------------------------------------------------
create table if not exists activity_stats (
  guild_id      text not null references guilds(guild_id) on delete cascade,
  channel_id    text not null,
  day           date not null,
  messages      integer not null default 0,
  reactions     integer not null default 0,
  voice_seconds integer not null default 0,
  primary key (guild_id, channel_id, day)
);

create index if not exists idx_activity_stats_guild_day on activity_stats(guild_id, day);

alter table activity_stats enable row level security;

-- Atomic upsert-increment, same idiom as add_level_xp: a plain select-then-write
-- from JS would race under concurrent messages, this does it in one statement.
create or replace function increment_activity_stat(
  p_guild_id           text,
  p_channel_id         text,
  p_day                date,
  p_messages_inc       integer default 0,
  p_reactions_inc      integer default 0,
  p_voice_seconds_inc  integer default 0
) returns void
language plpgsql
as $$
begin
  insert into activity_stats (guild_id, channel_id, day, messages, reactions, voice_seconds)
  values (p_guild_id, p_channel_id, p_day, p_messages_inc, p_reactions_inc, p_voice_seconds_inc)
  on conflict (guild_id, channel_id, day) do update
    set messages = activity_stats.messages + excluded.messages,
        reactions = activity_stats.reactions + excluded.reactions,
        voice_seconds = activity_stats.voice_seconds + excluded.voice_seconds;
end;
$$;

-- The prefix a person chose for themselves (`!myprefix`). It works in every server next to the server's own prefix, for as
-- long as the person still meets the requirements.
create table if not exists user_prefixes (
  user_id    text primary key,
  prefix     text not null,
  updated_at timestamptz not null default now()
);
alter table user_prefixes enable row level security;

-- Invite tracker settings per server, and the roles given for reaching a number of invites.
create table if not exists invite_config (
  guild_id  text primary key references guilds(guild_id) on delete cascade,
  fake_days integer not null default 3 check (fake_days between 0 and 365)
);
alter table invite_config enable row level security;
-- Three more settings, off or as before until a server changes them: a quick leave (a member who leaves within that many minutes of joining
-- counts as a fake join, 0 is off), bots (not credited to an inviter), and whether the leaves are taken off the total of invites.
alter table invite_config add column if not exists quick_leave_minutes integer not null default 0 check (quick_leave_minutes between 0 and 1440);
alter table invite_config add column if not exists ignore_bots boolean not null default false;
alter table invite_config add column if not exists subtract_leaves boolean not null default true;

create table if not exists invite_rewards (
  guild_id text not null references guilds(guild_id) on delete cascade,
  invites  integer not null check (invites between 1 and 100000),
  role_id  text not null,
  primary key (guild_id, role_id)
);
alter table invite_rewards enable row level security;

-- Joins, leaves and joins through a tracked invite, per server and day (the Statistics page, `/summary`).
create table if not exists member_flow (
  guild_id text not null references guilds(guild_id) on delete cascade,
  day      date not null,
  joins    integer not null default 0,
  leaves   integer not null default 0,
  invited  integer not null default 0,
  primary key (guild_id, day)
);
alter table member_flow enable row level security;

-- Messages and voice time by hour of the day (UTC), to show the most active hour.
create table if not exists activity_hourly (
  guild_id      text not null references guilds(guild_id) on delete cascade,
  day           date not null,
  hour          smallint not null check (hour between 0 and 23),
  messages      integer not null default 0,
  voice_seconds integer not null default 0,
  primary key (guild_id, day, hour)
);
alter table activity_hourly enable row level security;

-- Messages per member and day: the number of active members and the top members.
create table if not exists activity_members (
  guild_id text not null references guilds(guild_id) on delete cascade,
  day      date not null,
  user_id  text not null,
  messages integer not null default 0,
  voice_seconds integer not null default 0,
  primary key (guild_id, day, user_id)
);
create index if not exists idx_activity_members_guild_day on activity_members(guild_id, day);
alter table activity_members enable row level security;

-- Activity leaderboards: one row per server and kind (chat or voice) with the channel, the periods the server chose and their messages (daily, weekly, monthly) that Petto edits every few minutes.
-- It reads activity_members (counts only), so it follows what a server turned off in !statsconfig and who asked not to be counted.
create table if not exists activity_leaderboards (
  guild_id           text not null references guilds(guild_id) on delete cascade,
  kind               text not null check (kind in ('chat', 'voice')),
  channel_id         text not null,
  daily_message_id   text,
  weekly_message_id  text,
  monthly_message_id text,
  last_refreshed_at  timestamptz,
  last_error         text,
  created_at         timestamptz not null default now(),
  primary key (guild_id, kind)
);
-- Which cards a board has (any of monthly, weekly, daily). The boards that existed before the choice have all three.
alter table activity_leaderboards add column if not exists periods text[] not null default '{monthly,weekly,daily}';
-- The one message of the board, with the card of each period in it. The three columns above (daily, weekly, monthly) are the boards that were written as one message for each period:
-- Petto writes the new message, deletes those and leaves them empty.
alter table activity_leaderboards add column if not exists message_id text;
-- What the message said the last time it was written ({ "h": short hash of its text, "at": milliseconds }), so a restart of the bot does not edit every board again and a board that says
-- the same is left alone. The look for the boards that are due goes by the time of the last look, oldest first.
alter table activity_leaderboards add column if not exists card_state jsonb not null default '{}'::jsonb;
create index if not exists idx_activity_leaderboards_due on activity_leaderboards (last_refreshed_at asc nulls first);
alter table activity_leaderboards enable row level security;

-- Role of the most active member: one row per server and kind (chat or voice) with the role, who has it now and the week it was last given for (the first day of that week).
-- The role goes to the number 1 of the week that just ended (weekly ranking of activity_members), so it follows !statsconfig and !stats privacy too.
create table if not exists activity_top_roles (
  guild_id          text not null references guilds(guild_id) on delete cascade,
  kind              text not null check (kind in ('chat', 'voice')),
  role_id           text not null,
  holder_id         text,
  awarded_week      text,
  last_checked_at   timestamptz,
  last_error        text,
  created_at        timestamptz not null default now(),
  primary key (guild_id, kind)
);
alter table activity_top_roles enable row level security;

create or replace function increment_member_flow(p_guild_id text, p_day date, p_joins integer, p_leaves integer, p_invited integer)
returns void language plpgsql as $$
begin
  insert into member_flow (guild_id, day, joins, leaves, invited) values (p_guild_id, p_day, p_joins, p_leaves, p_invited)
  on conflict (guild_id, day) do update
    set joins = member_flow.joins + excluded.joins, leaves = member_flow.leaves + excluded.leaves, invited = member_flow.invited + excluded.invited;
end;
$$;

create or replace function increment_activity_hourly(p_guild_id text, p_day date, p_hour integer, p_messages integer, p_voice_seconds integer)
returns void language plpgsql as $$
begin
  insert into activity_hourly (guild_id, day, hour, messages, voice_seconds) values (p_guild_id, p_day, p_hour, p_messages, p_voice_seconds)
  on conflict (guild_id, day, hour) do update
    set messages = activity_hourly.messages + excluded.messages, voice_seconds = activity_hourly.voice_seconds + excluded.voice_seconds;
end;
$$;

create or replace function increment_activity_member(p_guild_id text, p_day date, p_user_id text, p_messages integer, p_voice_seconds integer)
returns void language plpgsql as $$
begin
  insert into activity_members (guild_id, day, user_id, messages, voice_seconds) values (p_guild_id, p_day, p_user_id, p_messages, p_voice_seconds)
  on conflict (guild_id, day, user_id) do update
    set messages = activity_members.messages + excluded.messages, voice_seconds = activity_members.voice_seconds + excluded.voice_seconds;
end;
$$;

-- Global stats page: the totals of every server, and a ranking of the servers that chose to be in it.
-- A server is only named in the ranking when it turns this on in the dashboard; the totals never name anyone.
alter table guilds add column if not exists global_stats_visible boolean not null default false;
-- Every server is in the ranking unless it hides itself (the older `global_stats_visible` is no longer read).
alter table guilds add column if not exists global_stats_hidden boolean not null default false;

-- People who chose to appear in the user ranking (`!globalranking on`). Being here is the choice; nobody is added without it.
create table if not exists global_stats_users (
  user_id    text primary key,
  created_at timestamptz not null default now()
);
alter table global_stats_users enable row level security;

-- Everyone can appear in the user ranking unless they hide themselves (`!globalranking off`). This replaces the table above.
create table if not exists global_stats_hidden_users (
  user_id    text primary key,
  created_at timestamptz not null default now()
);
alter table global_stats_hidden_users enable row level security;

-- `main`, rewritten every minute by the bot with what the public stats page shows, and `history`, rewritten at most every 10 minutes with one
-- entry for each of the last 120 days (GMT-5): { days: [{ day, servers, members, messages, reactions, voiceSeconds, estimated? }], updatedAt }.
-- Nothing else stores the servers and members of a past day, so the bot keeps them inside the `history` row itself.
create table if not exists global_stats (
  id         text primary key,
  data       jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table global_stats enable row level security;

-- Mass role assign/remove across every member matching a set of filters, run once in the
-- background by the bot (not instant, potentially thousands of Discord API calls). Only one
-- pending/running job per guild is enforced in application code, not here.
create table if not exists bulk_role_jobs (
  id                 bigserial primary key,
  guild_id           text not null references guilds(guild_id) on delete cascade,
  action             text not null check (action in ('add', 'remove')),
  target_role_id     text not null,
  member_type        text not null default 'all' check (member_type in ('all', 'bots', 'humans')),
  filter_role_ids    text[] not null default '{}',
  filter_mode        text not null default 'any' check (filter_mode in ('any', 'all')),
  filter_exclude     boolean not null default false,
  joined_before      timestamptz,
  joined_after       timestamptz,
  notify_channel_id  text,
  status             text not null default 'pending' check (status in ('pending', 'running', 'completed', 'cancelled', 'failed')),
  total_members      integer not null default 0,
  processed_members  integer not null default 0,
  success_count      integer not null default 0,
  error_count        integer not null default 0,
  error_message      text,
  started_by         text not null,
  created_at         timestamptz not null default now(),
  finished_at        timestamptz
);

create index if not exists idx_bulk_role_jobs_guild on bulk_role_jobs(guild_id);
create index if not exists idx_bulk_role_jobs_active on bulk_role_jobs(guild_id) where status in ('pending', 'running');

alter table bulk_role_jobs enable row level security;

-- Bulk role jobs, second round: previews (dry runs), a reason for the audit log, filters by number of roles and by pending members,
-- a cursor so a job that was interrupted (a restart) goes on where it was, pause, a code for why it failed (the dashboard translates it)
-- and the message of Discord where a job started from a command shows its progress.
alter table bulk_role_jobs add column if not exists dry_run boolean not null default false;
alter table bulk_role_jobs add column if not exists reason text;
alter table bulk_role_jobs add column if not exists min_roles integer;
alter table bulk_role_jobs add column if not exists max_roles integer;
alter table bulk_role_jobs add column if not exists skip_pending boolean not null default false;
alter table bulk_role_jobs add column if not exists skipped_count integer not null default 0;
alter table bulk_role_jobs add column if not exists cursor_id text;
alter table bulk_role_jobs add column if not exists started_at timestamptz;
alter table bulk_role_jobs add column if not exists paused boolean not null default false;
alter table bulk_role_jobs add column if not exists error_code text;
alter table bulk_role_jobs add column if not exists source text not null default 'dashboard';
alter table bulk_role_jobs add column if not exists progress_channel_id text;
alter table bulk_role_jobs add column if not exists progress_message_id text;

-- Custom numeric authorization system (0-100), layered on top of Discord's own permissions,
-- not a replacement for them. A "group" is a named bucket of users and/or roles sharing one
-- level. A member's effective level is the highest level among every group they belong to
-- (directly as a user, or via any of their roles), falling back to the guild's base/@everyone
-- group. Server owner and anyone with Administrator always bypass this entirely (checked in
-- code, not stored here) so a misconfigured level can never lock out the people who can fix it.
create table if not exists permission_groups (
  id         bigserial primary key,
  guild_id   text not null references guilds(guild_id) on delete cascade,
  name       text not null,
  level      integer not null default 0 check (level between 0 and 100),
  is_base    boolean not null default false,
  created_at timestamptz not null default now(),
  unique (guild_id, name)
);
create index if not exists idx_permission_groups_guild on permission_groups(guild_id);
alter table permission_groups enable row level security;

create table if not exists permission_group_members (
  id           bigserial primary key,
  group_id     bigint not null references permission_groups(id) on delete cascade,
  subject_type text not null check (subject_type in ('user', 'role')),
  subject_id   text not null,
  unique (group_id, subject_type, subject_id)
);
create index if not exists idx_permission_group_members_group on permission_group_members(group_id);
alter table permission_group_members enable row level security;

-- Required level to run a command, per guild. Commands with no row here default to level 0
-- (open to everyone, same as today, this feature is purely opt-in).
create table if not exists command_permission_levels (
  guild_id       text not null references guilds(guild_id) on delete cascade,
  command_name   text not null,
  required_level integer not null default 0 check (required_level between 0 and 100),
  updated_at     timestamptz not null default now(),
  primary key (guild_id, command_name)
);
alter table command_permission_levels enable row level security;

-- Who changed what in the custom permission system, and when. Nothing enforces anything off
-- this table, it's pure accountability so multiple staff editing levels can see each other's
-- history instead of silently overwriting one another.
create table if not exists permission_audit_log (
  id          bigserial primary key,
  guild_id    text not null references guilds(guild_id) on delete cascade,
  actor_id    text not null,
  actor_name  text not null,
  action      text not null,
  summary     text not null,
  created_at  timestamptz not null default now()
);
create index if not exists idx_permission_audit_log_guild on permission_audit_log(guild_id, created_at desc);
alter table permission_audit_log enable row level security;

-- per cooldown period, no external infra needed. `last_given_at` tracks when THIS user last
-- gave a point to someone else (their own giving cooldown), separate from `points` (what
-- others have given them) — the same row serves both roles.
create table if not exists reputation_config (
  guild_id       text primary key references guilds(guild_id) on delete cascade,
  enabled        boolean not null default true,
  cooldown_hours integer not null default 24 check (cooldown_hours >= 0)
);
alter table reputation_config enable row level security;

create table if not exists reputation (
  guild_id      text not null references guilds(guild_id) on delete cascade,
  user_id       text not null,
  points        integer not null default 0,
  last_given_at timestamptz,
  primary key (guild_id, user_id)
);
create index if not exists idx_reputation_guild_points on reputation(guild_id, points desc);
alter table reputation enable row level security;

-- Who may give reputation and where, set from the dashboard: `giver_role_ids` (empty = everyone), `blocked_role_ids` (members with one
-- of these roles can neither give nor receive), `channel_ids` (empty = every channel), and `rewards`, roles given at a number of
-- points ([{ "points": 10, "role_id": "..." }], kept when the points are reset).
alter table reputation_config add column if not exists giver_role_ids text[] not null default '{}';
alter table reputation_config add column if not exists blocked_role_ids text[] not null default '{}';
alter table reputation_config add column if not exists channel_ids text[] not null default '{}';
alter table reputation_config add column if not exists rewards jsonb not null default '[]'::jsonb;

-- Every point given, for the dashboard's "Recent reputation" list (rows older than 90 days are pruned when new ones come in).
create table if not exists reputation_log (
  id          bigserial primary key,
  guild_id    text not null references guilds(guild_id) on delete cascade,
  giver_id    text not null,
  receiver_id text not null,
  channel_id  text,
  created_at  timestamptz not null default now()
);
create index if not exists idx_reputation_log_guild_time on reputation_log(guild_id, created_at desc);
alter table reputation_log enable row level security;

-- /poll: a button-voted poll. `options` is the ordered list of choice labels; a user's vote is
-- their chosen index into that array. One row in poll_votes per (poll, user) so re-voting just
-- changes their choice instead of stacking votes.
create table if not exists polls (
  id           bigserial primary key,
  guild_id     text not null references guilds(guild_id) on delete cascade,
  channel_id   text not null,
  message_id   text not null,
  creator_id   text not null,
  question     text not null,
  options      jsonb not null,
  image        text,
  multi        boolean not null default false,
  ends_at      timestamptz,
  closed       boolean not null default false,
  created_at   timestamptz not null default now()
);
create index if not exists idx_polls_message on polls(message_id);
create index if not exists idx_polls_due on polls(ends_at) where not closed and ends_at is not null;
alter table polls enable row level security;
alter table polls add column if not exists image text;

create table if not exists poll_votes (
  poll_id  bigint not null references polls(id) on delete cascade,
  user_id  text not null,
  choices  integer[] not null,
  voted_at timestamptz not null default now(),
  primary key (poll_id, user_id)
);
alter table poll_votes enable row level security;

-- Roleplay response controls and counters. A response is claimed by request_id
-- so two fast button clicks cannot double-count the same interaction.
create table if not exists roleplay_counters (
  guild_id  text not null references guilds(guild_id) on delete cascade,
  user_id   text not null,
  action    text not null,
  count     integer not null default 0 check (count >= 0),
  primary key (guild_id, user_id, action)
);
create index if not exists idx_roleplay_counters_user on roleplay_counters(guild_id, user_id);
alter table roleplay_counters enable row level security;

create table if not exists roleplay_responses (
  request_id  text primary key,
  guild_id    text not null references guilds(guild_id) on delete cascade,
  message_id  text not null,
  channel_id  text not null,
  actor_id    text not null,
  target_id   text not null,
  action      text not null,
  response    text not null check (response in ('accepted', 'rejected')),
  created_at  timestamptz not null default now()
);
create unique index if not exists idx_roleplay_responses_message on roleplay_responses(message_id);
create index if not exists idx_roleplay_responses_guild on roleplay_responses(guild_id, created_at desc);
alter table roleplay_responses enable row level security;

create or replace function record_roleplay_response(
  p_request_id text,
  p_guild_id text,
  p_message_id text,
  p_channel_id text,
  p_actor_id text,
  p_target_id text,
  p_action text,
  p_response text
)
returns table (claimed boolean, counter_value integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  next_count integer;
begin
  if p_response not in ('accepted', 'rejected') then
    raise exception 'Invalid roleplay response type';
  end if;
  if p_action !~ '^[a-z][a-z0-9_-]{0,31}$' then
    raise exception 'Invalid roleplay action';
  end if;

  insert into roleplay_responses (request_id, guild_id, message_id, channel_id, actor_id, target_id, action, response)
  values (p_request_id, p_guild_id, p_message_id, p_channel_id, p_actor_id, p_target_id, p_action, p_response)
  on conflict (request_id) do nothing;

  if not found then
    return query select false, 0;
    return;
  end if;

  if p_response = 'accepted' then
    insert into roleplay_counters (guild_id, user_id, action, count)
    values (p_guild_id, p_target_id, p_action, 1)
    on conflict (guild_id, user_id, action)
    do update set count = roleplay_counters.count + 1
    returning roleplay_counters.count into next_count;

    insert into roleplay_counters (guild_id, user_id, action, count)
    values (p_guild_id, p_actor_id, p_action, 1)
    on conflict (guild_id, user_id, action)
    do update set count = roleplay_counters.count + 1;
  else
    insert into roleplay_counters (guild_id, user_id, action, count)
    values (p_guild_id, p_actor_id, 'slap', 1)
    on conflict (guild_id, user_id, action)
    do update set count = roleplay_counters.count + 1
    returning roleplay_counters.count into next_count;
  end if;

  return query select true, next_count;
end;
$$;

-- Custom messages (saved embed templates) for moderation: what a sanctioned member receives in a DM, what is posted
-- where the command was used, and what goes to the sanctions log. `type` is a sanction type, or `default` for the ones
-- that have no template of their own.
create table if not exists sanction_templates (
  guild_id       text not null references guilds(guild_id) on delete cascade,
  type           text not null check (type in ('default', 'ban', 'hardban', 'tempban', 'softban', 'unban', 'kick', 'mute', 'tempmute', 'unmute', 'warn', 'jail', 'unjail')),
  dm_template    text,
  reply_template text,
  log_template   text,
  updated_at     timestamptz not null default now(),
  primary key (guild_id, type)
);
alter table sanction_templates drop constraint if exists sanction_templates_type_check;
alter table sanction_templates add constraint sanction_templates_type_check
  check (type in ('default', 'ban', 'hardban', 'tempban', 'softban', 'unban', 'kick', 'mute', 'tempmute', 'unmute', 'warn', 'jail', 'unjail'));
alter table sanction_templates enable row level security;

-- Custom messages for the starboard repost, the giveaway announcements, verification and bump.
alter table starboards add column if not exists embed_template text;
alter table giveaway_config add column if not exists winner_embed_template text;
alter table giveaway_config add column if not exists deny_embed_template text;
alter table giveaway_config add column if not exists claim_time_embed_template text;
alter table giveaway_config add column if not exists claim_time_over_embed_template text;
alter table giveaway_config add column if not exists accept_embed_template text;
alter table giveaway_config add column if not exists no_entries_embed_template text;

-- Saved embeds (embed_templates names) for verification and bump messages.
alter table verification_config add column if not exists prompt_embed_template text;
alter table verification_config add column if not exists verified_embed_template text;
-- The checks a server asks on top of the captcha (Tor, alt accounts, the Discord account, the email code): see utils/verifyChecks.js for the shape. Empty means none.
alter table verification_config add column if not exists checks jsonb not null default '{}'::jsonb;
-- What the alt check compares: keyed hashes of the connection and of the email of each member who verified (never the IP or the email), kept 90 days.
create table if not exists verification_signals (
  guild_id   text not null references guilds(guild_id) on delete cascade,
  user_id    text not null,
  ip_hash    text,
  email_hash text,
  seen_at    timestamptz not null default now(),
  primary key (guild_id, user_id)
);
create index if not exists verification_signals_ip_idx on verification_signals (guild_id, ip_hash) where ip_hash is not null;
create index if not exists verification_signals_email_idx on verification_signals (guild_id, email_hash) where email_hash is not null;
create index if not exists verification_signals_seen_idx on verification_signals (seen_at);
alter table verification_signals enable row level security;
alter table bump_reminders add column if not exists thankyou_embed_template text;
alter table bump_reminders add column if not exists reminder_embed_template text;
-- Leveling v2: rank card, anti-abuse rules, XP events, daily bonus and streaks, weekly and monthly rankings.
alter table level_config add column if not exists rank_style text not null default 'card' check (rank_style in ('card', 'embed', 'both'));
alter table level_config add column if not exists rank_card text;
alter table level_config add column if not exists notify_card text;
alter table level_config add column if not exists voice_notify_card text;
-- A message shorter than this many characters (after links, mentions and spaces are removed) gives no XP.
alter table level_config add column if not exists min_message_chars integer not null default 3 check (min_message_chars between 0 and 200);
-- The same text again within a minute gives no XP.
alter table level_config add column if not exists anti_repeat boolean not null default true;
-- Voice XP only while at least this many people (not bots) are in the channel, and optionally not while muted.
-- It was 2 at first, so someone alone in a channel earned nothing and it looked broken; it is 1 now. A server that still has the
-- old 2 (the column's default is read to know this has not run yet) is moved to 1 once, and can set 2 again from Rules and events.
alter table level_config add column if not exists voice_min_members integer not null default 1 check (voice_min_members between 1 and 20);
do $$
begin
  if (select column_default from information_schema.columns where table_schema = current_schema() and table_name = 'level_config' and column_name = 'voice_min_members') = '2' then
    alter table level_config alter column voice_min_members set default 1;
    update level_config set voice_min_members = 1 where voice_min_members = 2;
  end if;
end
$$;
alter table level_config add column if not exists voice_ignore_muted boolean not null default false;
-- The share of the voice XP (0 to 100) someone earns while they are the only person in the channel. 100 changes nothing. It only matters
-- when "people needed in voice" is 1; with more, being alone earns nothing at all.
alter table level_config add column if not exists voice_alone_percent integer not null default 100 check (voice_alone_percent between 0 and 100);
-- The most XP a member can earn from messages in one day (the day changes at midnight in Colombia). 0 turns the limit off.
alter table level_config add column if not exists daily_xp_cap integer not null default 0 check (daily_xp_cap between 0 and 1000000);
alter table level_users add column if not exists day_xp bigint not null default 0;
alter table level_users add column if not exists day_xp_on date;
-- Bonus XP for the first activity of each day, and extra per consecutive day (up to streak_max_days).
alter table level_config add column if not exists daily_bonus_xp integer not null default 0 check (daily_bonus_xp between 0 and 100000);
alter table level_config add column if not exists streak_bonus_xp integer not null default 0 check (streak_bonus_xp between 0 and 10000);
alter table level_config add column if not exists streak_max_days integer not null default 7 check (streak_max_days between 1 and 365);

alter table level_users add column if not exists last_active_day date;
alter table level_users add column if not exists streak integer not null default 0;
alter table level_users add column if not exists best_streak integer not null default 0;

-- Temporary XP multipliers with a start and an end, for all XP or only text or voice.
create table if not exists xp_events (
  id          bigserial primary key,
  guild_id    text not null references guilds(guild_id) on delete cascade,
  name        text not null,
  multiplier  numeric not null check (multiplier > 0 and multiplier <= 20),
  source      text not null default 'all' check (source in ('all', 'text', 'voice')),
  starts_at   timestamptz not null,
  ends_at     timestamptz not null check (ends_at > starts_at),
  created_by  text,
  created_at  timestamptz not null default now()
);
create index if not exists idx_xp_events_guild_time on xp_events(guild_id, ends_at);
alter table xp_events enable row level security;

-- XP earned in one week or month. The key changes with the period, so a new period starts empty by itself.
create table if not exists level_period_xp (
  guild_id    text not null references guilds(guild_id) on delete cascade,
  user_id     text not null,
  kind        text not null check (kind in ('week', 'month')),
  period_key  text not null,
  text_xp     bigint not null default 0,
  voice_xp    bigint not null default 0,
  primary key (guild_id, user_id, kind, period_key)
);
create index if not exists idx_level_period_board on level_period_xp(guild_id, kind, period_key, text_xp desc);
create index if not exists idx_level_period_voice_board on level_period_xp(guild_id, kind, period_key, voice_xp desc);
alter table level_period_xp enable row level security;

-- Adds XP to the week and month rows of a member in one statement.
create or replace function add_period_xp(
  p_guild_id  text,
  p_user_id   text,
  p_week_key  text,
  p_month_key text,
  p_text_xp   bigint,
  p_voice_xp  bigint
) returns void
language plpgsql
as $$
begin
  insert into level_period_xp (guild_id, user_id, kind, period_key, text_xp, voice_xp)
  values (p_guild_id, p_user_id, 'week', p_week_key, p_text_xp, p_voice_xp),
         (p_guild_id, p_user_id, 'month', p_month_key, p_text_xp, p_voice_xp)
  on conflict (guild_id, user_id, kind, period_key) do update
    set text_xp = level_period_xp.text_xp + excluded.text_xp,
        voice_xp = level_period_xp.voice_xp + excluded.voice_xp;
end;
$$;

-- Marks a member active today. Returns whether it is the first activity of the day and the streak after it.
create or replace function touch_level_streak(
  p_guild_id text,
  p_user_id  text,
  p_today    date
) returns table (new_day boolean, streak integer)
language plpgsql
as $$
declare
  v_last   date;
  v_streak integer;
begin
  select last_active_day, level_users.streak into v_last, v_streak
  from level_users where guild_id = p_guild_id and user_id = p_user_id for update;
  if not found then
    return query select false, 0;
    return;
  end if;
  if v_last = p_today then
    return query select false, v_streak;
    return;
  end if;
  v_streak := case when v_last = p_today - 1 then v_streak + 1 else 1 end;
  update level_users
    set last_active_day = p_today, streak = v_streak, best_streak = greatest(best_streak, v_streak)
    where guild_id = p_guild_id and user_id = p_user_id;
  return query select true, v_streak;
end;
$$;

-- Takes `p_gain` XP from a member's allowance for `p_today` and says how much of it fits under `p_cap` (the rest is lost). One statement at a
-- time per member, so two messages at once cannot both pass the limit.
create or replace function take_daily_xp(
  p_guild_id text,
  p_user_id  text,
  p_today    date,
  p_gain     bigint,
  p_cap      bigint
) returns bigint
language plpgsql
as $$
declare
  v_used    bigint;
  v_granted bigint;
begin
  update level_users
    set day_xp = case when day_xp_on = p_today then day_xp else 0 end, day_xp_on = p_today
    where guild_id = p_guild_id and user_id = p_user_id
    returning day_xp into v_used;
  if not found then
    return greatest(0, least(p_gain, p_cap));
  end if;
  v_granted := greatest(0, least(p_gain, p_cap - v_used));
  if v_granted > 0 then
    update level_users set day_xp = day_xp + v_granted where guild_id = p_guild_id and user_id = p_user_id;
  end if;
  return v_granted;
end;
$$;

-- Quest alerts: a message in a channel when a new Discord Quest appears (data from api.discordquest.com).
create table if not exists quest_config (
  guild_id       text primary key references guilds(guild_id) on delete cascade,
  enabled        boolean not null default false,
  channel_id     text,
  role_id        text,
  style          text not null default 'card' check (style in ('card', 'template')),
  embed_template text,
  reward_kinds   text[] not null default '{}',
  task_kinds     text[] not null default '{}',
  hide_sections  text[] not null default '{}',
  accent_color   integer,
  expiring_hours integer not null default 0 check (expiring_hours between 0 and 168),
  updated_at     timestamptz not null default now()
);
alter table quest_config enable row level security;
-- A thread under each alert, and the "method" message (how to complete quests) that can go in it or in a channel.
alter table quest_config add column if not exists auto_thread boolean not null default false;
alter table quest_config add column if not exists thread_name text;
alter table quest_config add column if not exists thread_ping boolean not null default false;
alter table quest_config add column if not exists thread_archive integer not null default 1440;
alter table quest_config add column if not exists method_enabled boolean not null default false;
alter table quest_config add column if not exists method_template text;
alter table quest_config add column if not exists method_text text;
alter table quest_config add column if not exists method_target text not null default 'thread';
alter table quest_config add column if not exists method_channel_id text;
alter table quest_config add column if not exists method_ping boolean not null default false;
-- A saved embed for each kind of reward (orbs, decoration, code, ingame, nitro): for the alert and for the method.
alter table quest_config add column if not exists type_templates jsonb not null default '{}'::jsonb;
alter table quest_config add column if not exists method_type_templates jsonb not null default '{}'::jsonb;

create table if not exists quest_seen (
  quest_id      text primary key,
  first_seen_at timestamptz not null default now(),
  expires_at    timestamptz
);
alter table quest_seen enable row level security;
-- A quest announced from the other lists because the main one had been silent for days (`via_fallback`). The last quest the main list had is what starts the wait.
alter table quest_seen add column if not exists via_fallback boolean not null default false;

create table if not exists quest_posts (
  guild_id   text not null references guilds(guild_id) on delete cascade,
  quest_id   text not null,
  kind       text not null check (kind in ('new', 'expiring')),
  message_id text,
  posted_at  timestamptz not null default now(),
  primary key (guild_id, quest_id, kind)
);
alter table quest_posts enable row level security;

-- The look (name and picture) of the messages Petto sends in some places, sent through a webhook the bot makes in the channel.
create table if not exists sender_identities (
  guild_id   text not null references guilds(guild_id) on delete cascade,
  feature    text not null check (feature in ('quests', 'welcome', 'leave', 'boost', 'sanctions', 'levelup', 'vanity')),
  name       text,
  avatar_url text,
  updated_at timestamptz not null default now(),
  primary key (guild_id, feature)
);
alter table sender_identities drop constraint if exists sender_identities_feature_check;
alter table sender_identities add constraint sender_identities_feature_check
  check (feature in ('quests', 'welcome', 'leave', 'boost', 'sanctions', 'levelup', 'vanity'));
alter table sender_identities enable row level security;

-- Partners: a partnership is counted when a Partner Manager posts the invite of another server in a partner channel and
-- it passes the requirements of the server. `partner_log` has one row per counted partnership (daily, weekly and total
-- numbers are counted from it); `messages` holds the replies a server changed (key -> { text, template }).
create table if not exists partner_config (
  guild_id         text primary key references guilds(guild_id) on delete cascade,
  enabled          boolean not null default false,
  channel_ids      text[] not null default '{}',
  manager_role_id  text,
  min_members      integer not null default 0 check (min_members between 0 and 10000000),
  min_age_days     integer not null default 0 check (min_age_days between 0 and 3650),
  cooldown_days    integer not null default 0 check (cooldown_days between 0 and 365),
  keep_original    boolean not null default true,
  react_emoji      text,
  messages         jsonb not null default '{}'::jsonb,
  updated_at       timestamptz not null default now()
);
alter table partner_config enable row level security;

create table if not exists partner_blacklist (
  guild_id         text not null references guilds(guild_id) on delete cascade,
  partner_guild_id text not null,
  note             text,
  created_at       timestamptz not null default now(),
  primary key (guild_id, partner_guild_id)
);
alter table partner_blacklist enable row level security;

-- Who was already welcomed as a Partner Manager, so the welcome works when Discord does not say what roles the member had before.
create table if not exists partner_welcomed (
  guild_id   text not null references guilds(guild_id) on delete cascade,
  user_id    text not null,
  created_at timestamptz not null default now(),
  primary key (guild_id, user_id)
);
alter table partner_welcomed enable row level security;

create table if not exists partner_log (
  id               bigserial primary key,
  guild_id         text not null references guilds(guild_id) on delete cascade,
  manager_id       text not null,
  partner_guild_id text not null,
  partner_name     text,
  members          integer,
  invite_code      text,
  channel_id       text,
  message_id       text,
  created_at       timestamptz not null default now()
);
create index if not exists idx_partner_log_guild_time on partner_log (guild_id, created_at desc);
create index if not exists idx_partner_log_manager on partner_log (guild_id, manager_id, created_at desc);
create index if not exists idx_partner_log_partner on partner_log (guild_id, partner_guild_id, created_at desc);
alter table partner_log enable row level security;

-- Button responders and panels: a responder is a button (or a choice of a menu) that answers with a private message and
-- gives, takes or toggles roles; a panel is the message that shows some of them, as buttons or as one dropdown menu.
create table if not exists button_responders (
  id                bigserial primary key,
  guild_id          text not null references guilds(guild_id) on delete cascade,
  name              text not null check (name ~ '^[a-z0-9_-]{1,60}$'),
  label             text not null default '' check (char_length(label) <= 80),
  emoji             text,
  style             text not null default 'secondary' check (style in ('primary', 'secondary', 'success', 'danger')),
  reply             text not null default '' check (char_length(reply) <= 2000),
  reply_template    text,
  give_role_ids     text[] not null default '{}',
  remove_role_ids   text[] not null default '{}',
  required_role_ids text[] not null default '{}',
  toggle            boolean not null default false,
  created_by        text,
  created_at        timestamptz not null default now(),
  unique (guild_id, name)
);
alter table button_responders enable row level security;
-- What a button can do to the message it is on, and where its answer can go.
alter table button_responders add column if not exists delete_message boolean not null default false;
alter table button_responders add column if not exists react_emoji text;
alter table button_responders add column if not exists send_channel_id text;

create table if not exists component_panels (
  id             bigserial primary key,
  guild_id       text not null references guilds(guild_id) on delete cascade,
  name           text not null check (name ~ '^[a-z0-9_-]{1,60}$'),
  kind           text not null default 'buttons' check (kind in ('buttons', 'select')),
  content        text not null default '' check (char_length(content) <= 2000),
  embed_template text,
  responders     text[] not null default '{}',
  placeholder    text not null default '' check (char_length(placeholder) <= 100),
  exclusive      boolean not null default false,
  channel_id     text,
  message_id     text,
  created_at     timestamptz not null default now(),
  unique (guild_id, name)
);
alter table component_panels enable row level security;

-- Uploads: the messages with files posted in the channels a server chose are counted per member, for the numbers, the
-- ranking and the welcome of a new uploader (a role and a message).
create table if not exists upload_config (
  guild_id         text primary key references guilds(guild_id) on delete cascade,
  enabled          boolean not null default false,
  channel_ids      text[] not null default '{}',
  uploader_role_id text,
  welcome          jsonb not null default '{}'::jsonb,
  updated_at       timestamptz not null default now()
);
alter table upload_config enable row level security;

create table if not exists upload_log (
  id         bigserial primary key,
  guild_id   text not null references guilds(guild_id) on delete cascade,
  user_id    text not null,
  channel_id text not null,
  message_id text not null,
  files      integer not null default 1,
  created_at timestamptz not null default now(),
  unique (guild_id, message_id)
);
create index if not exists idx_upload_log_guild_time on upload_log (guild_id, created_at desc);
create index if not exists idx_upload_log_user on upload_log (guild_id, user_id, created_at desc);
alter table upload_log enable row level security;

-- Requests: members ask for something with `!request`, a card with buttons is posted for the staff to claim and finish.
-- A claimed request that is not finished in `completion_hours` goes back to open by itself.
create table if not exists request_config (
  guild_id         text primary key references guilds(guild_id) on delete cascade,
  enabled          boolean not null default false,
  channel_id       text,
  staff_role_id    text,
  ping_role_id     text,
  max_open         integer not null default 3 check (max_open between 1 and 25),
  completion_hours integer not null default 0 check (completion_hours between 0 and 720),
  messages         jsonb not null default '{}'::jsonb,
  updated_at       timestamptz not null default now()
);
alter table request_config enable row level security;

create table if not exists requests (
  id           bigserial primary key,
  guild_id     text not null references guilds(guild_id) on delete cascade,
  number       integer not null,
  user_id      text not null,
  content      text not null check (char_length(content) <= 1000),
  status       text not null default 'open' check (status in ('open', 'claimed', 'done', 'cancelled')),
  claimed_by   text,
  channel_id   text,
  message_id   text,
  created_at   timestamptz not null default now(),
  claimed_at   timestamptz,
  completed_at timestamptz,
  unique (guild_id, number)
);
create index if not exists idx_requests_guild_status on requests (guild_id, status, created_at desc);
create index if not exists idx_requests_user on requests (guild_id, user_id, status);
create index if not exists idx_requests_claimed on requests (status, claimed_at) where status = 'claimed';
alter table requests enable row level security;

-- Reviews and profiles: members rate each other from 1 to 5 stars (one review per pair, changed by sending it again), and
-- `!profile` shows the numbers of the member: uploads, requests, partnerships and the average rating.
create table if not exists profile_config (
  guild_id          text primary key references guilds(guild_id) on delete cascade,
  reviews_enabled   boolean not null default true,
  review_channel_id text,
  updated_at        timestamptz not null default now()
);
alter table profile_config enable row level security;

create table if not exists member_reviews (
  id          bigserial primary key,
  guild_id    text not null references guilds(guild_id) on delete cascade,
  target_id   text not null,
  reviewer_id text not null,
  stars       integer not null check (stars between 1 and 5),
  comment     text not null default '' check (char_length(comment) <= 300),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (guild_id, target_id, reviewer_id),
  check (target_id <> reviewer_id)
);
create index if not exists idx_member_reviews_target on member_reviews (guild_id, target_id, updated_at desc);
alter table member_reviews enable row level security;

-- Partners, more settings: a cooldown that can be hours (`cooldown_minutes`, used instead of `cooldown_days` when set), the
-- channel where a new Partner Manager is welcomed, and refusing NSFW servers or servers with some words in their profile.
alter table partner_config add column if not exists cooldown_minutes integer not null default 0 check (cooldown_minutes between 0 and 525600);
alter table partner_config add column if not exists welcome_channel_id text;
alter table partner_config add column if not exists block_nsfw boolean not null default false;
alter table partner_config add column if not exists blocked_keywords text[] not null default '{}';

-- Partners, uploads, reviews and requests, more settings:
--  - `milestone_rewards`: a role (and an optional message) for the members that reach a number of partnerships or uploads;
--    `milestone_awards` records which milestone each member was given, so none is given twice (the primary key is the claim).
--  - `partner_config.nickname_format`: the nickname format of the Partner Managers (`{name}` and `{count}`); null is off.
--  - `profile_config`: rules for reviews (minimum age of the account and time in the server, cooldown, comment length). Zero is off.
--  - `request_config.reminder_hours` and `requests.reminded_at`: one reminder for a request nobody claimed.
create table if not exists milestone_rewards (
  guild_id   text not null references guilds(guild_id) on delete cascade,
  kind       text not null check (kind in ('partner', 'upload')),
  count      integer not null check (count between 1 and 1000000),
  role_id    text not null,
  message    text check (message is null or char_length(message) <= 1000),
  created_at timestamptz not null default now(),
  primary key (guild_id, kind, count)
);
alter table milestone_rewards enable row level security;

create table if not exists milestone_awards (
  guild_id   text not null references guilds(guild_id) on delete cascade,
  kind       text not null check (kind in ('partner', 'upload')),
  user_id    text not null,
  count      integer not null,
  awarded_at timestamptz not null default now(),
  primary key (guild_id, kind, user_id, count)
);
alter table milestone_awards enable row level security;

alter table partner_config add column if not exists nickname_format text check (nickname_format is null or char_length(nickname_format) <= 64);

alter table profile_config add column if not exists min_account_days integer not null default 0 check (min_account_days between 0 and 3650);
alter table profile_config add column if not exists min_member_days integer not null default 0 check (min_member_days between 0 and 3650);
alter table profile_config add column if not exists cooldown_minutes integer not null default 0 check (cooldown_minutes between 0 and 525600);
alter table profile_config add column if not exists min_comment integer not null default 0 check (min_comment between 0 and 300);
alter table profile_config add column if not exists max_comment integer not null default 300 check (max_comment between 20 and 300);

alter table request_config add column if not exists reminder_hours integer not null default 0 check (reminder_hours between 0 and 720);
alter table requests add column if not exists reminded_at timestamptz;
create index if not exists idx_requests_unclaimed on requests (status, created_at) where status = 'open' and reminded_at is null;

-- Honeypot: what is posted in the bait channel. `default` is the warning panel Petto makes, `custom` is the text and/or the
-- saved embed below (with {honeypot.*} variables), `none` posts nothing.
alter table honeypots add column if not exists panel_mode text not null default 'default' check (panel_mode in ('default', 'custom', 'none'));
alter table honeypots add column if not exists panel_text text not null default '' check (char_length(panel_text) <= 2000);
alter table honeypots add column if not exists panel_template text;

-- What the dashboard needs to know about each server Petto is in, kept up to date by the bot so the web reads it from here
-- instead of asking Discord on every page. `channels` and `roles` have the shape of Discord's own API answers.
create table if not exists discord_guild_snapshots (
  guild_id     text primary key,
  name         text not null,
  icon         text,
  owner_id     text,
  member_count integer,
  channels     jsonb not null default '[]'::jsonb,
  roles        jsonb not null default '[]'::jsonb,
  updated_at   timestamptz not null default now()
);

-- The rest of what the dashboard asked Discord for on each page: the server banner, how many emojis and boosts it has, and how
-- the bot looks in it (its server nickname and server avatar).
-- The ids of the channels Discord shows the bot only in outline (it cannot view them): the dashboard says "no access" for a saved channel in this list, not "deleted".
alter table discord_guild_snapshots add column if not exists hidden_channels jsonb not null default '[]'::jsonb;
alter table discord_guild_snapshots add column if not exists banner text;
alter table discord_guild_snapshots add column if not exists emoji_count integer;
alter table discord_guild_snapshots add column if not exists premium_tier integer;
alter table discord_guild_snapshots add column if not exists boost_count integer;
alter table discord_guild_snapshots add column if not exists bot_nick text;
alter table discord_guild_snapshots add column if not exists bot_avatar text;
-- The server's custom emojis ([{ id, name, animated }]), so the dashboard's emoji pickers do not ask Discord for them.
alter table discord_guild_snapshots add column if not exists emojis jsonb not null default '[]'::jsonb;

-- A poll can use one of the server's saved Components V2 embeds as its design (with the {poll.*} variables); empty is the default card.
alter table polls add column if not exists embed_template text;

-- The people shown on the public team page. The owner edits them from the dashboard; the page keeps its own
-- list while this table is empty. Each position holds up to 100 people (the dashboard checks it).
-- The partners shown on the public Partners page of the website. The owner and the team edit them in the dashboard. While this
-- table has nothing in it the page shows its original list.
create table if not exists site_partners (
  id             bigserial primary key,
  kind           text not null default 'other' check (kind in ('hosting', 'servers', 'apps', 'bots', 'communities', 'other')),
  name           text not null,
  url            text not null,
  logo_url       text,
  icon           text,
  description_en text not null default '',
  description_es text not null default '',
  description_pt text not null default '',
  is_primary     boolean not null default false,
  visible        boolean not null default true,
  sort_order     integer not null default 0,
  created_at     timestamptz not null default now()
);
create index if not exists site_partners_order_idx on site_partners (kind, sort_order);
alter table site_partners enable row level security;

create table if not exists site_team (
  id bigserial primary key,
  position text not null,
  user_id text not null,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  unique (position, user_id)
);
create index if not exists site_team_position_idx on site_team (position, sort_order);

-- The feedback board of the website (petto.sbs/feedback): ideas, feedback and bugs that people write and vote on. Each post is also
-- published in the Petto server by the feedback bot (message ids below), and a vote with the like or dislike reaction there counts too.
create table if not exists feedback_posts (
  id                 bigserial primary key,
  user_id            text not null,
  username           text not null default '',
  avatar             text,
  kind               text not null default 'idea' check (kind in ('idea', 'feedback', 'bug')),
  title              text not null check (char_length(title) between 3 and 120),
  body               text not null default '' check (char_length(body) <= 4000),
  tags               text[] not null default '{}',
  status             text not null default 'open' check (status in ('open', 'planned', 'in_progress', 'done', 'declined')),
  status_note        text not null default '' check (char_length(status_note) <= 500),
  votes_up           integer not null default 0,
  votes_down         integer not null default 0,
  comments_count     integer not null default 0,
  discord_channel_id text,
  discord_message_id text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index if not exists feedback_posts_status_idx on feedback_posts (status, created_at desc);
create index if not exists feedback_posts_votes_idx on feedback_posts ((votes_up - votes_down) desc);
create index if not exists feedback_posts_user_idx on feedback_posts (user_id, created_at desc);
alter table feedback_posts enable row level security;

create table if not exists feedback_votes (
  post_id    bigint not null references feedback_posts(id) on delete cascade,
  user_id    text not null,
  value      smallint not null check (value in (1, -1)),
  created_at timestamptz not null default now(),
  primary key (post_id, user_id)
);
alter table feedback_votes enable row level security;

create table if not exists feedback_comments (
  id         bigserial primary key,
  post_id    bigint not null references feedback_posts(id) on delete cascade,
  user_id    text not null,
  username   text not null default '',
  avatar     text,
  body       text not null check (char_length(body) between 1 and 1000),
  staff      boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists feedback_comments_post_idx on feedback_comments (post_id, created_at);
alter table feedback_comments enable row level security;

-- The counters of a post follow its votes and comments, so a list never has to count them.
create or replace function feedback_refresh_counts() returns trigger language plpgsql as $$
declare
  v_post bigint := coalesce(new.post_id, old.post_id);
begin
  update feedback_posts set
    votes_up = (select count(*) from feedback_votes where post_id = v_post and value = 1),
    votes_down = (select count(*) from feedback_votes where post_id = v_post and value = -1),
    comments_count = (select count(*) from feedback_comments where post_id = v_post),
    updated_at = now()
  where id = v_post;
  return null;
end;
$$;
drop trigger if exists feedback_votes_counts on feedback_votes;
create trigger feedback_votes_counts after insert or update or delete on feedback_votes for each row execute function feedback_refresh_counts();
drop trigger if exists feedback_comments_counts on feedback_comments;
create trigger feedback_comments_counts after insert or delete on feedback_comments for each row execute function feedback_refresh_counts();

-- Vanity and Server Tag roles (moved here from the separate Vanity bot). A rule adds or removes a role when a member's
-- profile text (Custom Status, name, nickname) or their Server Tag matches. The grants say which rules justify a role right
-- now, and the state says whether the bot or a person put it on the member, so a role someone was given by hand is never
-- taken away.
create table if not exists vanity_rules (
  id          text primary key,
  guild_id    text not null references guilds(guild_id) on delete cascade,
  name        text not null,
  word        text not null,
  source      text not null check (source in ('username','global_name','guild_nickname','display_name','custom_status')),
  comparison  text not null check (comparison in ('equals','contains','starts_with','ends_with','regex')),
  role_id     text not null,
  action      text not null check (action in ('add_role','remove_role')),
  enabled     boolean not null default true,
  priority    integer not null default 0,
  normalization jsonb not null default '{"case_fold":true,"trim_space":true,"collapse_space":true}'::jsonb,
  created_by  text not null default '',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz
);
create unique index if not exists vanity_rules_guild_name_unique on vanity_rules (guild_id, name) where deleted_at is null;
create index if not exists vanity_rules_guild_enabled_idx on vanity_rules (guild_id, enabled);
alter table vanity_rules enable row level security;

create table if not exists guildtag_rules (
  id          text primary key,
  guild_id    text not null references guilds(guild_id) on delete cascade,
  name        text not null,
  condition   text not null check (condition in ('is_guild_id','is_not_guild_id','identity_enabled','identity_disabled','tag_equals','tag_not_equals')),
  value       text not null default '',
  role_id     text not null,
  action      text not null check (action in ('add_role','remove_role')),
  enabled     boolean not null default true,
  priority    integer not null default 0,
  created_by  text not null default '',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz
);
create unique index if not exists guildtag_rules_guild_name_unique on guildtag_rules (guild_id, name) where deleted_at is null;
create index if not exists guildtag_rules_guild_enabled_idx on guildtag_rules (guild_id, enabled);
alter table guildtag_rules enable row level security;

-- No foreign keys to Discord entities here on purpose: when a role or a member disappears, the record of what the bot did stays.
create table if not exists identity_role_grants (
  guild_id          text not null,
  user_id           text not null,
  role_id           text not null,
  rule_id           text not null,
  source_type       text not null check (source_type in ('vanity','guildtag')),
  action            text not null check (action in ('add_role','remove_role')),
  matched           boolean not null default false,
  bot_added_role    boolean not null default false,
  last_evaluated_at timestamptz not null default now(),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  primary key (guild_id, user_id, role_id, rule_id)
);
create index if not exists identity_role_grants_guild_user_idx on identity_role_grants (guild_id, user_id);
create index if not exists identity_role_grants_guild_role_idx on identity_role_grants (guild_id, role_id);
alter table identity_role_grants enable row level security;

create table if not exists identity_role_state (
  guild_id           text not null,
  user_id            text not null,
  role_id            text not null,
  bot_added_role     boolean not null default false,
  manual_marked      boolean not null default false,
  last_known_present boolean not null default false,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  primary key (guild_id, user_id, role_id)
);
create index if not exists identity_role_state_guild_user_idx on identity_role_state (guild_id, user_id);
alter table identity_role_state enable row level security;

create table if not exists identity_audit_events (
  id          bigserial primary key,
  event_type  text not null,
  dedupe_key  text not null,
  guild_id    text,
  actor_id    text,
  user_id     text,
  role_id     text,
  rule_id     text,
  source_type text,
  action      text,
  result      text,
  error       text,
  metadata    jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);
create unique index if not exists identity_audit_events_dedupe_unique on identity_audit_events (dedupe_key);
create index if not exists identity_audit_events_guild_created_idx on identity_audit_events (guild_id, created_at desc);
alter table identity_audit_events enable row level security;

-- The thank-you message of each source: where it goes, which saved embed it uses (a name from Embeds, empty for the plain
-- default) and whether it pings the member.
create table if not exists identity_notifications (
  guild_id    text not null references guilds(guild_id) on delete cascade,
  source_type text not null check (source_type in ('vanity','guildtag')),
  channel_id  text not null,
  embed_name  text not null default '',
  ping        text not null default 'user' check (ping in ('user','none')),
  updated_at  timestamptz not null default now(),
  primary key (guild_id, source_type)
);
alter table identity_notifications enable row level security;

-- The log of what the bot did with roles: one channel, the events that are on and, per event, an optional saved embed.
create table if not exists identity_logs (
  guild_id   text primary key references guilds(guild_id) on delete cascade,
  channel_id text not null,
  events     jsonb not null default '{}'::jsonb,
  embeds     jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table identity_logs enable row level security;

-- Settings of the Vanity rules of a server. `offline_mode` is what to do with a role when a member whose Custom Status a rule reads goes
-- offline or invisible (Discord then hides the status): `remove` takes it away (the default, also when there is no row) and `keep` leaves
-- the role as it is.
create table if not exists identity_settings (
  guild_id     text primary key references guilds(guild_id) on delete cascade,
  offline_mode text not null default 'remove' check (offline_mode in ('keep','remove')),
  updated_at   timestamptz not null default now()
);
alter table identity_settings enable row level security;

-- Rollout alerts (beta): a message in a channel when a Discord experiment appears or its rollout changes (data from a community
-- list of Discord's experiments). `kinds` and `events` filter what is sent; `min_change` ignores changes smaller than that many
-- percentage points; `include_unrolled` also announces experiments that have no rollout yet.
create table if not exists rollout_config (
  guild_id         text primary key references guilds(guild_id) on delete cascade,
  enabled          boolean not null default false,
  channel_id       text,
  role_id          text,
  style            text not null default 'card' check (style in ('card', 'template')),
  embed_template   text,
  kinds            text[] not null default '{}',
  events           text[] not null default '{}',
  min_change       numeric not null default 0 check (min_change >= 0 and min_change <= 100),
  include_unrolled boolean not null default false,
  hide_sections    text[] not null default '{}',
  accent_color     integer,
  type_templates   jsonb not null default '{}'::jsonb,
  updated_at       timestamptz not null default now()
);
alter table rollout_config enable row level security;

-- What was true of each experiment the last time the list was read, to tell what changed.
create table if not exists rollout_state (
  rollout_id text primary key,
  snapshot   jsonb not null,
  updated_at timestamptz not null default now()
);
alter table rollout_state enable row level security;

-- The rollout alerts waiting to be sent. A day with hundreds of changes goes out in order, a few messages at a time, instead of
-- all at once; `attempts` counts the tries of one that Discord refused, and `event_key` stops the same news from being queued twice.
create table if not exists rollout_queue (
  id         bigserial primary key,
  guild_id   text not null references guilds(guild_id) on delete cascade,
  event_key  text not null,
  event      jsonb not null,
  attempts   integer not null default 0,
  created_at timestamptz not null default now(),
  unique (guild_id, event_key)
);
create index if not exists rollout_queue_guild_idx on rollout_queue (guild_id, id);
alter table rollout_queue enable row level security;

-- The credits of the public Credits page (petto.sbs/credits): people, features, systems, data and tools that Petto owes something to.
-- The owner and the team edit them in the dashboard; while the table has nothing in it the page shows its original list.
create table if not exists site_credits (
  id             bigserial primary key,
  kind           text not null default 'other' check (kind in ('people', 'features', 'data', 'systems', 'tools', 'art', 'other')),
  name           text not null,
  url            text,
  logo_url       text,
  description_en text not null default '',
  description_es text not null default '',
  description_pt text not null default '',
  visible        boolean not null default true,
  sort_order     integer not null default 0,
  created_at     timestamptz not null default now()
);
create index if not exists site_credits_order_idx on site_credits (kind, sort_order);
alter table site_credits enable row level security;

-- The versions of the changelog that the team writes in the dashboard (Staff → Changelog), shown on petto.sbs/changelog and in its RSS feed next to the ones written in the
-- code of the website. `content` is { en, es, pt }, each { notices: [{ kind, title, text }], items: [markdown line] }. A version here replaces the one of the same number in the
-- code; only `published` ones are shown.
create table if not exists site_changelog (
  version      text primary key,
  name         text not null default '',
  release_date date not null,
  published    boolean not null default false,
  content      jsonb not null default '{}'::jsonb,
  updated_by   text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
alter table site_changelog enable row level security;

-- ---------------------------------------------------------------------------
-- Levels, second round: the level-up message can answer the message that levelled the member up and delete itself, voice has reward
-- roles of its own, multipliers also work by category and can stack, a base multiplier for the whole server, who can earn XP, and a
-- message of its own for some levels. Everything has a default that keeps the old behavior.
-- ---------------------------------------------------------------------------
alter table level_config add column if not exists notify_reply boolean not null default true;
alter table level_config add column if not exists notify_delete_after integer not null default 0 check (notify_delete_after between 0 and 86400);
alter table level_config add column if not exists notify_ping boolean not null default true;
alter table level_config add column if not exists voice_notify_reply boolean not null default true;
alter table level_config add column if not exists voice_notify_delete_after integer not null default 0 check (voice_notify_delete_after between 0 and 86400);
alter table level_config add column if not exists voice_notify_ping boolean not null default true;
alter table level_config add column if not exists notify_milestones jsonb not null default '[]';
alter table level_config add column if not exists voice_notify_milestones jsonb not null default '[]';
alter table level_config add column if not exists xp_multiplier numeric not null default 1 check (xp_multiplier >= 0 and xp_multiplier <= 20);
alter table level_config add column if not exists multiplier_mode text not null default 'highest' check (multiplier_mode in ('highest', 'stack', 'sum'));
alter table level_config add column if not exists multiplier_cap numeric not null default 20 check (multiplier_cap >= 1 and multiplier_cap <= 100);
-- The vote boost (+10% XP for 12 hours for a member who voted for the bot): servers can turn it off. The dashboard writes this column.
alter table level_config add column if not exists vote_boost_enabled boolean not null default true;
alter table level_config add column if not exists no_xp_role_ids text[] not null default '{}';
-- Members who cannot earn XP and cannot be given any by hand (`/levels manage block`).
alter table level_config add column if not exists no_xp_user_ids text[] not null default '{}';
alter table level_config add column if not exists only_xp_role_ids text[] not null default '{}';
alter table level_config add column if not exists ignored_category_ids text[] not null default '{}';
alter table level_config add column if not exists voice_ignored_category_ids text[] not null default '{}';

-- Reward roles of the voice levels: the same table, with the kind of level they belong to.
alter table level_rewards add column if not exists source text not null default 'text';
alter table level_rewards drop constraint if exists level_rewards_source_check;
alter table level_rewards add constraint level_rewards_source_check check (source in ('text', 'voice'));
alter table level_rewards drop constraint if exists level_rewards_pkey;
create unique index if not exists idx_level_rewards_source_level on level_rewards(guild_id, source, level);

alter table level_multipliers drop constraint if exists level_multipliers_target_type_check;
alter table level_multipliers add constraint level_multipliers_target_type_check check (target_type in ('role', 'channel', 'category'));

-- ---------------------------------------------------------------------------
-- Giveaways with levels: a preset can ask for a level to enter (messages and/or voice) and give extra entries from some levels.
-- ---------------------------------------------------------------------------
alter table giveaway_presets add column if not exists min_level integer not null default 0 check (min_level between 0 and 10000);
alter table giveaway_presets add column if not exists min_voice_level integer not null default 0 check (min_voice_level between 0 and 10000);

create table if not exists giveaway_preset_levels (
  preset_id bigint not null references giveaway_presets(id) on delete cascade,
  source    text not null default 'text' check (source in ('text', 'voice')),
  level     integer not null check (level between 1 and 10000),
  entries   integer not null default 1 check (entries between 0 and 1000),
  primary key (preset_id, source, level)
);

alter table giveaway_preset_levels enable row level security;

alter table level_config add column if not exists reset_on_leave boolean not null default false;
-- `keep_xp` replaces reset_on_leave (which is not read any more): a member who leaves LOSES their XP unless the server turns this on. It is a new column so that every server,
-- the ones that already existed too, starts with the default (wipe); adding it needs no UPDATE, so nothing is overwritten when the bot starts again.
alter table level_config add column if not exists keep_xp boolean not null default false;
alter table level_config add column if not exists restore_roles boolean not null default true;

-- ---------------------------------------------------------------------------
-- Birthdays: each member saves their own in a server; Petto announces them, and can give a role for the day.
-- ---------------------------------------------------------------------------
create table if not exists birthdays (
  guild_id   text not null references guilds(guild_id) on delete cascade,
  user_id    text not null,
  month      smallint not null check (month between 1 and 12),
  day        smallint not null check (day between 1 and 31),
  year       smallint check (year is null or year between 1900 and 2100),
  created_at timestamptz not null default now(),
  primary key (guild_id, user_id)
);
create index if not exists idx_birthdays_guild_date on birthdays(guild_id, month, day);
alter table birthdays enable row level security;

create table if not exists birthday_config (
  guild_id           text primary key references guilds(guild_id) on delete cascade,
  enabled            boolean not null default false,
  channel_id         text,
  role_id            text,
  message            text not null default '{EMOJI} Happy birthday {user}! Have a great day!',
  embed_template     text,
  hour               smallint not null default 9 check (hour between 0 and 23),
  utc_offset_minutes integer not null default -300 check (utc_offset_minutes between -720 and 840),
  last_announced     date,
  updated_at         timestamptz not null default now()
);
alter table birthday_config enable row level security;

-- The birthday role is taken back a day later; this remembers who has it and until when.
create table if not exists birthday_roles (
  guild_id  text not null references guilds(guild_id) on delete cascade,
  user_id   text not null,
  role_id   text not null,
  remove_at timestamptz not null,
  primary key (guild_id, user_id)
);
create index if not exists idx_birthday_roles_due on birthday_roles(remove_at);
alter table birthday_roles enable row level security;

-- ---------------------------------------------------------------------------
-- Public leaderboard page of a server (petto.sbs/lb/<name>): off until the server turns it on.
-- ---------------------------------------------------------------------------
alter table level_config add column if not exists leaderboard_public boolean not null default false;
alter table level_config add column if not exists leaderboard_slug text check (leaderboard_slug is null or leaderboard_slug ~ '^[a-z0-9][a-z0-9-]{1,31}$');
alter table level_config add column if not exists leaderboard_join_url text;
create unique index if not exists idx_level_config_leaderboard_slug on level_config(leaderboard_slug) where leaderboard_slug is not null;

-- ---------------------------------------------------------------------------
-- Monkeyboard: the starboard's opposite. The same rules, with its own channel, emoji (🐒) and posts.
-- ---------------------------------------------------------------------------
create table if not exists monkeyboards (
  guild_id            text primary key references guilds(guild_id) on delete cascade,
  channel_id          text,
  threshold           integer not null default 3 check (threshold between 1 and 100),
  emoji               text not null default '🐒',
  selfstar            boolean not null default false,
  color               integer not null default 9132587,
  timestamp           boolean not null default true,
  jumpurl             boolean not null default true,
  attachments         boolean not null default true,
  ignored_channel_ids text[] not null default '{}',
  ignored_role_ids    text[] not null default '{}',
  ignored_user_ids    text[] not null default '{}',
  embed_template      text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create table if not exists monkeyboard_entries (
  guild_id             text not null references guilds(guild_id) on delete cascade,
  source_message_id    text not null,
  starboard_message_id text not null,
  count                integer not null default 0,
  updated_at           timestamptz not null default now(),
  primary key (guild_id, source_message_id)
);

create index if not exists idx_monkeyboard_entries_guild on monkeyboard_entries(guild_id);

alter table monkeyboards enable row level security;
alter table monkeyboard_entries enable row level security;

-- ---------------------------------------------------------------------------
-- History of names and nicknames: what a person has shown, newest first. Each person can turn it off and clear it.
-- (It used to hold avatars too, with a copy of each picture in profile_history_images; Petto no longer keeps them. Existing rows are removed only by
-- scripts/purge-avatar-history.js, which the owner runs by hand, so the `avatar` kind stays allowed here and the old table is left alone.)
-- ---------------------------------------------------------------------------
create table if not exists identity_history (
  id        bigserial primary key,
  user_id   text not null,
  guild_id  text,
  kind      text not null check (kind in ('avatar', 'name', 'nickname')),
  value     text not null,
  seen_at   timestamptz not null default now()
);
create index if not exists idx_identity_history_user_kind on identity_history(user_id, kind, seen_at desc);
alter table identity_history enable row level security;

create table if not exists identity_history_optout (
  user_id    text primary key,
  created_at timestamptz not null default now()
);
alter table identity_history_optout enable row level security;

-- How a server verifies new members: the Cloudflare check, the letters of a picture, or both.
alter table verification_config add column if not exists method text not null default 'turnstile';
alter table verification_config drop constraint if exists verification_config_method_check;
alter table verification_config add constraint verification_config_method_check check (method in ('turnstile', 'letters', 'both', 'discord', 'email'));
-- Whether the DM with the way to verify goes to a member who joins (off only counts when the server has a panel in a channel: utils/verifyMethod.js, sendsJoinDm).
alter table verification_config add column if not exists dm_on_join boolean not null default true;

-- The verification panel: a message with the buttons to verify, in a channel the unverified role can see.
alter table verification_config add column if not exists panel_channel_id text;
alter table verification_config add column if not exists panel_message_id text;
alter table verification_config add column if not exists panel_posted_channel_id text;
-- An optional picture shown at the top of the verification panel (an https link; the panel has none when it is empty).
alter table verification_config add column if not exists panel_image_url text;

-- Suggestions: members suggest things, the server votes with two buttons and the staff answers.
create table if not exists suggestion_config (
  guild_id        text primary key references guilds(guild_id) on delete cascade,
  enabled         boolean not null default false,
  channel_id      text,
  listen_channel  boolean not null default false,
  allow_command   boolean not null default true,
  up_emoji        text not null default '<:Pe_nerdSuccess:1559577139328847963>',
  down_emoji      text not null default '<:Pe_nerdError:1559577090586841188>',
  thread          boolean not null default true,
  thread_name     text not null default 'Thread for suggestion {suggestion.id}',
  self_vote       boolean not null default true,
  dm_author       boolean not null default true,
  anonymous       boolean not null default false,
  staff_role_id   text,
  embed_template  text,
  status_colors     boolean not null default true,
  color_pending     integer not null default 16766307,
  color_approved    integer not null default 10873466,
  color_denied      integer not null default 16739179,
  color_considering integer not null default 16758892,
  color_implemented integer not null default 16224179,
  updated_at      timestamptz not null default now()
);
alter table suggestion_config add column if not exists status_colors boolean not null default true;
alter table suggestion_config alter column status_colors set default true;
alter table suggestion_config alter column color_implemented set default 16224179;
alter table suggestion_config alter column up_emoji set default '<:Pe_nerdSuccess:1559577139328847963>';
alter table suggestion_config alter column down_emoji set default '<:Pe_nerdError:1559577090586841188>';
update suggestion_config set up_emoji = '<:Pe_nerdSuccess:1559577139328847963>' where up_emoji = '✅';
update suggestion_config set down_emoji = '<:Pe_nerdError:1559577090586841188>' where down_emoji = '❌';
update suggestion_config set status_colors = true where status_colors = false;
alter table suggestion_config enable row level security;

create table if not exists suggestions (
  id            text primary key,
  guild_id      text not null references guilds(guild_id) on delete cascade,
  number        integer not null,
  channel_id    text,
  message_id    text,
  thread_id     text,
  author_id     text not null,
  content       text not null,
  image_url     text,
  status        text not null default 'pending' check (status in ('pending', 'approved', 'denied', 'considering', 'implemented')),
  status_reason text,
  status_by     text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists idx_suggestions_guild on suggestions(guild_id, number desc);
create index if not exists idx_suggestions_author on suggestions(guild_id, author_id);
alter table suggestions enable row level security;

create table if not exists suggestion_votes (
  suggestion_id text not null references suggestions(id) on delete cascade,
  user_id       text not null,
  vote          smallint not null check (vote in (1, -1)),
  primary key (suggestion_id, user_id)
);
alter table suggestion_votes enable row level security;

create table if not exists suggestion_blocks (
  guild_id   text not null references guilds(guild_id) on delete cascade,
  user_id    text not null,
  blocked_by text,
  created_at timestamptz not null default now(),
  primary key (guild_id, user_id)
);
alter table suggestion_blocks enable row level security;


-- ---------------------------------------------------------------------------
-- Counting: a channel where members count one number after the other
-- ---------------------------------------------------------------------------
create table if not exists counting_config (
  guild_id        text primary key references guilds(guild_id) on delete cascade,
  enabled         boolean not null default false,
  channel_id      text,
  current_number  integer not null default 0,
  last_user_id    text,
  last_message_id text,
  high_score      integer not null default 0,
  total_correct   integer not null default 0,
  total_wrong     integer not null default 0,
  start_number    integer not null default 0,
  allow_double    boolean not null default false,
  math            boolean not null default true,
  reset_on_wrong  boolean not null default true,
  delete_wrong    boolean not null default false,
  announce_edits  boolean not null default true,
  react_ok        text not null default '✅',
  react_bad       text not null default '❌',
  react_record    text not null default '🏆',
  saves           integer not null default 0,
  saves_max       integer not null default 0,
  save_every      integer not null default 100,
  milestone_every integer not null default 100,
  record_every    integer not null default 100,
  wrong_role_id   text,
  wrong_role_minutes integer not null default 60,
  top_role_id     text,
  top_user_id     text,
  top_correct     integer not null default 0,
  alert_seconds   integer not null default 30,
  updated_at      timestamptz not null default now()
);
alter table counting_config add column if not exists record_every integer not null default 100;
alter table counting_config add column if not exists wrong_role_id text;
alter table counting_config add column if not exists wrong_role_minutes integer not null default 60;
alter table counting_config add column if not exists top_role_id text;
alter table counting_config add column if not exists top_user_id text;
alter table counting_config add column if not exists top_correct integer not null default 0;
alter table counting_config add column if not exists alert_seconds integer not null default 30;
alter table counting_config enable row level security;

create table if not exists counting_users (
  guild_id   text not null references guilds(guild_id) on delete cascade,
  user_id    text not null,
  correct    integer not null default 0,
  wrong      integer not null default 0,
  best       integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (guild_id, user_id)
);
-- The role given to who gets a number wrong, and until when.
create table if not exists counting_roles (
  guild_id  text not null references guilds(guild_id) on delete cascade,
  user_id   text not null,
  role_id   text not null,
  remove_at timestamptz,
  primary key (guild_id, user_id)
);
alter table counting_roles enable row level security;

create index if not exists idx_counting_users_top on counting_users(guild_id, correct desc);
alter table counting_users enable row level security;

-- Confessions: members confess without a name, with or without the staff checking each one first.
create table if not exists confession_config (
  guild_id          text primary key references guilds(guild_id) on delete cascade,
  enabled           boolean not null default false,
  channel_id        text,
  review_channel_id text,
  require_review    boolean not null default false,
  allow_command     boolean not null default true,
  allow_images      boolean not null default true,
  allow_replies     boolean not null default true,
  keep_author       boolean not null default true,
  use_webhook       boolean not null default true,
  webhook_name      text not null default 'Anonymous',
  webhook_avatar    text,
  title             text not null default 'Anonymous confession #{confession.number}',
  footer            text not null default 'Confession ID: {confession.id}',
  color             integer not null default 10873466,
  button_label      text not null default 'Confess',
  reply_label       text not null default 'Reply anonymously',
  panel_text        text not null default 'Press the button and write it. Nobody will know it was you.',
  cooldown_seconds  integer not null default 60,
  staff_role_id     text,
  embed_template    text,
  panel_channel_id  text,
  panel_message_id  text,
  log_channel_id    text,
  updated_at        timestamptz not null default now()
);
alter table confession_config add column if not exists log_channel_id text;
-- The color of a confession is a soft pastel yellow now (16772761 = #ffee99); the old green default (10873466) that servers have saved moves with it.
alter table confession_config alter column color set default 16772761;
update confession_config set color = 16772761 where color = 10873466;

create table if not exists confessions (
  id                text primary key,
  guild_id          text not null references guilds(guild_id) on delete cascade,
  number            integer not null,
  author_id         text,
  content           text not null,
  image_url         text,
  status            text not null default 'pending',
  channel_id        text,
  message_id        text,
  thread_id         text,
  review_channel_id text,
  review_message_id text,
  reviewed_by       text,
  reply_to          text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
alter table confessions add column if not exists reply_to text;
create index if not exists confessions_guild_idx on confessions (guild_id, number desc);

create table if not exists confession_blocks (
  guild_id   text not null references guilds(guild_id) on delete cascade,
  user_id    text not null,
  blocked_by text,
  created_at timestamptz not null default now(),
  primary key (guild_id, user_id)
);

-- ── Appeals ──────────────────────────────────────────────────────────────
-- A public appeal site per server (petto.sbs/appeal/<guild id>): forms, submissions, the talk between staff and the member, brand and link preview.
-- Everything starts off: a server has no appeals until it turns them on.

create table if not exists appeal_config (
  guild_id            text primary key references guilds(guild_id) on delete cascade,
  enabled             boolean not null default false,
  greeting            text,
  language            text not null default 'en' check (language in ('en', 'es', 'pt-BR')),
  rejoin_invite_code  text,
  auto_invite         boolean not null default false,
  allow_server_id     boolean not null default true,
  punishment_types    text[] not null default '{ban,mute}',
  punishment_details  text[] not null default '{reason,duration}',
  punishment_source   text not null default 'both' check (punishment_source in ('petto', 'discord', 'both')),
  warns_max_age_days  integer not null default 30 check (warns_max_age_days between 1 and 3650),
  anonymous_messages  boolean not null default false,
  allow_replies       boolean not null default true,
  store_days          integer not null default 7 check (store_days between 1 and 365),
  submission_channel_id text,
  log_channel_id      text,
  auto_thread         boolean not null default false,
  thread_name         text not null default 'Appeal by {username}',
  ping_role_ids       text[] not null default '{}',
  messages            jsonb not null default '{}'::jsonb,
  brand               jsonb not null default '{}'::jsonb,
  embed               jsonb not null default '{}'::jsonb,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create table if not exists appeal_forms (
  id                 bigserial primary key,
  guild_id           text not null references guilds(guild_id) on delete cascade,
  name               text not null check (char_length(name) between 1 and 80),
  icon               text,
  short_description  text,
  description        text,
  status             text not null default 'draft' check (status in ('draft', 'live')),
  position           integer not null default 0,
  requirement_types  text[] not null default '{}',
  block_on_reject    text not null default 'none' check (block_on_reject in ('none', 'day', 'week', 'month', 'forever')),
  generate_invite    boolean not null default false,
  sections           jsonb not null default '[]'::jsonb,
  messages           jsonb not null default '{}'::jsonb,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index if not exists idx_appeal_forms_guild on appeal_forms(guild_id, position);
-- The number of an appeal form inside its server (#1, #2...), the one the public appeal site puts in the address of a form
-- (petto.sbs/appeal/<server>/form/<number>). `id` is shared by every server and stays internal. Filled in once for the forms that
-- exist, in creation order per server, and given by the database to every new form (also when the dashboard inserts the row).
alter table appeal_forms add column if not exists number integer;
update appeal_forms f
   set number = n.position + coalesce((select max(x.number) from appeal_forms x where x.guild_id = f.guild_id and x.number is not null), 0)
  from (select id, row_number() over (partition by guild_id order by id)::integer as position from appeal_forms where number is null) n
 where f.id = n.id and f.number is null;
create or replace function appeal_forms_assign_number() returns trigger
language plpgsql as $$
begin
  perform pg_advisory_xact_lock(hashtext('appeal_forms.number:' || new.guild_id));
  select coalesce(max(number), 0) + 1 into new.number from appeal_forms where guild_id = new.guild_id;
  return new;
end;
$$;
drop trigger if exists appeal_forms_assign_number on appeal_forms;
create trigger appeal_forms_assign_number before insert on appeal_forms for each row execute function appeal_forms_assign_number();
alter table appeal_forms alter column number set not null;
alter table appeal_forms drop constraint if exists appeal_forms_number_check;
alter table appeal_forms add constraint appeal_forms_number_check check (number >= 1);
create unique index if not exists idx_appeal_forms_guild_number on appeal_forms(guild_id, number);

create table if not exists appeal_submissions (
  id                uuid primary key default gen_random_uuid(),
  guild_id          text not null references guilds(guild_id) on delete cascade,
  form_id           bigint references appeal_forms(id) on delete set null,
  form_name         text not null default '',
  user_id           text not null,
  username          text not null default '',
  avatar_url        text,
  status            text not null default 'pending' check (status in ('pending', 'accepted', 'rejected', 'withdrawn')),
  answers           jsonb not null default '[]'::jsonb,
  punishments       jsonb not null default '[]'::jsonb,
  channel_id        text,
  message_id        text,
  thread_id         text,
  resolved_by       text,
  resolved_at       timestamptz,
  resolution_reason text,
  created_at        timestamptz not null default now()
);
create index if not exists idx_appeal_submissions_guild on appeal_submissions(guild_id, status, created_at desc);
create index if not exists idx_appeal_submissions_user on appeal_submissions(guild_id, user_id);

create table if not exists appeal_messages (
  id             bigserial primary key,
  submission_id  uuid not null references appeal_submissions(id) on delete cascade,
  guild_id       text not null references guilds(guild_id) on delete cascade,
  author_type    text not null check (author_type in ('user', 'staff', 'system')),
  author_id      text,
  author_name    text,
  content        text not null,
  anonymous      boolean not null default false,
  created_at     timestamptz not null default now()
);
create index if not exists idx_appeal_messages_submission on appeal_messages(submission_id, created_at);

create table if not exists appeal_blocks (
  guild_id    text not null references guilds(guild_id) on delete cascade,
  user_id     text not null,
  until       timestamptz,
  reason      text,
  created_at  timestamptz not null default now(),
  primary key (guild_id, user_id)
);

-- The short name of the appeal link (petto.sbs/appeal/<slug>); the dashboard checks it, the index keeps it unique.
alter table appeal_config add column if not exists slug text;
create unique index if not exists appeal_config_slug_key on appeal_config (lower(slug)) where slug is not null;
-- Requests to take a link name that another server holds: the team reviews them (1 to 72 hours).
create table if not exists appeal_name_claims (
  id               uuid primary key default gen_random_uuid(),
  guild_id         text not null,
  slug             text not null,
  user_id          text not null,
  username         text not null,
  reason           text not null,
  server_url       text not null,
  extra_url        text,
  status           text not null default 'pending',
  note             text,
  decided_by       text,
  decided_by_name  text,
  created_at       timestamptz not null default now(),
  decided_at       timestamptz
);
create unique index if not exists appeal_name_claims_one_pending on appeal_name_claims (guild_id) where status = 'pending';
create index if not exists appeal_name_claims_status on appeal_name_claims (status, created_at);
alter table appeal_name_claims enable row level security;
-- A link name a server changed away from stays reserved for it for a while: its old link leads to the new address and nobody else can take the name.
create table if not exists appeal_name_reservations (
  slug            text primary key,
  guild_id        text not null,
  reserved_until  timestamptz not null
);
alter table appeal_name_reservations enable row level security;
-- The pictures of an appeal page (banner, icon and the picture of the link preview), one of each kind per server.
create table if not exists appeal_images (
  guild_id    text not null,
  kind        text not null,
  mime        text not null default 'image/png',
  width       integer,
  height      integer,
  size        integer,
  bytes       bytea not null,
  updated_at  timestamptz not null default now(),
  primary key (guild_id, kind)
);
alter table appeal_images enable row level security;
-- The files a member attaches to the answers of an appeal form (pictures, PDFs, text). They are uploaded while the form is filled, so they have no
-- submission until it is sent; the ones that never get one are removed by the cleanup.
create table if not exists appeal_files (
  id             uuid primary key default gen_random_uuid(),
  guild_id       text not null,
  user_id        text not null,
  form_id        bigint,
  question_id    text not null,
  submission_id  uuid references appeal_submissions(id) on delete cascade,
  name           text not null,
  mime           text not null,
  size           integer not null,
  bytes          bytea not null,
  created_at     timestamptz not null default now()
);
create index if not exists idx_appeal_files_submission on appeal_files(submission_id);
create index if not exists idx_appeal_files_loose on appeal_files(guild_id, user_id) where submission_id is null;
alter table appeal_files enable row level security;
-- The invite made when an appeal was accepted, and why there is none when Petto could not make it.
alter table appeal_submissions add column if not exists invite_url text;
alter table appeal_submissions add column if not exists invite_note text;
alter table appeal_config enable row level security;
alter table appeal_forms enable row level security;
alter table appeal_submissions enable row level security;
alter table appeal_messages enable row level security;
alter table appeal_blocks enable row level security;
-- Appeals 2: whether the DM of a sanction carries the appeal link (`always` = for the sanctions members can appeal, as before; `never`; `types` =
-- only for the sanctions in `dm_link_types`), the server's own line about appeals in that DM (`{link}`, `{server}`), and how many hours a member
-- waits after their latest punishment before appealing (0 = none). Softbans can be appealed too (`softban` in `punishment_types`).
alter table appeal_config add column if not exists dm_link_mode text not null default 'always';
alter table appeal_config drop constraint if exists appeal_config_dm_link_mode_check;
alter table appeal_config add constraint appeal_config_dm_link_mode_check check (dm_link_mode in ('always', 'never', 'types'));
alter table appeal_config add column if not exists dm_link_types text[] not null default '{ban,tempban,softban,kick,timeout,warn}';
alter table appeal_config add column if not exists dm_note text;
alter table appeal_config drop constraint if exists appeal_config_dm_note_check;
alter table appeal_config add constraint appeal_config_dm_note_check check (dm_note is null or char_length(dm_note) <= 300);
alter table appeal_config add column if not exists min_wait_hours integer not null default 0;
alter table appeal_config drop constraint if exists appeal_config_min_wait_hours_check;
alter table appeal_config add constraint appeal_config_min_wait_hours_check check (min_wait_hours between 0 and 720);

-- Who besides the managers of a server can open its dashboard: the members of a role, into the parts named (`*` is all of them), to look or to change.
create table if not exists dash_access (
  guild_id    text not null,
  role_id     text not null,
  sections    text[] not null default '{}',
  can_edit    boolean not null default false,
  created_at  timestamptz not null default now(),
  primary key (guild_id, role_id)
);
alter table dash_access enable row level security;

-- Forms (applications): staff applications, partner requests, event sign-ups... A member presses the button of a panel and
-- answers the questions in Discord forms of five questions each; the staff reads the answers in a review card and accepts or denies
-- them from Discord, with `!form`, or from the dashboard. `name` is the short key used in commands; `questions` is a list of
-- { id, type, label, help, placeholder, required, min_length, max_length, min_value, max_value, options, max_choices }.
create table if not exists forms (
  id                      bigserial primary key,
  guild_id                text not null references guilds(guild_id) on delete cascade,
  name                    text not null check (name ~ '^[a-z0-9][a-z0-9_-]{0,31}$'),
  title                   text not null check (char_length(title) between 1 and 45),
  description             text check (description is null or char_length(description) <= 1000),
  color                   integer check (color is null or color between 0 and 16777215),
  status                  text not null default 'closed' check (status in ('open', 'closed')),
  questions               jsonb not null default '[]'::jsonb,
  review_channel_id       text,
  reviewer_role_ids       text[] not null default '{}',
  ping_role_ids           text[] not null default '{}',
  auto_thread             boolean not null default false,
  required_role_ids       text[] not null default '{}',
  blocked_role_ids        text[] not null default '{}',
  min_account_days        integer not null default 0 check (min_account_days between 0 and 3650),
  min_member_days         integer not null default 0 check (min_member_days between 0 and 3650),
  one_pending             boolean not null default true,
  deny_cooldown_hours     integer not null default 0 check (deny_cooldown_hours between 0 and 8760),
  max_per_user            integer not null default 0 check (max_per_user between 0 and 1000),
  max_total               integer not null default 0 check (max_total between 0 and 100000),
  closes_at               timestamptz,
  accept_add_role_ids     text[] not null default '{}',
  accept_remove_role_ids  text[] not null default '{}',
  deny_add_role_ids       text[] not null default '{}',
  deny_remove_role_ids    text[] not null default '{}',
  dm_results              boolean not null default true,
  messages                jsonb not null default '{}'::jsonb,
  button_label            text check (button_label is null or char_length(button_label) <= 80),
  button_emoji            text,
  button_style            text not null default 'primary' check (button_style in ('primary', 'secondary', 'success', 'danger')),
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  unique (guild_id, name)
);
create index if not exists idx_forms_guild on forms(guild_id, id);
-- Filling a form on the website (petto.sbs/f/<id>), on unless a server turns it off; and where each submission came from.
alter table forms add column if not exists web_enabled boolean not null default true;
-- The id in the web address of a form (petto.sbs/f/<public id>): 12 random letters and digits, so a link cannot be guessed and
-- the forms cannot be walked through by number. The bot makes one with each form, the default covers forms made by the dashboard,
-- and `!form relink` changes it (the old link stops working). Random bytes from gen_random_uuid() (built in), skipping the
-- bytes that hold its version and variant.
create or replace function form_public_id() returns text
language sql volatile as $$
  select string_agg(substr('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', (get_byte(b, i) % 62) + 1, 1), '' order by n)
  from (select uuid_send(gen_random_uuid()) as b) s,
       unnest(array[0, 1, 2, 3, 4, 5, 7, 9, 10, 11, 12, 13]) with ordinality as k(i, n)
$$;
alter table forms add column if not exists public_id text;
update forms set public_id = form_public_id() where public_id is null;
alter table forms alter column public_id set default form_public_id();
alter table forms alter column public_id set not null;
create unique index if not exists idx_forms_public_id on forms(public_id);
-- The number of a form inside its server (#1, #2, #3...): what members and staff see and type (`!form info 2`). `id` above is shared by
-- every server and stays internal (foreign keys, button ids); it is never shown. Numbers start at 1 in each server.
-- Existing forms are numbered once, in creation order per server (only rows still without a number are touched, so applying this
-- again changes nothing). The database gives a new form the next number of its server (highest + 1, under a lock per server so two
-- forms made at the same moment do not collide), also when the dashboard inserts the row straight in the table: any number sent in an
-- insert is ignored. A number freed by deleting the form with the highest number is the next one to be used; the others are never reused.
alter table forms add column if not exists number integer;
update forms f
   set number = n.position + coalesce((select max(x.number) from forms x where x.guild_id = f.guild_id and x.number is not null), 0)
  from (select id, row_number() over (partition by guild_id order by id)::integer as position from forms where number is null) n
 where f.id = n.id and f.number is null;
create or replace function forms_assign_number() returns trigger
language plpgsql as $$
begin
  perform pg_advisory_xact_lock(hashtext('forms.number:' || new.guild_id));
  select coalesce(max(number), 0) + 1 into new.number from forms where guild_id = new.guild_id;
  return new;
end;
$$;
drop trigger if exists forms_assign_number on forms;
create trigger forms_assign_number before insert on forms for each row execute function forms_assign_number();
alter table forms alter column number set not null;
alter table forms drop constraint if exists forms_number_check;
alter table forms add constraint forms_number_check check (number >= 1);
create unique index if not exists idx_forms_guild_number on forms(guild_id, number);
-- The look of the web page of a form (petto.sbs/form#<public id>): a banner on top (an https link to a picture), the background
-- behind the page (Petto's own, a solid tint or a gradient, both from the color of the form) and whether its header shows the icon
-- and the name of the server. The color of the form is the accent of the page.
alter table forms add column if not exists page_banner text check (page_banner is null or char_length(page_banner) <= 500);
alter table forms add column if not exists page_background text not null default 'default' check (page_background in ('default', 'solid', 'gradient'));
alter table forms add column if not exists page_show_icon boolean not null default true;
alter table forms add column if not exists page_show_name boolean not null default true;
-- Premium touches of the page: two animated backgrounds (aurora, waves) and hiding the small "Forms by Petto" line at the bottom. The
-- check of the background is made again so it takes the new names; the bot shows the plain gradient and the line while a server has no
-- Premium, so a saved choice never needs Premium to keep working.
alter table forms drop constraint if exists forms_page_background_check;
alter table forms add constraint forms_page_background_check check (page_background in ('default', 'solid', 'gradient', 'aurora', 'waves'));
alter table forms add column if not exists page_hide_branding boolean not null default false;
-- How the link of a form looks when it is shared in Discord or another chat (the preview of petto.sbs/form/<public id>): a title, a
-- description, an image (an https link to a picture), the color of the side and whether the image is shown small. Empty: the website
-- uses the title and the description of the form, its banner or the icon of the server, and the color of the form.
alter table forms add column if not exists embed_title text check (embed_title is null or char_length(embed_title) <= 90);
alter table forms add column if not exists embed_description text check (embed_description is null or char_length(embed_description) <= 240);
alter table forms add column if not exists embed_image text check (embed_image is null or char_length(embed_image) <= 500);
alter table forms add column if not exists embed_color integer check (embed_color is null or embed_color between 0 and 16777215);
alter table forms add column if not exists embed_thumbnail boolean not null default false;
alter table forms enable row level security;

create table if not exists form_submissions (
  id             bigserial primary key,
  guild_id       text not null references guilds(guild_id) on delete cascade,
  number         integer not null,
  form_id        bigint references forms(id) on delete set null,
  form_name      text not null default '',
  form_title     text not null default '',
  user_id        text not null,
  username       text not null default '',
  avatar_url     text,
  answers        jsonb not null default '[]'::jsonb,
  status         text not null default 'pending' check (status in ('pending', 'accepted', 'denied', 'cancelled')),
  reviewer_id    text,
  reviewer_name  text,
  reason         text check (reason is null or char_length(reason) <= 1000),
  role_changes   jsonb not null default '{}'::jsonb,
  dm_sent        boolean,
  channel_id     text,
  message_id     text,
  thread_id      text,
  compacted      boolean not null default false,
  created_at     timestamptz not null default now(),
  reviewed_at    timestamptz,
  unique (guild_id, number)
);
create index if not exists idx_form_submissions_guild on form_submissions(guild_id, status, created_at desc);
create index if not exists idx_form_submissions_member on form_submissions(guild_id, form_id, user_id, status);
alter table form_submissions add column if not exists compacted boolean not null default false;
alter table form_submissions add column if not exists source text not null default 'discord';
alter table form_submissions drop constraint if exists form_submissions_source_check;
alter table form_submissions add constraint form_submissions_source_check check (source in ('discord', 'web'));
create index if not exists idx_form_submissions_compact on form_submissions(reviewed_at) where status <> 'pending' and not compacted;
alter table form_submissions enable row level security;

-- How long the answers of reviewed submissions are kept, per server (30 days by default). After that the submission keeps a small
-- row (form, member, state, reviewer, dates and the link to its card) and its answers are removed.
create table if not exists form_config (
  guild_id        text primary key references guilds(guild_id) on delete cascade,
  retention_days  integer not null default 30 check (retention_days between 1 and 365),
  updated_at      timestamptz not null default now()
);
alter table form_config enable row level security;

-- The messages with the buttons (or the menu) that open the forms. One panel can open several forms.
create table if not exists form_panels (
  id           bigserial primary key,
  guild_id     text not null references guilds(guild_id) on delete cascade,
  channel_id   text not null,
  message_id   text,
  form_ids     bigint[] not null default '{}',
  style        text not null default 'buttons' check (style in ('buttons', 'select')),
  template     text,
  title        text,
  description  text,
  color        integer,
  created_by   text,
  created_at   timestamptz not null default now()
);
create index if not exists idx_form_panels_guild on form_panels(guild_id, id);
alter table form_panels enable row level security;

-- Counters 3: a message when the server reaches a member milestone (the goal of a goal counter, and/or every N members). One row per
-- server. `message` is the text ({count} {goal} {server}); `embed_name` a saved embed used instead. `last_announced` is the last member
-- number announced, so the same number is never announced twice (null: start from the members of the next look, without announcing).
create table if not exists counter_announce_config (
  guild_id        text primary key references guilds(guild_id) on delete cascade,
  enabled         boolean not null default true,
  channel_id      text,
  message         text not null default '' check (char_length(message) <= 2000),
  embed_name      text,
  every           integer check (every is null or every between 1 and 100000000),
  use_goals       boolean not null default true,
  last_announced  integer,
  updated_at      timestamptz not null default now()
);
alter table counter_announce_config enable row level security;

-- Counters 3: where a counter shows its value. `name` is the channel's (or category's) name; `topic` the topic of a text or announcement
-- channel (topic edits share the channel's budget of two edits every ten minutes). `position` is the order of the dashboard list.
alter table server_counters add column if not exists target text not null default 'name';
alter table server_counters drop constraint if exists server_counters_target_check;
alter table server_counters add constraint server_counters_target_check check (target in ('name', 'topic'));
alter table server_counters add column if not exists position integer;

-- The member count of each server once a day (the last value of the day, in Colombia's day like the other daily stats), written by the
-- counter job and drawn as a small line on the dashboard's Counters page. Kept for 90 days.
create table if not exists guild_member_days (
  guild_id text not null,
  day      date not null,
  members  integer not null check (members >= 0),
  primary key (guild_id, day)
);
create index if not exists idx_guild_member_days_day on guild_member_days(day);
alter table guild_member_days enable row level security;

-- The Honeypot page of the dashboard lists the latest members the honeypot caught (the cases it applied, newest first).
create index if not exists idx_mod_actions_guild_source_created on mod_actions(guild_id, source, created_at desc);

-- Honeypot: what the caught member gets. `dm_member` sends them the server's sanction DM (as before); `reinvite`, for a softban only,
-- adds a single-use invite that lasts a week, so a real member whose account was hacked can come back. Both on by default.
alter table honeypots add column if not exists dm_member boolean not null default true;
alter table honeypots add column if not exists reinvite boolean not null default true;

-- Paginated messages (`!pagination`, Embeds page of the dashboard): one message of Petto with several pages and buttons to turn them.
-- `pages` is the list of pages in order, each `{ "type": "embed", "name": ... }` (a saved embed, drawn when it is shown), `{ "type": "code",
-- "code": ... }` (an embed code or a p2. code) or `{ "type": "message", ... }` (what the message showed when `!pagination set` took it).
-- `kind` is `embed` or `v2`: all pages are of the same kind, as one message cannot switch between the two. `private`: a click answers only
-- the member who clicked instead of turning the page for everyone. The buttons carry the id, so they keep working after a restart.
create table if not exists pagination_messages (
  id            bigserial primary key,
  guild_id      text not null references guilds(guild_id) on delete cascade,
  channel_id    text not null,
  message_id    text not null,
  kind          text not null default 'embed' check (kind in ('embed', 'v2')),
  pages         jsonb not null default '[]'::jsonb,
  private       boolean not null default false,
  posted_by_petto boolean not null default false,
  created_by    text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create unique index if not exists idx_pagination_messages_message on pagination_messages(message_id);
create index if not exists idx_pagination_messages_guild on pagination_messages(guild_id, created_at);
create index if not exists idx_pagination_messages_channel on pagination_messages(channel_id);
alter table pagination_messages enable row level security;

-- The AI assistant of the tickets was removed for good (it will not come back): what it kept is deleted on every start (nothing is left to delete after the first one).
drop function if exists public.ticket_ai_count_reply(text);
drop table if exists public.ticket_ai_usage;
drop table if exists public.ticket_ai_settings;

-- ---------------------------------------------------------------------------
-- `ask` (the AI that answers questions): how many questions a member has asked each UTC day. Only a number, never the question or the answer.
-- The bot counts with one statement that adds 1 only while `used` is under the limit, so two questions at once cannot pass it; a question that
-- could not be answered gives its use back. Rows older than a week are deleted by the bot.
-- ---------------------------------------------------------------------------
create table if not exists ask_usage (
  user_id text    not null,
  day     date    not null,
  used    integer not null default 0 check (used >= 0),
  primary key (user_id, day)
);
create index if not exists idx_ask_usage_day on ask_usage(day);
alter table ask_usage enable row level security;
-- No policy on purpose: only the bot's own connection reads or writes it.

-- ---------------------------------------------------------------------------
-- Media channels: a channel where only pictures, videos or links of some sites can be posted (!imgonly, !urlonly and the dashboard)
-- ---------------------------------------------------------------------------
create table if not exists media_only_channels (
  guild_id            text not null references guilds(guild_id) on delete cascade,
  channel_id          text not null,
  -- imgonly: the channel accepts attachments (the kinds below); urlonly: it accepts links (the sites below). One channel can have both.
  attachments_enabled boolean not null default false,
  links_enabled       boolean not null default false,
  allow_images        boolean not null default true,
  allow_videos        boolean not null default true,
  allow_audio         boolean not null default false,
  allow_files         boolean not null default false,
  -- site ids of src/utils/mediaOnly.js (youtube, twitter, instagram...); empty = any link
  networks            text[] not null default '{}',
  -- text next to the picture or the link is fine
  allow_caption       boolean not null default true,
  -- say why a message was deleted (the notice deletes itself)
  notice              boolean not null default true,
  -- members with these roles can write anything (who has Manage Messages always can)
  bypass_role_ids     text[] not null default '{}',
  updated_at          timestamptz not null default now(),
  primary key (guild_id, channel_id)
);
alter table media_only_channels enable row level security;

-- ---------------------------------------------------------------------------
-- Clownboard: the same board as the starboard and the monkeyboard, with the clown (🤡). And every board can count more than one emoji.
-- ---------------------------------------------------------------------------
create table if not exists clownboards (
  guild_id            text primary key references guilds(guild_id) on delete cascade,
  channel_id          text,
  threshold           integer not null default 3 check (threshold between 1 and 100),
  emoji               text not null default '🤡',
  extra_emojis        text[] not null default '{}',
  selfstar            boolean not null default false,
  color               integer not null default 15227215,
  timestamp           boolean not null default true,
  jumpurl             boolean not null default true,
  attachments         boolean not null default true,
  ignored_channel_ids text[] not null default '{}',
  ignored_role_ids    text[] not null default '{}',
  ignored_user_ids    text[] not null default '{}',
  embed_template      text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create table if not exists clownboard_entries (
  guild_id             text not null references guilds(guild_id) on delete cascade,
  source_message_id    text not null,
  starboard_message_id text not null,
  count                integer not null default 0,
  updated_at           timestamptz not null default now(),
  primary key (guild_id, source_message_id)
);

create index if not exists idx_clownboard_entries_guild on clownboard_entries(guild_id);

alter table clownboards enable row level security;
alter table clownboard_entries enable row level security;

-- Extra emojis a board counts besides its main one (at most four; checked by the bot and the dashboard).
alter table starboards add column if not exists extra_emojis text[] not null default '{}';
alter table monkeyboards add column if not exists extra_emojis text[] not null default '{}';
alter table clownboards add column if not exists extra_emojis text[] not null default '{}';

-- The Last.fm name a person linked to their Discord account (`/lastfm link`). It works in every server.
create table if not exists lastfm_links (
  user_id    text primary key,
  username   text not null,
  updated_at timestamptz not null default now()
);
alter table lastfm_links enable row level security;

-- Statistics v2. What a server counts, and the people who chose not to be counted anywhere.
-- Only counts are kept (messages, voice time, joins), never what was written. `enabled` turns every counter of the server off; `members_enabled` stops the
-- counters per member (top members, personal statistics); `content_enabled` stops the counters of the shape of messages (with a link, a picture, a reply).
create table if not exists stats_config (
  guild_id        text primary key references guilds(guild_id) on delete cascade,
  enabled         boolean not null default true,
  members_enabled boolean not null default true,
  content_enabled boolean not null default true,
  updated_at      timestamptz not null default now()
);
alter table stats_config enable row level security;

-- A person here is not counted in any server (`!stats privacy`): their messages, reactions, voice time and joins are left out, and what was
-- counted per member about them is deleted when they join this list.
create table if not exists stats_optout (
  user_id    text primary key,
  created_at timestamptz not null default now()
);
alter table stats_optout enable row level security;

-- How many messages of a day carried a link, a picture, a reply or a mention. Only the number: the text of the messages is never kept.
create table if not exists activity_content (
  guild_id    text not null references guilds(guild_id) on delete cascade,
  day         date not null,
  links       integer not null default 0,
  attachments integer not null default 0,
  replies     integer not null default 0,
  mentions    integer not null default 0,
  primary key (guild_id, day)
);
alter table activity_content enable row level security;

create or replace function increment_activity_content(p_guild_id text, p_day date, p_links integer, p_attachments integer, p_replies integer, p_mentions integer)
returns void language plpgsql as $$
begin
  insert into activity_content (guild_id, day, links, attachments, replies, mentions) values (p_guild_id, p_day, p_links, p_attachments, p_replies, p_mentions)
  on conflict (guild_id, day) do update
    set links = activity_content.links + excluded.links, attachments = activity_content.attachments + excluded.attachments,
        replies = activity_content.replies + excluded.replies, mentions = activity_content.mentions + excluded.mentions;
end;
$$;

-- How long the members who left had been in the server, in groups: 0 = under a day, 1 = under a week, 2 = under a month, 3 = under three months,
-- 4 = longer. Nobody is named: it is a number per day of leaving.
create table if not exists member_lifespan (
  guild_id text not null references guilds(guild_id) on delete cascade,
  day      date not null,
  bucket   smallint not null check (bucket between 0 and 4),
  members  integer not null default 0,
  primary key (guild_id, day, bucket)
);
alter table member_lifespan enable row level security;

create or replace function increment_member_lifespan(p_guild_id text, p_day date, p_bucket integer, p_members integer)
returns void language plpgsql as $$
begin
  insert into member_lifespan (guild_id, day, bucket, members) values (p_guild_id, p_day, p_bucket, p_members)
  on conflict (guild_id, day, bucket) do update set members = member_lifespan.members + excluded.members;
end;
$$;

-- ---------------------------------------------------------------------------
-- Feeds: notices that follow an account of another service (YouTube, Twitch,
-- Bluesky, Modrinth, a Pokémon of the day…) and post them in a channel.
-- One row per account followed in a channel; `feed_seen` remembers what was
-- already posted (so a restart posts nothing twice) and `feed_live` the open
-- messages of the streams that are on, so they can be edited when they end.
-- ---------------------------------------------------------------------------

create table if not exists feeds (
  id             bigserial primary key,
  guild_id       text not null references guilds(guild_id) on delete cascade,
  platform       text not null,
  account_id     text not null,
  account_name   text not null,
  account_avatar text,
  account_url    text,
  channel_id     text not null,
  types          text[] not null default '{}',
  message        text not null default '',
  ping_roles     text[] not null default '{}',
  ping_everyone  boolean not null default false,
  options        jsonb not null default '{}'::jsonb,
  filters        jsonb not null default '{}'::jsonb,
  enabled        boolean not null default true,
  ready          boolean not null default true,
  failures       integer not null default 0,
  last_sent_at   timestamptz,
  last_error     text,
  last_error_at  timestamptz,
  created_by     text,
  created_at     timestamptz not null default now(),
  unique (guild_id, platform, account_id, channel_id)
);

-- What went wrong in a line for the Petto team (the dashboard in Support mode, the log): the server only sees a plain reason built from `last_error`.
alter table feeds add column if not exists last_error_detail text;

create index if not exists idx_feeds_guild on feeds(guild_id);
create index if not exists idx_feeds_account on feeds(platform, account_id) where enabled;

alter table feeds enable row level security;

-- Each server numbers its own feeds 1, 2, 3... (`number`; `id` stays the internal key the job and the dashboard use). A new feed gets the next number of its
-- server, and when one is deleted the ones after it move down (delete 2 of 1, 2, 3, 4 and the old 3 and 4 are 2 and 3), so the numbers never have holes.
-- Rows from before get their number in the order they were made.
alter table feeds add column if not exists number integer;
with numbered as (
  select f.id, row_number() over (partition by f.guild_id order by f.id) as n from feeds f where f.number is null
)
update feeds t set number = numbered.n from numbered where t.id = numbered.id;
create unique index if not exists feeds_guild_number on feeds (guild_id, number);
create or replace function feeds_set_number() returns trigger
language plpgsql
as $$
begin
  if new.number is null then
    perform pg_advisory_xact_lock(hashtext('feeds:' || new.guild_id));
    select coalesce(max(number), 0) + 1 into new.number from feeds where guild_id = new.guild_id;
  end if;
  return new;
end;
$$;
drop trigger if exists feeds_number on feeds;
create trigger feeds_number before insert on feeds for each row execute function feeds_set_number();
-- The ones after a deleted feed move down by one. Two steps (to negative numbers and back) so the unique index never sees two rows with the same number.
create or replace function feeds_close_number() returns trigger
language plpgsql
as $$
begin
  perform pg_advisory_xact_lock(hashtext('feeds:' || old.guild_id));
  update feeds set number = -(number - 1) where guild_id = old.guild_id and number > old.number;
  update feeds set number = -number where guild_id = old.guild_id and number < 0;
  return null;
end;
$$;
drop trigger if exists feeds_number_close on feeds;
create trigger feeds_number_close after delete on feeds for each row execute function feeds_close_number();

create table if not exists feed_seen (
  feed_id bigint not null references feeds(id) on delete cascade,
  item_id text not null,
  seen_at timestamptz not null default now(),
  primary key (feed_id, item_id)
);

create index if not exists idx_feed_seen_age on feed_seen(seen_at);

alter table feed_seen enable row level security;

create table if not exists feed_live (
  feed_id    bigint not null references feeds(id) on delete cascade,
  item_id    text not null,
  channel_id text not null,
  message_id text not null,
  item       jsonb not null,
  started_at timestamptz not null default now(),
  primary key (feed_id, item_id)
);

alter table feed_live enable row level security;

-- ---------------------------------------------------------------------------
-- YouTube push (WebSub): the channels the bot asked YouTube to tell it about,
-- so a new video or stream is known in seconds and the channel only needs to be
-- looked at now and then. `secret` signs what YouTube sends; `status` is
-- 'pending' until YouTube confirms the subscription, then 'active' until
-- `expires_at` (the bot renews it a day before).
-- ---------------------------------------------------------------------------

create table if not exists youtube_websub (
  channel_id   text primary key,
  secret       text not null,
  status       text not null default 'pending',
  expires_at   timestamptz,
  requested_at timestamptz,
  verified_at  timestamptz,
  last_push_at timestamptz,
  fails        integer not null default 0
);

alter table youtube_websub enable row level security;

-- ---------------------------------------------------------------------------
-- When Petto left a server: what it stored for the server is deleted a few days later (jobs/guildPurgeJob.js).
-- ---------------------------------------------------------------------------

create table if not exists guild_departures (
  guild_id text primary key,
  left_at  timestamptz not null default now()
);

alter table guild_departures enable row level security;


-- ---------------------------------------------------------------------------
-- The welcome message of a channel can wait for a new member to accept the rules (Membership Screening) and to finish Discord's
-- onboarding (utils/joinGate.js). `welcome_wait` says how: 'off' (the default, sent at the join), 'rules' or 'rules_onboarding'. The
-- dashboard has it in Onboarding > Messages. The DM on join and the ping on join never wait.
--
-- A server can also have a second welcome (another channel and message, for example the general chat), with its own switch: it is sent right
-- after the first one, and follows the same `welcome_wait`.
-- ---------------------------------------------------------------------------

alter table member_events_config add column if not exists welcome_wait text not null default 'off';
alter table member_events_config add column if not exists welcome_second_enabled boolean not null default false;
alter table member_events_config add column if not exists welcome_second_channel_id text;
alter table member_events_config add column if not exists welcome_second_message text;
alter table member_events_config add column if not exists welcome_second_embed_template text;

-- join_waiting holds the members whose welcome is waiting, so a restart between the join and the end of the steps loses nothing: a row is
-- added when the welcome is held and removed when it is sent, when the member leaves, or after 7 days. `due_at` is the safety limit of the
-- onboarding (Discord lets members skip it, and then the flag that says it is done may never come): the welcome goes out when it passes
-- (10 minutes after the rules were accepted, or 30 minutes after joining when there are no rules to accept). It is null while the rules are
-- not accepted.
create table if not exists join_waiting (
  guild_id  text not null references guilds(guild_id) on delete cascade,
  user_id   text not null,
  joined_at timestamptz not null default now(),
  due_at    timestamptz,
  primary key (guild_id, user_id)
);

create index if not exists idx_join_waiting_joined_at on join_waiting(joined_at);
create index if not exists idx_join_waiting_due_at on join_waiting(due_at) where due_at is not null;

alter table join_waiting enable row level security;

-- Forum support: a forum channel where members open posts for help (the panel and its button, a form, a tag, the post), and the tools
-- the author and the staff use inside the posts (lock, close, solved, claim...). Off until a server makes a setup (`!forum setup`).
-- One setup per forum channel; `forum_posts` is the small index the tools, the limits and the jobs read (no polling of Discord).
-- ---------------------------------------------------------------------------

create table if not exists forum_setups (
  id                    bigserial primary key,
  guild_id              text not null references guilds(guild_id) on delete cascade,
  name                  text not null check (name ~ '^[a-z0-9][a-z0-9_-]{0,31}$'),
  forum_channel_id      text not null,
  enabled               boolean not null default true,
  -- the panel (the message with the button): where it is, what it says and how the button looks
  panel_channel_id      text,
  panel_message_id      text,
  panel_template        text check (panel_template is null or char_length(panel_template) <= 100),
  panel_title           text check (panel_title is null or char_length(panel_title) <= 200),
  panel_description     text check (panel_description is null or char_length(panel_description) <= 2000),
  panel_color           integer check (panel_color is null or panel_color between 0 and 16777215),
  panel_image           text check (panel_image is null or char_length(panel_image) <= 500),
  panel_footer          text check (panel_footer is null or char_length(panel_footer) <= 300),
  button_label          text check (button_label is null or char_length(button_label) <= 80),
  button_emoji          text check (button_emoji is null or char_length(button_emoji) <= 100),
  button_style          text not null default 'success' check (button_style in ('primary', 'secondary', 'success', 'danger')),
  -- the form members fill in: the title and the description, up to three more questions (the kinds of utils/ticketFormFields.js), pictures
  modal_title           text check (modal_title is null or char_length(modal_title) <= 45),
  title_label           text check (title_label is null or char_length(title_label) <= 45),
  description_label     text check (description_label is null or char_length(description_label) <= 45),
  extra_fields          jsonb not null default '[]'::jsonb,
  ask_images            boolean not null default false,
  -- tags: the kind of question (the forum's own tags); which ones members may pick, how many, the one that means solved
  require_tag           boolean not null default false,
  tag_ids               text[] not null default '{}',
  max_tags              integer not null default 1 check (max_tags between 1 and 5),
  solved_tag_id         text,
  -- the post: the first message, a card with the guidelines and who to ping, the slowmode of the post
  first_message         text check (first_message is null or char_length(first_message) <= 1500),
  first_message_style   text not null default 'plain' check (first_message_style in ('plain', 'card')),
  guidelines            text check (guidelines is null or char_length(guidelines) <= 1500),
  ping_role_ids         text[] not null default '{}',
  slowmode_seconds      integer not null default 0 check (slowmode_seconds between 0 and 21600),
  -- who and how many
  staff_role_ids        text[] not null default '{}',
  required_role_ids     text[] not null default '{}',
  blocked_role_ids      text[] not null default '{}',
  blocked_user_ids      text[] not null default '{}',
  max_open_per_user     integer not null default 3 check (max_open_per_user between 0 and 50),
  cooldown_seconds      integer not null default 30 check (cooldown_seconds between 0 and 86400),
  author_can_close      boolean not null default true,
  author_can_solve      boolean not null default true,
  author_can_rename     boolean not null default true,
  -- automation: all optional, all by a job that reads an index
  inactive_days         integer not null default 0 check (inactive_days between 0 and 365),
  inactive_action       text not null default 'close' check (inactive_action in ('lock', 'close')),
  solved_action         text not null default 'none' check (solved_action in ('none', 'lock', 'close')),
  solved_delay_hours    integer not null default 24 check (solved_delay_hours between 0 and 720),
  adopt                 boolean not null default false,
  tag_wait_minutes      integer not null default 10 check (tag_wait_minutes between 1 and 1440),
  -- what the server log tells (the log category `forums` chooses where)
  log_events            text[] not null default '{opened,locked,closed,solved}',
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  unique (guild_id, name),
  unique (guild_id, forum_channel_id)
);

create index if not exists idx_forum_setups_guild on forum_setups(guild_id, id);
create index if not exists idx_forum_setups_forum on forum_setups(forum_channel_id);
alter table forum_setups enable row level security;

create table if not exists forum_posts (
  thread_id         text primary key,
  guild_id          text not null references guilds(guild_id) on delete cascade,
  setup_id          bigint references forum_setups(id) on delete cascade,
  author_id         text not null,
  title             text not null default '',
  status            text not null default 'open' check (status in ('open', 'solved', 'locked', 'closed')),
  source            text not null default 'panel' check (source in ('panel', 'native', 'moved')),
  claimed_by        text,
  opened_at         timestamptz not null default now(),
  last_activity_at  timestamptz not null default now(),
  solved_at         timestamptz,
  closed_at         timestamptz,
  tag_deadline_at   timestamptz
);

-- What the tools and the limits ask: a server's posts by state, a member's open posts in a setup, and the three jobs (quiet posts, solved
-- posts waiting to be closed, posts that still have no tag). The partial indexes only hold the posts that are still alive.
create index if not exists idx_forum_posts_guild on forum_posts(guild_id, status, opened_at desc);
create index if not exists idx_forum_posts_member on forum_posts(setup_id, author_id, opened_at desc);
create index if not exists idx_forum_posts_quiet on forum_posts(last_activity_at) where status in ('open', 'solved');
create index if not exists idx_forum_posts_solved on forum_posts(solved_at) where status = 'solved';
create index if not exists idx_forum_posts_tag on forum_posts(tag_deadline_at) where tag_deadline_at is not null;
alter table forum_posts enable row level security;

-- ---------------------------------------------------------------------------
-- Reports of direct messages: a person reports a direct message that Petto sent them (the report button under it). It goes to the Petto team
-- ONLY, never to the moderators of the server the message came from. One report per message (unique message_id). The team's card is the message
-- `delivered_message_id` of the team channel (null when no channel is set: the report waits here until the team reads it).
-- ---------------------------------------------------------------------------
create table if not exists dm_reports (
  id                   bigint generated always as identity primary key,
  reporter_id          text not null,
  reporter_tag         text,
  message_id           text not null unique,
  channel_id           text not null,
  guild_id             text,
  guild_name           text,
  kind                 text not null default 'notice',
  category             text not null,
  details              text not null,
  message_text         text,
  deleted_dm           boolean not null default false,
  delivered_message_id text,
  status               text not null default 'open' check (status in ('open', 'handled')),
  handled_by           text,
  handled_at           timestamptz,
  created_at           timestamptz not null default now()
);
-- The language the reporter used (the team's answer is written to them in it) and what the team has answered so far.
alter table dm_reports add column if not exists reporter_lang text;
alter table dm_reports add column if not exists reply_count integer not null default 0;
alter table dm_reports add column if not exists last_reply_by text;
alter table dm_reports add column if not exists last_reply_at timestamptz;
create index if not exists idx_dm_reports_reporter on dm_reports(reporter_id, created_at desc);
create index if not exists idx_dm_reports_open on dm_reports(created_at) where status = 'open';
alter table dm_reports enable row level security;
-- No policy on purpose: only the bot's own connection reads or writes it.
-- A report that was handled is final: the table refuses to move it back to open or to change who handled it.
create or replace function dm_reports_final() returns trigger language plpgsql as $$
begin
  if old.status = 'handled' and (new.status is distinct from 'handled' or new.handled_by is distinct from old.handled_by) then
    raise exception 'a handled DM report cannot be reopened';
  end if;
  return new;
end;
$$;
drop trigger if exists dm_reports_final on dm_reports;
create trigger dm_reports_final before update of status, handled_by on dm_reports
  for each row execute function dm_reports_final();

-- The people the Petto team blocked from sending DM reports (false or abusive ones): the button under a message of Petto tells them they cannot send reports, and nothing reaches
-- the team. One row for each person (db/dmReportBlocks.ts); `report_id` is the report the team was reading when it blocked them (if any). Nothing here touches the reports of the
-- servers: it is only the reports that go to the Petto team.
create table if not exists dm_report_blocks (
  user_id    text primary key,
  user_tag   text,
  reason     text not null,
  blocked_by text not null,
  report_id  bigint,
  created_at timestamptz not null default now()
);
alter table dm_report_blocks enable row level security;

-- ---------------------------------------------------------------------------
-- The servers the Petto team blacklisted for breaking the terms of service or the privacy policy (db/guildBlacklist.js, utils/guildBlacklist.js).
-- Petto leaves one that it is in, and leaves again the second it is added back. It is NOT erased with the departure of a server (db/guildDepartures.js
-- KEEP): the entry must outlive what Petto stored for that server. `reason` is for the team and is told to the owner of the server; `notified_at` is
-- the last notice to the owner (one every 24 hours at most); `attempts` counts the times the server added Petto again.
-- ---------------------------------------------------------------------------
create table if not exists guild_blacklist (
  guild_id        text primary key,
  reason          text not null,
  added_by        text not null,
  added_at        timestamptz not null default now(),
  guild_name      text,
  owner_id        text,
  notified_at     timestamptz,
  left_at         timestamptz,
  attempts        integer not null default 0,
  last_attempt_at timestamptz
);
alter table guild_blacklist enable row level security;
-- No policy on purpose: only the bot's own connection reads or writes it.


-- ---------------------------------------------------------------------------
-- command_usage: how many times each command was run, all servers together (the
-- numbers of `/topcommands`). Counted in memory and written in batches.
-- ---------------------------------------------------------------------------
create table if not exists command_usage (
  command text primary key,
  uses    bigint not null default 0
);

alter table command_usage enable row level security;

-- Moderation rules, made in the dashboard (see utils/modRules.ts). A ruleset groups rules that share general conditions (channels, roles,
-- how new the account is...); each rule has triggers (what is looked for), conditions (who and where) and effects (what Petto does).
-- The words and the domains live in lists that any rule can use. `mod_rule_logs` keeps what happened, never the text of a message.
create table if not exists mod_rule_settings (
  guild_id       text primary key references guilds(guild_id) on delete cascade,
  enabled        boolean not null default true,
  ignore_staff   boolean not null default true,
  log_channel_id text,
  updated_at     timestamptz not null default now()
);
alter table mod_rule_settings enable row level security;

create table if not exists mod_lists (
  id         bigserial primary key,
  guild_id   text not null references guilds(guild_id) on delete cascade,
  name       text not null check (char_length(name) between 1 and 60),
  kind       text not null check (kind in ('words', 'domains')),
  items      text[] not null default '{}',
  created_at timestamptz not null default now(),
  unique (guild_id, name)
);
create index if not exists idx_mod_lists_guild on mod_lists(guild_id);
alter table mod_lists enable row level security;

create table if not exists mod_rulesets (
  id         bigserial primary key,
  guild_id   text not null references guilds(guild_id) on delete cascade,
  name       text not null check (char_length(name) between 1 and 60),
  enabled    boolean not null default true,
  position   integer not null default 0,
  conditions jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists idx_mod_rulesets_guild on mod_rulesets(guild_id);
alter table mod_rulesets enable row level security;

create table if not exists mod_rules (
  id                bigserial primary key,
  guild_id          text not null references guilds(guild_id) on delete cascade,
  ruleset_id        bigint not null references mod_rulesets(id) on delete cascade,
  name              text not null check (char_length(name) between 1 and 60),
  enabled           boolean not null default true,
  position          integer not null default 0,
  trigger_mode      text not null default 'any' check (trigger_mode in ('any', 'all')),
  triggers          jsonb not null default '[]'::jsonb,
  conditions        jsonb not null default '[]'::jsonb,
  effects           jsonb not null default '[]'::jsonb,
  threshold_count   integer not null default 1 check (threshold_count between 1 and 50),
  threshold_minutes integer not null default 10 check (threshold_minutes between 1 and 1440),
  stop              boolean not null default true,
  hits              integer not null default 0,
  created_at        timestamptz not null default now()
);
create index if not exists idx_mod_rules_guild on mod_rules(guild_id);
create index if not exists idx_mod_rules_ruleset on mod_rules(ruleset_id);
alter table mod_rules enable row level security;

create table if not exists mod_rule_logs (
  id         bigserial primary key,
  guild_id   text not null references guilds(guild_id) on delete cascade,
  rule_id    bigint,
  rule_name  text not null,
  user_id    text not null,
  channel_id text,
  trigger    text not null,
  effects    text[] not null default '{}',
  created_at timestamptz not null default now()
);
create index if not exists idx_mod_rule_logs_guild on mod_rule_logs(guild_id, id desc);
alter table mod_rule_logs enable row level security;

-- Moderation rules, second part: a rule can be tried without punishing (`dry_run`), the counters of violations and the heat are kept here (so they survive a
-- restart of the bot), and the join gate and the raid detector of a server have their own row. See db/modRules.ts.
alter table mod_rules add column if not exists dry_run boolean not null default false;
alter table mod_rule_settings add column if not exists ignore_bots boolean not null default true;
alter table mod_rule_settings add column if not exists heat_decay integer not null default 10 check (heat_decay between 0 and 1000);
alter table mod_rule_settings add column if not exists quarantine_role_id text;

create table if not exists mod_rule_violations (
  id       bigserial primary key,
  guild_id text not null references guilds(guild_id) on delete cascade,
  user_id  text not null,
  name     text not null,
  at       timestamptz not null default now()
);
create index if not exists idx_mod_rule_violations_lookup on mod_rule_violations(guild_id, user_id, name, at desc);
alter table mod_rule_violations enable row level security;

create table if not exists mod_rule_heat (
  guild_id   text not null references guilds(guild_id) on delete cascade,
  user_id    text not null,
  heat       double precision not null default 0,
  updated_at timestamptz not null default now(),
  primary key (guild_id, user_id)
);
alter table mod_rule_heat enable row level security;

create table if not exists mod_join_gate (
  guild_id              text primary key references guilds(guild_id) on delete cascade,
  enabled               boolean not null default false,
  no_avatar_action      text not null default 'none' check (no_avatar_action in ('none', 'alert', 'timeout', 'kick', 'ban', 'quarantine')),
  account_age_days      integer not null default 0 check (account_age_days between 0 and 365),
  account_age_action    text not null default 'none' check (account_age_action in ('none', 'alert', 'timeout', 'kick', 'ban', 'quarantine')),
  username_list_id      bigint references mod_lists(id) on delete set null,
  username_words        text[] not null default '{}',
  username_action       text not null default 'none' check (username_action in ('none', 'alert', 'timeout', 'kick', 'ban', 'quarantine')),
  timeout_minutes       integer not null default 60 check (timeout_minutes between 1 and 40320),
  raid_joins            integer not null default 0 check (raid_joins between 0 and 500),
  raid_seconds          integer not null default 30 check (raid_seconds between 5 and 600),
  raid_action           text not null default 'alert' check (raid_action in ('alert', 'lockdown', 'kick_new', 'ban_new')),
  raid_lockdown_minutes integer not null default 10 check (raid_lockdown_minutes between 1 and 720),
  raid_alert_channel_id text,
  updated_at            timestamptz not null default now()
);
alter table mod_join_gate enable row level security;

-- ---------------------------------------------------------------------------
-- The permission problems Petto found in a server (db/permissionAlerts.ts, utils/permissionAlerts.ts): when something Petto tried to do failed because it is
-- missing a permission (or a role is above its own), what is missing and where. One row per problem (the same feature, the same request and the same thing
-- missing), however many times it happens: `occurrences` counts them. `last_notified` is the last notice to the staff (one every 24 hours at most). The
-- dashboard shows the rows and checks them again, so a problem that was fixed disappears. It goes with the server (it has guild_id).
-- ---------------------------------------------------------------------------
create table if not exists permission_alerts (
  guild_id      text not null,
  problem_key   text not null,
  feature       text not null,
  kind          text not null check (kind in ('missing', 'hierarchy')),
  needs         jsonb not null default '[]'::jsonb,
  channel_id    text,
  role_id       text,
  role_name     text,
  role_managed  boolean not null default false,
  member_id     text,
  occurrences   integer not null default 1,
  first_seen    timestamptz not null default now(),
  last_seen     timestamptz not null default now(),
  last_notified timestamptz,
  primary key (guild_id, problem_key)
);
create index if not exists permission_alerts_seen_idx on permission_alerts (last_seen);
alter table permission_alerts enable row level security;

-- ---------------------------------------------------------------------------
-- Message roles (db/messageRoles.ts, utils/messageRoles.ts): "at N messages, give this role". `mode` 'total' counts every message since the first rule was made; 'period' counts the messages
-- of the last `period_days` days (and `remove_below` takes the role away when the member falls under it). The counts are only kept for servers that have rules: the total of each
-- member in message_role_totals, and the messages of each day in message_role_days (days older than a year are deleted every day). Both go with the server (they have guild_id).
-- ---------------------------------------------------------------------------
create table if not exists message_roles (
  id           bigserial primary key,
  guild_id     text not null references guilds(guild_id) on delete cascade,
  role_id      text not null,
  messages     integer not null check (messages between 1 and 10000000),
  mode         text not null default 'total' check (mode in ('total', 'period')),
  period_days  integer not null default 0 check (period_days between 0 and 365),
  remove_below boolean not null default false,
  enabled      boolean not null default true,
  created_at   timestamptz not null default now(),
  check ((mode = 'total' and period_days = 0 and remove_below = false) or (mode = 'period' and period_days >= 1)),
  unique (guild_id, role_id, messages, mode, period_days)
);
create index if not exists idx_message_roles_guild on message_roles(guild_id);
alter table message_roles enable row level security;

create table if not exists message_role_totals (
  guild_id   text not null references guilds(guild_id) on delete cascade,
  user_id    text not null,
  messages   bigint not null default 0,
  updated_at timestamptz not null default now(),
  primary key (guild_id, user_id)
);
alter table message_role_totals enable row level security;

create table if not exists message_role_days (
  guild_id text not null references guilds(guild_id) on delete cascade,
  user_id  text not null,
  day      date not null,
  messages integer not null default 0,
  primary key (guild_id, user_id, day)
);
create index if not exists idx_message_role_days_day on message_role_days(day);
alter table message_role_days enable row level security;

-- ---------------------------------------------------------------------------
-- Stay in voice (db/stayVoice.ts, utils/stayVoice.ts, commands/utility/247.ts): Petto stays in one voice channel of the server for good, with a status on the channel.
-- `status` is the text the maintainers of the server chose (null: the default text, in the language of the server); `deaf` joins with the sound off; `enabled` is the switch
-- (the channel is kept when it is off, so the dashboard can turn it on again). It goes with the server (it has guild_id).
-- ---------------------------------------------------------------------------
create table if not exists stay_voice (
  guild_id   text primary key references guilds(guild_id) on delete cascade,
  channel_id text not null,
  status     text check (status is null or char_length(status) <= 120),
  deaf       boolean not null default true,
  enabled    boolean not null default true,
  updated_by text,
  updated_at timestamptz not null default now()
);
alter table stay_voice enable row level security;

-- ---------------------------------------------------------------------------
-- Personal birthday: the one a person saves with `/birthday set` where Petto is not a member (their own installation: another server, a direct message, a group chat).
-- A server's own birthdays are in `birthdays`; this one belongs to the person, and only they can see it (`/birthday view`). It has no server, so nothing deletes it but them.
-- ---------------------------------------------------------------------------
create table if not exists user_birthdays (
  user_id    text primary key,
  month      smallint not null check (month between 1 and 12),
  day        smallint not null check (day between 1 and 31),
  year       smallint check (year is null or year between 1900 and 2100),
  updated_at timestamptz not null default now()
);
alter table user_birthdays enable row level security;

-- ---------------------------------------------------------------------------
-- The profile of a person (the image of `/profile`): the badges they have turned on or been given, and the ones they put in the showcase.
-- It belongs to the person and has no server; `deleteProfile` (db/userProfile.ts) forgets all of it when they ask for their data to be deleted.
-- The badge of a plan is not here: it follows the plan they pay for.
-- ---------------------------------------------------------------------------
create table if not exists user_badges (
  user_id    text not null,
  badge_id   text not null check (char_length(badge_id) between 1 and 40),
  source     text not null check (source in ('self', 'team', 'shop', 'status')),
  frame      text not null default 'normal' check (frame in ('normal', 'bright', 'divine')),
  granted_at timestamptz not null default now(),
  primary key (user_id, badge_id)
);
-- The frame a person chose to show on a badge, among the ones they have (nothing: it shows the best one it has, `frame`).
alter table user_badges add column if not exists shown_frame text check (shown_frame in ('normal', 'bright', 'divine'));
alter table user_badges enable row level security;

create table if not exists user_profile (
  user_id    text primary key,
  showcase   text[] not null default '{}' check (cardinality(showcase) <= 6),
  updated_at timestamptz not null default now()
);
alter table user_profile enable row level security;

-- Ceramos: the currency of the profile. One wallet per person (no server) and a ledger of every movement; the balance never goes below zero.
create table if not exists ceramos_wallets (
  user_id    text primary key,
  balance    bigint not null default 0 check (balance >= 0),
  last_daily date,
  updated_at timestamptz not null default now()
);
alter table ceramos_wallets enable row level security;

create table if not exists ceramos_ledger (
  id         bigserial primary key,
  user_id    text not null,
  delta      bigint not null,
  reason     text not null check (char_length(reason) between 1 and 40),
  ref        text check (ref is null or char_length(ref) <= 80),
  by_user    text,
  created_at timestamptz not null default now()
);
create index if not exists ceramos_ledger_user_idx on ceramos_ledger (user_id, id desc);
alter table ceramos_ledger enable row level security;

-- Badges made in the editor of the team: the words in each language, the picture, the tab, the rarity, the price (0 is free), the days of the sale, the plan it asks
-- for and the rule that gives it by itself. Taking one off sale (active = false) hides it from the shop; whoever has it keeps it.
create table if not exists custom_badges (
  id          text primary key check (id ~ '^[a-z0-9][a-z0-9-]{2,39}$'),
  names       jsonb not null,
  category    text not null default 'special' check (category in ('special', 'status', 'fablo', 'country', 'language')),
  rarity      text not null default 'common' check (rarity in ('common', 'rare', 'epic', 'legendary')),
  price       integer not null default 0 check (price >= 0 and price <= 100000),
  color       text not null default '#8f7bd6' check (color ~ '^#[0-9a-fA-F]{6}$'),
  image       bytea check (image is null or octet_length(image) <= 262144),
  image_type  text check (image_type is null or image_type in ('image/png', 'image/jpeg', 'image/gif', 'image/webp')),
  sale_from   timestamptz,
  sale_until  timestamptz,
  plan_min    text check (plan_min in ('bronze', 'silver', 'gold')),
  grant_rule  text check (grant_rule in ('voter', 'booster', 'partner', 'server_boost')),
  active      boolean not null default true,
  created_by  text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
alter table custom_badges enable row level security;

-- Shop of the profile, round two: packs (a named group of badges, banners or name fonts that can be free, for a plan, for a season or sold whole), the pieces of
-- the shop that are not badges (banners and name fonts, with their file), what a person has of them, the changes the team makes to the badges of the code
-- (their words, colour, price, picture), and the banner and font a person has on.
alter table custom_badges add column if not exists pack_id text;

create table if not exists shop_packs (
  id          text primary key check (id ~ '^[a-z0-9][a-z0-9-]{2,39}$'),
  kind        text not null check (kind in ('badge', 'banner', 'font')),
  names       jsonb not null,
  color       text not null default '#8f7bd6' check (color ~ '^#[0-9a-fA-F]{6}$'),
  price       integer check (price is null or (price >= 0 and price <= 1000000)),
  free        boolean not null default false,
  sale_from   timestamptz,
  sale_until  timestamptz,
  plan_min    text check (plan_min in ('bronze', 'silver', 'gold')),
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
alter table shop_packs enable row level security;
insert into shop_packs (id, kind, names, color, free) values ('fablo', 'badge', '{"en": "Fablo pack", "es": "Paquete Fablo", "pt-BR": "Pacote Fablo"}'::jsonb, '#ff8fc2', true) on conflict (id) do nothing;
-- The packs the shop starts with (the team edits them afterwards and a restart never overwrites that): five of banners and two of name fonts.
insert into shop_packs (id, kind, names, color, free) values ('gta-vi', 'banner', '{"en": "GTA VI", "es": "GTA VI", "pt-BR": "GTA VI"}'::jsonb, '#ff7ab8', true) on conflict (id) do nothing;
insert into shop_packs (id, kind, names, color, free) values ('forza-minecraft-halo', 'banner', '{"en": "Forza, Minecraft and Halo", "es": "Forza, Minecraft y Halo", "pt-BR": "Forza, Minecraft e Halo"}'::jsonb, '#7dd3a8', true) on conflict (id) do nothing;
insert into shop_packs (id, kind, names, color, free) values ('sanrio', 'banner', '{"en": "Sanrio", "es": "Sanrio", "pt-BR": "Sanrio"}'::jsonb, '#ffb3d9', true) on conflict (id) do nothing;
insert into shop_packs (id, kind, names, color, free) values ('call-of-duty', 'banner', '{"en": "Call of Duty", "es": "Call of Duty", "pt-BR": "Call of Duty"}'::jsonb, '#9aa4b2', true) on conflict (id) do nothing;
insert into shop_packs (id, kind, names, color, free, price) values ('landscapes', 'banner', '{"en": "Cities and landscapes", "es": "Ciudades y paisajes", "pt-BR": "Cidades e paisagens"}'::jsonb, '#7cb7ff', false, 800) on conflict (id) do nothing;
insert into shop_packs (id, kind, names, color, free, price) values ('retro-arcade', 'font', '{"en": "Retro and arcade", "es": "Retro y arcade", "pt-BR": "Retrô e arcade"}'::jsonb, '#c4a5ff', false, 700) on conflict (id) do nothing;
insert into shop_packs (id, kind, names, color, free, price) values ('elegant-serif', 'font', '{"en": "Elegant letters", "es": "Letras elegantes", "pt-BR": "Letras elegantes"}'::jsonb, '#ffd23f', false, 400) on conflict (id) do nothing;

create table if not exists shop_items (
  kind        text not null check (kind in ('banner', 'font')),
  id          text not null check (id ~ '^[a-z0-9][a-z0-9-]{2,39}$'),
  pack_id     text,
  names       jsonb not null,
  rarity      text not null default 'common' check (rarity in ('common', 'rare', 'epic', 'legendary')),
  price       integer check (price is null or (price >= 0 and price <= 100000)),
  file        bytea check (file is null or octet_length(file) <= 1048576),
  file_type   text check (file_type is null or file_type in ('image/png', 'image/jpeg', 'image/webp', 'font/ttf', 'font/otf', 'font/woff2')),
  sale_from   timestamptz,
  sale_until  timestamptz,
  plan_min    text check (plan_min in ('bronze', 'silver', 'gold')),
  active      boolean not null default true,
  created_by  text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (kind, id)
);
alter table shop_items enable row level security;
-- Who made the picture of a banner (shown under it in the shop, as "© Studio"); empty for pieces without one.
alter table shop_items add column if not exists credit text check (credit is null or char_length(credit) <= 120);

create table if not exists user_items (
  user_id      text not null,
  kind         text not null check (kind in ('banner', 'font')),
  item_id      text not null,
  source       text not null default 'shop' check (source in ('shop', 'pack', 'free', 'team')),
  acquired_at  timestamptz not null default now(),
  primary key (user_id, kind, item_id)
);
alter table user_items enable row level security;

create table if not exists badge_overrides (
  id          text primary key check (id ~ '^[a-z0-9][a-z0-9-]{1,39}$'),
  names       jsonb,
  color       text check (color is null or color ~ '^#[0-9a-fA-F]{6}$'),
  rarity      text check (rarity is null or rarity in ('common', 'rare', 'epic', 'legendary')),
  price       integer check (price is null or (price >= 0 and price <= 100000)),
  image       bytea check (image is null or octet_length(image) <= 262144),
  image_type  text check (image_type is null or image_type in ('image/png', 'image/jpeg', 'image/gif', 'image/webp')),
  pack_id     text,
  active      boolean,
  updated_at  timestamptz not null default now()
);
alter table badge_overrides enable row level security;

alter table user_profile add column if not exists banner_id text;
alter table user_profile add column if not exists font_id text;

-- The plan a person pays for (Bronze, Silver or Gold), one row for each person. `ends_at` is the end of the period that is paid or given (null: no end yet); a plan
-- that is past its end is not active. `source` says who put it there: the team by hand now, and the payment service later. Nothing of it belongs to a server.
create table if not exists user_plans (
  user_id     text primary key,
  plan        text not null check (plan in ('bronze', 'silver', 'gold')),
  ends_at     timestamptz,
  renews      boolean not null default false,
  source      text not null default 'team' check (source in ('team', 'payment')),
  granted_by  text,
  note        text check (note is null or char_length(note) <= 200),
  started_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
alter table user_plans enable row level security;

-- How a person wants their own rank card to look (the one every server that has not designed its own shows): colors of the bar and the text, the font, the layout, the
-- avatar shape, the theme and the background. `gradient_paid` remembers that the two-color bar was already paid, so changing it back and forth costs nothing more.
create table if not exists user_rank_card (
  user_id        text primary key,
  settings       jsonb not null default '{}'::jsonb,
  gradient_paid  boolean not null default false,
  updated_at     timestamptz not null default now()
);
alter table user_rank_card enable row level security;

-- The packs of ceramos that were paid (one row for each payment of the payment service): the order id is the key, so the same payment arriving twice (the service sends events again)
-- gives the ceramos only once.
create table if not exists ceramos_orders (
  order_id    text primary key,
  user_id     text not null,
  pack        text not null,
  coins       integer not null check (coins > 0),
  created_at  timestamptz not null default now()
);
alter table ceramos_orders add column if not exists refunded_at timestamptz;
alter table ceramos_orders enable row level security;

-- Who of the team may give ceramos from the dashboard, and how much (one row). The owner can always give and has no daily limit.
create table if not exists ceramos_grant_settings (
  id            int primary key default 1 check (id = 1),
  enabled       boolean not null default true,
  max_per_grant int not null default 5000,
  max_per_day   int not null default 20000,
  people        text[] not null default '{}',
  updated_at    timestamptz not null default now()
);
alter table ceramos_grant_settings enable row level security;

-- Keys of the read-only API: each person can make up to 3. Only the hash of a key is kept (the key itself is shown once, when it is made).
create table if not exists api_keys (
  id         bigserial primary key,
  user_id    text not null,
  key_hash   text not null unique,
  label      text not null default '',
  created_at timestamptz not null default now(),
  last_used  timestamptz
);
create index if not exists api_keys_user_idx on api_keys (user_id);
alter table api_keys enable row level security;

-- Missions already claimed: one row for each person, mission and period (the day or the week), so a mission pays once for each period.
create table if not exists mission_claims (
  user_id    text not null,
  mission_id text not null,
  period_key text not null,
  claimed_at timestamptz not null default now(),
  primary key (user_id, mission_id, period_key)
);
alter table mission_claims enable row level security;

-- Own pictures (a background of the rank card made by the person): the policy they accepted, the picture waiting for review and the one that was approved (one of each at most),
-- and the people who cannot upload any more. Only a picture the team approved is ever drawn.
create table if not exists user_policy (
  user_id     text primary key,
  version     int not null,
  accepted_at timestamptz not null default now()
);
alter table user_policy enable row level security;
create table if not exists user_uploads (
  user_id            text primary key,
  approved           bytea check (approved is null or octet_length(approved) <= 1048576),
  approved_at        timestamptz,
  pending            bytea check (pending is null or octet_length(pending) <= 1048576),
  pending_at         timestamptz,
  last_reject_reason text,
  last_reject_at     timestamptz,
  removed_reason     text
);
alter table user_uploads add column if not exists screened boolean not null default false;
alter table user_uploads enable row level security;
create table if not exists upload_blocks (
  user_id    text primary key,
  reason     text not null default '',
  by_user    text,
  created_at timestamptz not null default now()
);
alter table upload_blocks enable row level security;

-- Own badges (Bronze 1, Silver 2, Gold 4): the badge a person made (a name and a picture) waits here for the team. When it is approved it becomes a badge of the editor
-- (`custom_badges`, id `own-<person>-<slot>`, off sale, so only its maker has it) and this row goes away; a new one for the same slot waits here until it is approved.
create table if not exists user_own_badges (
  user_id      text not null,
  slot         smallint not null check (slot between 1 and 4),
  name         text not null check (char_length(name) between 2 and 24),
  image        bytea not null check (octet_length(image) <= 262144),
  screened     boolean not null default false,
  submitted_at timestamptz not null default now(),
  primary key (user_id, slot)
);
alter table user_own_badges enable row level security;

-- Streaks: each server decides what counts as an active day (messages and minutes in voice that day). The streak itself is worked out from activity_members, so nothing is stored for it.
create table if not exists streak_config (
  guild_id           text primary key references guilds(guild_id) on delete cascade,
  enabled            boolean not null default true,
  min_messages       int not null default 1 check (min_messages between 0 and 1000),
  min_voice_minutes  int not null default 0 check (min_voice_minutes between 0 and 1440),
  updated_at         timestamptz not null default now()
);
alter table streak_config add column if not exists mode text not null default 'any' check (mode in ('messages', 'voice', 'any', 'both'));
alter table streak_config add column if not exists announce_channel_id text;
alter table streak_config add column if not exists milestones int[] not null default '{3,7,14,30,60,100,365}';
alter table streak_config add column if not exists guild_freezes int not null default 0 check (guild_freezes between 0 and 10);
alter table streak_config add column if not exists reset_at date;
alter table streak_config add column if not exists grace_minutes int not null default 0 check (grace_minutes between 0 and 180);
alter table streak_config add column if not exists dm_reminder boolean not null default false;
alter table streak_config add column if not exists dm_lost boolean not null default false;
alter table streak_config add column if not exists nickname_enabled boolean not null default false;
-- What counts as a message for the streak (all of it off by default, so the streaks keep reading activity_members): at least this many characters, one counted message every so many
-- seconds, only (or everywhere but) some channels or roles, and a reaction that counts as a message. When any of it is on, the messages of the days from `counting_since` on are
-- counted apart in streak_days (a number for each person and day, never what was said); the days before keep what activity_members says.
alter table streak_config add column if not exists min_length int not null default 0 check (min_length between 0 and 500);
alter table streak_config add column if not exists cooldown_seconds int not null default 0 check (cooldown_seconds between 0 and 3600);
alter table streak_config add column if not exists channel_mode text not null default 'all' check (channel_mode in ('all', 'only', 'except'));
alter table streak_config add column if not exists channel_ids text[] not null default '{}';
alter table streak_config add column if not exists role_mode text not null default 'all' check (role_mode in ('all', 'only', 'except'));
alter table streak_config add column if not exists role_ids text[] not null default '{}';
alter table streak_config add column if not exists reactions_count boolean not null default false;
alter table streak_config add column if not exists counting_since date;
create table if not exists streak_days (
  guild_id text not null references guilds(guild_id) on delete cascade,
  user_id  text not null,
  day      date not null,
  messages int not null default 0 check (messages >= 0),
  primary key (guild_id, user_id, day)
);
create index if not exists idx_streak_days_guild_day on streak_days(guild_id, day);
alter table streak_days enable row level security;

alter table streak_config add column if not exists nickname_emoji text not null default '🔥' check (char_length(nickname_emoji) <= 8);
alter table streak_config enable row level security;
-- Members who asked not to get the messages of the streaks (the reminder and the lost streak by DM) nor the streak in their nickname.
create table if not exists streak_optout (
  user_id text primary key,
  created_at timestamptz not null default now()
);
alter table streak_optout enable row level security;
-- The contact email a person chose to give (optional): the Terms say Petto may write to it about the policies and about what was asked to delete. It is saved only by the person,
-- from the Preferences page of the dashboard, and it is deleted with the rest of their data.
create table if not exists user_contact (
  user_id    text primary key,
  email      text not null check (char_length(email) between 5 and 254),
  updated_at timestamptz not null default now()
);
alter table user_contact enable row level security;
-- What was already sent (a reminder or a lost-streak message at most once a day for each member and server).
create table if not exists streak_notices (
  guild_id text not null references guilds(guild_id) on delete cascade,
  user_id  text not null,
  kind     text not null check (kind in ('reminder', 'lost')),
  day      date not null,
  primary key (guild_id, user_id, kind, day)
);
alter table streak_notices enable row level security;
-- Roles given when a streak reaches a number of days, and what was already given or announced (so nothing is repeated).
create table if not exists streak_roles (
  guild_id text not null references guilds(guild_id) on delete cascade,
  days     int  not null check (days between 1 and 3650),
  role_id  text not null,
  primary key (guild_id, days)
);
alter table streak_roles enable row level security;
create table if not exists streak_awards (
  guild_id   text not null references guilds(guild_id) on delete cascade,
  user_id    text not null,
  days       int  not null,
  awarded_at timestamptz not null default now(),
  primary key (guild_id, user_id, days)
);
alter table streak_awards enable row level security;

-- Each server's independent economy. It never touches the global ceramos wallets.
create table if not exists server_economy_config (
  guild_id text primary key references guilds(guild_id) on delete cascade,
  enabled boolean not null default false,
  settings jsonb not null default '{}'::jsonb,
  updated_by text,
  updated_at timestamptz not null default now()
);
create table if not exists server_economy_balances (
  guild_id text not null references guilds(guild_id) on delete cascade,
  user_id text not null,
  wallet bigint not null default 0 check (wallet >= 0),
  bank bigint not null default 0 check (bank >= 0),
  updated_at timestamptz not null default now(),
  primary key (guild_id, user_id)
);
create table if not exists server_economy_ledger (
  id bigserial primary key,
  guild_id text not null references guilds(guild_id) on delete cascade,
  user_id text not null,
  delta_wallet bigint not null default 0,
  delta_bank bigint not null default 0,
  reason text not null check (char_length(reason) between 1 and 80),
  actor_id text,
  created_at timestamptz not null default now()
);
create index if not exists idx_server_economy_ledger_guild_date on server_economy_ledger(guild_id, created_at desc);
create index if not exists idx_server_economy_ledger_user_date on server_economy_ledger(guild_id, user_id, created_at desc);
create table if not exists server_economy_shop_items (
  id bigserial primary key,
  guild_id text not null references guilds(guild_id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  description text not null default '' check (char_length(description) <= 300),
  category text not null default 'General' check (char_length(category) between 1 and 40),
  price bigint not null check (price between 1 and 1000000000000),
  role_id text,
  stock integer check (stock is null or stock >= 0),
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (guild_id, name)
);
alter table server_economy_shop_items add column if not exists category text not null default 'General';
create table if not exists server_economy_coupons (
  id bigserial primary key,
  guild_id text not null references guilds(guild_id) on delete cascade,
  code text not null check (char_length(code) between 3 and 24),
  discount_percent integer not null check (discount_percent between 1 and 90),
  max_uses integer check (max_uses is null or max_uses > 0),
  used_count integer not null default 0 check (used_count >= 0),
  expires_at timestamptz,
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  unique(guild_id, code)
);
create table if not exists server_economy_coupon_uses (
  guild_id text not null references guilds(guild_id) on delete cascade,
  coupon_id bigint not null references server_economy_coupons(id) on delete cascade,
  user_id text not null,
  used_at timestamptz not null default now(),
  primary key(guild_id,coupon_id,user_id)
);
create index if not exists idx_server_economy_coupons_guild on server_economy_coupons(guild_id, enabled, id desc);
create index if not exists idx_server_economy_shop_guild on server_economy_shop_items(guild_id, enabled, id);
create table if not exists server_economy_cooldowns (
  guild_id text not null references guilds(guild_id) on delete cascade,
  user_id text not null,
  action text not null,
  next_at timestamptz not null,
  primary key (guild_id, user_id, action)
);
create table if not exists server_economy_inventory (
  guild_id text not null references guilds(guild_id) on delete cascade,
  user_id text not null,
  item_id bigint not null references server_economy_shop_items(id) on delete cascade,
  quantity integer not null default 1 check (quantity > 0),
  purchased_at timestamptz not null default now(),
  primary key (guild_id, user_id, item_id)
);
create table if not exists server_economy_drops (
  id text primary key,
  guild_id text not null references guilds(guild_id) on delete cascade,
  channel_id text not null,
  message_id text,
  amount bigint not null check (amount >= 0),
  expires_at timestamptz not null,
  claimed_by text,
  claimed_at timestamptz
);
create index if not exists idx_server_economy_drops_guild_expiry on server_economy_drops(guild_id, expires_at desc);
alter table server_economy_config enable row level security;
alter table server_economy_balances enable row level security;
alter table server_economy_ledger enable row level security;
alter table server_economy_shop_items enable row level security;
alter table server_economy_coupons enable row level security;
alter table server_economy_coupon_uses enable row level security;
alter table server_economy_cooldowns enable row level security;
alter table server_economy_inventory enable row level security;
alter table server_economy_drops enable row level security;

-- ── Geometry Dash (Motor GP1: Hardest List + automatic alerts) ────────────────
create table if not exists gd_hardest_config (
  guild_id       text primary key,
  channel_id     text,
  log_channel_id text,
  top_channel_id text,
  top_message_id text,
  entries        jsonb not null default '[]'::jsonb,
  pending        jsonb not null default '{}'::jsonb,
  updated_at     timestamptz not null default now()
);
alter table gd_hardest_config enable row level security;

create table if not exists gd_notify_config (
  guild_id          text primary key,
  rated_channel_id  text,
  rated_role_id     text,
  daily_channel_id  text,
  daily_role_id     text,
  weekly_channel_id text,
  weekly_role_id    text,
  event_channel_id  text,
  event_role_id     text,
  show_banner       boolean not null default true,
  show_description  boolean not null default false,
  show_buttons      boolean not null default false,
  updated_at        timestamptz not null default now()
);
alter table gd_notify_config add column if not exists show_banner boolean not null default true;
alter table gd_notify_config add column if not exists show_description boolean not null default false;
alter table gd_notify_config add column if not exists show_buttons boolean not null default false;
alter table gd_notify_config enable row level security;

create table if not exists gd_notify_state (
  kind       text primary key,
  last_key   text not null,
  updated_at timestamptz not null default now()
);
alter table gd_notify_state enable row level security;

create table if not exists gd_notify_messages (
  channel_id text not null,
  message_id text not null,
  guild_id   text not null,
  kind       text not null,
  level_id   text not null,
  difficulty text not null,
  stars      integer not null default 0,
  role_id    text,
  sent_at    timestamptz not null default now(),
  primary key (channel_id, message_id)
);
create index if not exists gd_notify_messages_sent_idx on gd_notify_messages (sent_at);
alter table gd_notify_messages enable row level security;
