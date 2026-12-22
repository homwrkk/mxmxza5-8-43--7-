# Implementation Backlog

Features the `/consultancy` page now describes as available. The page should not go live until these ship.

## 1. Scheduled maintenance automation

Recurring maintenance tasks generate automatically and notify the assigned team. No recurring or scheduled maintenance capability exists yet.

- Page references: `client/pages/ConsultancyLandingPage.tsx` (Day-to-day operations service area, Set up and train step)

## 2. Automated notifications across task flows

Notifications for assignments, evidence requirements, completions, and overdue items. Notification creation exists only in part today (for example, complaints in `TasksPage.tsx`).

- Page references: `client/pages/ConsultancyLandingPage.tsx` (Day-to-day operations service area, Set up and train step)

## 3. Live, team-level insights on `/management`

Replace hard-coded sample metrics on `/management` with live data from tasks, reviews, and records, and add team-level performance views.

- Page references: `client/pages/ConsultancyLandingPage.tsx` (approach paragraph, Performance column, Measured with care section)

## 4. Free trial

The `/consultancy` hero button reads "Start free trial" and links to `/register`.

Implemented:

- Trial record created when a guest, manager, or external vendor profile is saved (`supabase/migrations/20261215100000_account_free_trials.sql`). Internal staff get no trial.
- Countdown banner in the last 3 days, plus read-only and archived notices (`client/components/layout/FreeTrialBanner.tsx`).
- 15-minute Firebase sweep (`functions/src/accountFreeTrials.ts`, `accountFreeTrialsSweep`) that marks expired trials read-only, archives read-only accounts 30 days later, and sends the 3-day reminder and ended email through Brevo. Each notice moves `pending → sending → sent` on its trial row. A claim older than 10 minutes returns to `pending` for retry, so a crash can delay a notice but not lose it. A duplicate is still possible if Brevo accepts a send and the final `sent` write keeps failing. Each notice gets three attempts; a permanent Brevo rejection (4xx other than 429) marks it `failed` immediately. A profile without an email is skipped and retried on later sweeps. An email change in Supabase Auth syncs to `user_profiles` (`supabase/migrations/20261215120000_sync_user_profile_email.sql`), which resets that user's `failed` notices to `pending`. After fixing a systemic cause (sender config, API key, template), raise `TRIAL_EMAIL_RESET_VERSION` in the functions env and redeploy; the next sweep requeues every `failed` reminder and ended notice once, and `trial_email_reset_state.applied_version` records that the version was applied.
- Postgres fallback (`supabase/migrations/20261215110000_account_free_trials_schedule.sql`) runs every 15 minutes through pg_cron and only changes status for trials or read-only accounts Firebase has missed for 30 minutes. It sends no email, so ended notices wait for Firebase to recover.

Still missing:

- `client/pages/BillingPlansPage.tsx` still shows placeholder upgrade alerts. No plan purchase or card capture exists yet.
- Read-only status only shows a banner. Writes are not blocked at the data layer.
- Existing accounts created before this change have no trial record and are not affected.
- Deployment needs the Firebase secrets `SUPABASE_SERVICE_ROLE_KEY` and `BREVO_API_KEY`, the env values `SUPABASE_URL`, `BREVO_SENDER_EMAIL`, `BREVO_SENDER_NAME`, and `PUBLIC_APP_URL`, and creates one Cloud Scheduler job for `accountFreeTrialsSweep`. Google gives 3 free Cloud Scheduler jobs per billing account.
- `PUBLIC_APP_URL` is the origin users open in the browser for the live web app (for example `https://yourdomain.com`), with no trailing slash or path. It is separate from `SUPABASE_URL` (database API) and `VITE_SUPABASE_URL` (frontend backend address). Earlier Firebase functions did not read it, so a working earlier deployment does not prove it is set. Find it from the live site's address bar or the custom domain in the hosting dashboard. The Vercel address in `client/lib/authRedirect.spec.ts` is a test fixture and is not confirmed as production. Set it in `functions/.env.<firebase-project-id>` and redeploy. The reminder and ended emails link to `${PUBLIC_APP_URL}/billing/plans`, which is still a placeholder.

Deferred (not required for the trial sweep to work):

- Cloud Logging alert for sweep failures. Optional and console-only, done once after `firebase deploy --only functions`. Open Logs Explorer at console.cloud.google.com/logs with the Firebase project selected, then run:

  ```
  resource.type="cloud_run_revision"
  resource.labels.service_name="accountfreetrialssweep"
  severity>=ERROR
  SEARCH("Free trial")
  ```

  The query is pasted into Logs Explorer and is not code in the repo. Firebase v2 functions run on Cloud Run, which is why it uses `cloud_run_revision`. The service only appears after `accountFreeTrialsSweep` has been deployed. Confirm the service name in the resource dropdown if the query returns nothing. Create a log-based counter metric named `trial_sweep_failures`, then create a Cloud Monitoring alert policy on it: sum over 1 hour above 5, with email notification, named "Trial Email Failures". Pricing for user-defined metrics and alert policies was not checked against the live billing page.
- Enforce read-only at the data layer for `read_only` trial accounts. Currently only the banner shows.
- Archived account deletion: either implement the 30-day deletion job or change the ended email wording so it no longer promises deletion.
- Build `/billing/plans` to replace the placeholder in `client/pages/BillingPlansPage.tsx`.

Agreed terms:

- 14-day free trial. No card at signup. All features available.
- About 3 days before expiry: a live countdown shows the time remaining, with a prompt such as "Choose a plan that works for you". The user enters card details during plan selection. Send an email at the same time.
- Email before expiry.
- If the trial ends without a paid plan: email that the account is disabled and content is read-only. Deletion is scheduled for 30 days later, and the user can reactivate by choosing a plan to continue their work.
- User-facing copy says data is deleted at the 30-day mark. Stored data is retained as archived in the database or storage.

Existing infrastructure to build on:

- Email: Brevo, used in `functions/src/index.ts`.
- Payments: Flutterwave, used in `server/routes/flutterwave.ts`. Confirm recurring or tokenised card support before design.
- Scheduling: `pg_cron`, used in `supabase/migrations/20261117100000_books_fx_refresh_schedule.sql`.

Account rules:

- Hotel manager accounts (the organization) get the free trial and then paid plans. Hotel tiers include a generous number of staff seats per tier.
- External vendor accounts (plumbers, contractors, suppliers) are separate business accounts with their own tiers. They also get the 14-day free trial and then pay.
- Guest accounts are separate paid accounts with their own tiers. They also get the 14-day free trial and then pay.
- Internal hotel staff (chefs, waiters, and similar) do not pay or get a trial. They operate under their hotel's plan.
- Archived data is kept in Supabase indefinitely, like other data. Retention must match the privacy notice.

Open questions and recommendations:

- Flutterwave card storage: not confirmed. No tokenisation or recurring-charge code exists in the repo (searched `server/routes/flutterwave.ts` and the TypeScript sources). Recommendation: verify with Flutterwave's documentation or support that card tokens or payment plans are available for the account before designing the billing flow. If they are not, plan for the user to re-enter the card or pay manually at each renewal.
- Pre-expiry email timing: recommendation is one pre-expiry email sent at the three-day mark, alongside the countdown and plan prompt. Send a second email when the trial ends to tell the user the account is now read-only and scheduled for deletion in 30 days. Confirm this before building.
- Staff seats and vendor limits: not yet defined. Recommendation: set hotel tiers by staff seat count (for example, a small tier that covers a typical property's management and key staff, with higher tiers adding more seats), and set vendor and guest tiers by the number of active business users or jobs. Set the exact numbers when pricing is decided.

- Page references: `client/pages/ConsultancyLandingPage.tsx` (hero primary button)

## 5. Relabel "Worker" as "Team"

Replace user-visible "Worker" wording with "Team" on `/register` and elsewhere. Decide first whether this is copy-only (keeping the internal `worker` role value and routes) or a full role and schema rename with migration.

- Page references: none on the landing page. Affects `client/pages/RegisterPage.tsx` (role cards around lines 599–623) and other user-facing copy.
