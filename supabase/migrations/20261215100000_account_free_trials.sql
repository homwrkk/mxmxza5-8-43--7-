create table if not exists public.account_free_trials (
  user_id uuid primary key references auth.users (id) on delete cascade,
  status text not null default 'trialing' check (status in ('trialing', 'read_only', 'archived')),
  started_at timestamptz not null default now(),
  ends_at timestamptz not null,
  read_only_at timestamptz,
  ending_reminder_status text not null default 'pending'
    check (ending_reminder_status in ('pending', 'sending', 'sent', 'failed')),
  ending_reminder_attempts int not null default 0,
  ending_reminder_claimed_at timestamptz,
  ending_reminder_sent_at timestamptz,
  ending_reminder_message_id text,
  ended_notice_status text not null default 'pending'
    check (ended_notice_status in ('pending', 'sending', 'sent', 'failed')),
  ended_notice_attempts int not null default 0,
  ended_notice_claimed_at timestamptz,
  ended_notice_sent_at timestamptz,
  ended_notice_message_id text,
  archive_at timestamptz,
  archived_at timestamptz,
  updated_at timestamptz not null default now()
);

create index if not exists account_free_trials_trialing_ends_idx
  on public.account_free_trials (ends_at) where status = 'trialing';

create index if not exists account_free_trials_read_only_archive_idx
  on public.account_free_trials (archive_at) where status = 'read_only';

alter table public.account_free_trials enable row level security;

drop policy if exists "Users read their own free trial" on public.account_free_trials;
create policy "Users read their own free trial"
  on public.account_free_trials
  for select
  to authenticated
  using (user_id = auth.uid());

create or replace function public.sync_account_free_trial()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.role in ('guest', 'manager')
     or (new.role = 'worker' and new.service_category = 'external') then
    insert into public.account_free_trials (user_id, ends_at)
    values (new.user_id, now() + interval '14 days')
    on conflict (user_id) do nothing;
  else
    delete from public.account_free_trials
     where user_id = new.user_id
       and status = 'trialing';
  end if;
  return new;
end;
$$;

drop trigger if exists sync_account_free_trial on public.user_profiles;
create trigger sync_account_free_trial
  after insert or update of role, service_category on public.user_profiles
  for each row execute function public.sync_account_free_trial();

create or replace function public.reset_failed_trial_notices_on_email_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.account_free_trials
     set ending_reminder_status = case when ending_reminder_status = 'failed' then 'pending' else ending_reminder_status end,
         ending_reminder_attempts = case when ending_reminder_status = 'failed' then 0 else ending_reminder_attempts end,
         ended_notice_status = case when ended_notice_status = 'failed' then 'pending' else ended_notice_status end,
         ended_notice_attempts = case when ended_notice_status = 'failed' then 0 else ended_notice_attempts end,
         updated_at = now()
   where user_id = new.user_id
     and (ending_reminder_status = 'failed' or ended_notice_status = 'failed');
  return new;
end;
$$;

create table if not exists public.trial_email_reset_state (
  id int primary key default 1 check (id = 1),
  applied_version int not null default 0
);

insert into public.trial_email_reset_state (id) values (1) on conflict (id) do nothing;

alter table public.trial_email_reset_state enable row level security;

revoke all on function public.reset_failed_trial_notices_on_email_change() from public, anon, authenticated;

drop trigger if exists reset_failed_trial_notices_on_email_change on public.user_profiles;
create trigger reset_failed_trial_notices_on_email_change
  after update of email on public.user_profiles
  for each row
  when (old.email is distinct from new.email)
  execute function public.reset_failed_trial_notices_on_email_change();
