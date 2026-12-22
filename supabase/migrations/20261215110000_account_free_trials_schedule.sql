create extension if not exists pg_cron with schema extensions;

create or replace function public.sweep_account_free_trials_fallback()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Fallback for the Firebase sweep: only touches trials Firebase has missed for 30 minutes.
  update public.account_free_trials
     set status = 'read_only',
         read_only_at = now(),
         archive_at = now() + interval '30 days',
         updated_at = now()
   where status = 'trialing'
     and ends_at < now() - interval '30 minutes';

  update public.account_free_trials
     set status = 'archived',
         archived_at = now(),
         updated_at = now()
   where status = 'read_only'
     and archive_at < now() - interval '30 minutes';
end;
$$;

select cron.unschedule(jobid)
from cron.job
where jobname = 'account-free-trials-fallback';

select cron.schedule(
  'account-free-trials-fallback',
  '*/15 * * * *',
  $$select public.sweep_account_free_trials_fallback();$$
);
