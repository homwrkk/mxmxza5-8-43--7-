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

The `/consultancy` hero button reads "Start free trial" and links to `/register`. No trial exists yet: no trial period, trial status, or billing trial logic. `client/pages/BillingPlansPage.tsx` still shows placeholder upgrade alerts.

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

Open questions:

- Is the trial per organization (the manager account) or per user?
- Which account roles get the trial?
- How long archived data is retained, and does that match the privacy notice?

- Page references: `client/pages/ConsultancyLandingPage.tsx` (hero primary button)

## 5. Relabel "Worker" as "Team"

Replace user-visible "Worker" wording with "Team" on `/register` and elsewhere. Decide first whether this is copy-only (keeping the internal `worker` role value and routes) or a full role and schema rename with migration.

- Page references: none on the landing page. Affects `client/pages/RegisterPage.tsx` (role cards around lines 599–623) and other user-facing copy.
