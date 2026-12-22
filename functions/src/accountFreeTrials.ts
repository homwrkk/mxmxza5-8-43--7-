import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { onSchedule } from "firebase-functions/v2/scheduler";

type TrialRow = {
  user_id: string;
  ends_at: string;
  archive_at: string | null;
  ending_reminder_attempts: number;
  ended_notice_attempts: number;
};
type Recipient = { user_id: string; email: string; first_name: string | null };
type NoticeKind = "ending_reminder" | "ended_notice";
type Email = { subject: string; textContent: string };

const reminderWindowMs = 3 * 24 * 60 * 60 * 1000;
const readOnlyRetentionMs = 30 * 24 * 60 * 60 * 1000;
// Longer than the function timeout, so a claim this old can only come from a crashed run.
const staleClaimMs = 10 * 60 * 1000;
const maxAttempts = 3;

class PermanentEmailError extends Error {}

const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required secret: ${name}`);
  return value;
};

const formatDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

const greeting = (recipient: Recipient) => `Hi ${recipient.first_name || "there"},`;

const sendEmail = async (recipient: Recipient, { subject, textContent }: Email): Promise<string | null> => {
  const response = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": required("BREVO_API_KEY"), "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      sender: { email: required("BREVO_SENDER_EMAIL"), name: required("BREVO_SENDER_NAME") },
      to: [{ email: recipient.email, name: recipient.first_name ?? undefined }],
      subject,
      textContent,
    }),
  });
  if (!response.ok) {
    const message = `Brevo rejected the email with status ${response.status}`;
    const permanent = response.status >= 400 && response.status < 500 && response.status !== 429;
    throw permanent ? new PermanentEmailError(message) : new Error(message);
  }
  const body = (await response.json().catch(() => ({}))) as { messageId?: string };
  return body.messageId ?? null;
};

const claimNotice = async (
  client: SupabaseClient,
  kind: NoticeKind,
  userId: string,
  attempts: number,
  nowIso: string,
) => {
  const result = await client
    .from("account_free_trials")
    .update({
      [`${kind}_status`]: "sending",
      [`${kind}_attempts`]: attempts,
      [`${kind}_claimed_at`]: nowIso,
      updated_at: nowIso,
    })
    .eq("user_id", userId)
    .eq(`${kind}_status`, "pending")
    .select("user_id");
  if (result.error) throw result.error;
  return (result.data ?? []).length > 0;
};

const releaseNotice = async (
  client: SupabaseClient,
  kind: NoticeKind,
  userId: string,
  status: "pending" | "failed",
  nowIso: string,
) => {
  const result = await client
    .from("account_free_trials")
    .update({ [`${kind}_status`]: status, [`${kind}_claimed_at`]: null, updated_at: nowIso })
    .eq("user_id", userId)
    .eq(`${kind}_status`, "sending");
  if (result.error) throw result.error;
};

const markNoticeSent = async (
  client: SupabaseClient,
  kind: NoticeKind,
  userId: string,
  messageId: string | null,
  nowIso: string,
) => {
  const result = await client
    .from("account_free_trials")
    .update({
      [`${kind}_status`]: "sent",
      [`${kind}_sent_at`]: nowIso,
      [`${kind}_message_id`]: messageId,
      updated_at: nowIso,
    })
    .eq("user_id", userId);
  if (result.error) throw result.error;
};

const releaseStaleClaims = async (client: SupabaseClient, kind: NoticeKind, nowIso: string) => {
  const staleBeforeIso = new Date(Date.now() - staleClaimMs).toISOString();
  const attemptsKey = `${kind}_attempts` as const;

  const exhausted = await client
    .from("account_free_trials")
    .update({ [`${kind}_status`]: "failed", [`${kind}_claimed_at`]: null, updated_at: nowIso })
    .eq(`${kind}_status`, "sending")
    .lt(`${kind}_claimed_at`, staleBeforeIso)
    .gte(attemptsKey, maxAttempts);
  if (exhausted.error) throw exhausted.error;

  const retryable = await client
    .from("account_free_trials")
    .update({ [`${kind}_status`]: "pending", [`${kind}_claimed_at`]: null, updated_at: nowIso })
    .eq(`${kind}_status`, "sending")
    .lt(`${kind}_claimed_at`, staleBeforeIso)
    .lt(attemptsKey, maxAttempts);
  if (retryable.error) throw retryable.error;
};

const notify = async (
  client: SupabaseClient,
  kind: NoticeKind,
  trials: TrialRow[],
  recipients: Map<string, Recipient>,
  compose: (recipient: Recipient, trial: TrialRow) => Email,
  nowIso: string,
) => {
  const attemptsKey = `${kind}_attempts` as const;
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  for (const trial of trials) {
    const recipient = recipients.get(trial.user_id);
    if (!recipient?.email) {
      skipped += 1;
      continue;
    }
    try {
      const attempts = trial[attemptsKey] + 1;
      if (!(await claimNotice(client, kind, trial.user_id, attempts, nowIso))) continue;

      let messageId: string | null;
      try {
        messageId = await sendEmail(recipient, compose(recipient, trial));
      } catch (error) {
        const permanent = error instanceof PermanentEmailError || attempts >= maxAttempts;
        await releaseNotice(client, kind, trial.user_id, permanent ? "failed" : "pending", nowIso);
        throw error;
      }

      try {
        await markNoticeSent(client, kind, trial.user_id, messageId, nowIso);
      } catch (error) {
        console.error(`Free trial ${kind} was sent but not recorded and may be sent again`, error);
        throw error;
      }
      sent += 1;
    } catch (error) {
      failed += 1;
      console.error(`Free trial ${kind} failed`, error);
    }
  }
  return { sent, failed, skipped };
};

const requeueFailedNoticesOnNewVersion = async (client: SupabaseClient, nowIso: string) => {
  const version = Number(process.env.TRIAL_EMAIL_RESET_VERSION ?? 0);
  if (!Number.isInteger(version) || version <= 0) return;

  const state = await client.from("trial_email_reset_state").select("applied_version").eq("id", 1).single();
  if (state.error) throw state.error;
  if (version <= state.data.applied_version) return;

  for (const kind of ["ending_reminder", "ended_notice"] as const) {
    const result = await client
      .from("account_free_trials")
      .update({ [`${kind}_status`]: "pending", [`${kind}_attempts`]: 0, updated_at: nowIso })
      .eq(`${kind}_status`, "failed")
      .select("user_id");
    if (result.error) throw result.error;
  }

  const marked = await client
    .from("trial_email_reset_state")
    .update({ applied_version: version })
    .eq("id", 1)
    .lt("applied_version", version);
  if (marked.error) throw marked.error;
  console.log("Free trial failed notices requeued", { version });
};

const runSweep = async () => {
  const client = createClient(required("SUPABASE_URL"), required("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const appUrl = required("PUBLIC_APP_URL");
  const now = new Date();
  const nowIso = now.toISOString();
  const reminderWindowEndIso = new Date(now.getTime() + reminderWindowMs).toISOString();

  await requeueFailedNoticesOnNewVersion(client, nowIso);

  const expired = await client
    .from("account_free_trials")
    .update({
      status: "read_only",
      read_only_at: nowIso,
      archive_at: new Date(now.getTime() + readOnlyRetentionMs).toISOString(),
      updated_at: nowIso,
    })
    .eq("status", "trialing")
    .lte("ends_at", nowIso)
    .select("user_id");
  if (expired.error) throw expired.error;

  const archived = await client
    .from("account_free_trials")
    .update({ status: "archived", archived_at: nowIso, updated_at: nowIso })
    .eq("status", "read_only")
    .lte("archive_at", nowIso)
    .select("user_id");
  if (archived.error) throw archived.error;

  await releaseStaleClaims(client, "ending_reminder", nowIso);
  await releaseStaleClaims(client, "ended_notice", nowIso);

  const reminderTrials = await client
    .from("account_free_trials")
    .select("user_id, ends_at, archive_at, ending_reminder_attempts, ended_notice_attempts")
    .eq("status", "trialing")
    .eq("ending_reminder_status", "pending")
    .gt("ends_at", nowIso)
    .lte("ends_at", reminderWindowEndIso);
  if (reminderTrials.error) throw reminderTrials.error;

  const endedTrials = await client
    .from("account_free_trials")
    .select("user_id, ends_at, archive_at, ending_reminder_attempts, ended_notice_attempts")
    .eq("ended_notice_status", "pending")
    .lte("ends_at", nowIso);
  if (endedTrials.error) throw endedTrials.error;

  const reminders = reminderTrials.data as TrialRow[];
  const ended = endedTrials.data as TrialRow[];
  const userIds = [...new Set([...reminders, ...ended].map((trial) => trial.user_id))];
  const recipients = new Map<string, Recipient>();
  if (userIds.length > 0) {
    const profiles = await client.from("user_profiles").select("user_id, email, first_name").in("user_id", userIds);
    if (profiles.error) throw profiles.error;
    for (const profile of profiles.data as Recipient[]) recipients.set(profile.user_id, profile);
  }

  const reminderResult = await notify(
    client,
    "ending_reminder",
    reminders,
    recipients,
    (recipient, trial) => ({
      subject: "Your free trial ends in 3 days",
      textContent: `${greeting(recipient)}\n\nYour 14-day free trial ends on ${formatDate(trial.ends_at)}. Choose a plan that works for you to keep your work running without interruption:\n${appUrl}/billing/plans\n`,
    }),
    nowIso,
  );

  const endedResult = await notify(
    client,
    "ended_notice",
    ended,
    recipients,
    (recipient, trial) => ({
      subject: "Your free trial has ended",
      textContent: `${greeting(recipient)}\n\nYour free trial has ended, so your account is now disabled and read-only. Choose a plan to continue your work:\n${appUrl}/billing/plans\n\nIf you do not choose a plan, your data will be deleted on ${formatDate(trial.archive_at ?? trial.ends_at)}.\n`,
    }),
    nowIso,
  );

  console.log("Free trial sweep finished", {
    expired: expired.data?.length ?? 0,
    archived: archived.data?.length ?? 0,
    reminded: reminderResult.sent,
    endedNotified: endedResult.sent,
    failed: reminderResult.failed + endedResult.failed,
    skippedWithoutEmail: reminderResult.skipped + endedResult.skipped,
  });
};

export const accountFreeTrialsSweep = onSchedule(
  {
    schedule: "every 15 minutes",
    region: "us-central1",
    timeoutSeconds: 120,
    secrets: ["SUPABASE_SERVICE_ROLE_KEY", "BREVO_API_KEY"],
  },
  runSweep,
);
