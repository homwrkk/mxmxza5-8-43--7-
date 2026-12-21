create extension if not exists pg_cron with schema extensions;
create extension if not exists pg_net with schema extensions;

select cron.unschedule(jobid)
from cron.job
where jobname = 'account-free-trials';

select cron.schedule(
  'account-free-trials',
  '*/15 * * * *',
  $$
    select net.http_post(
      url := current_setting('app.account_free_trials_url'),
      headers := jsonb_build_object(
        'content-type', 'application/json',
        'x-account-trials-secret', (
          select decrypted_secret
          from vault.decrypted_secrets
          where name = 'account_free_trials_secret'
          limit 1
        )
      ),
      body := '{}'::jsonb,
      timeout_milliseconds := 15000
    );
  $$
);
