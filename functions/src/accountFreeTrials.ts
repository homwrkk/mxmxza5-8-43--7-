import { createClient } from "@supabase/supabase-js";
import { onSchedule } from "firebase-functions/v2/scheduler";

type TrialRow = { user_id: string; ends_at: string; archive_at: string | null };
type Recipient = { user_id: string; email: string; first_name: string | null };

const reminderWindowMs = 3 * 24 * 60 * 60 * 1000;
const readOnlyRetentionMs = 30 * 24 * 60 * 60 * 1000;

const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required secret: ${name}`);
  return value;
};

const formatDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

const greeting = (recipient: Recipient) => `Hi ${recipient.first_name || "there"},`;

const sendEmail = async (recipient: Recipient, subject: string, textContent: string) => {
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
  if (!response.ok) throw new Error(`Brevo rejected the email with status ${response.status}`);
};

const runSweep = async () => {
  const client = createClient(required("SUPABASE_URL"), required("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const appUrl = required("PUBLIC_APP_URL");
  const now = new Date();
  const nowIso = now.toISOString();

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

  const reminderTrials = await client
    .from("account_free_trials")
    .select("user_id, ends_at, archive_at")
    .eq("status", "trialing")
    .is("ending_reminder_sent_at", null)
    .gt("ends_at", nowIso)
    .lte("ends_at", new Date(now.getTime() + reminderWindowMs).toISOString());
  if (reminderTrials.error) throw reminderTrials.error;

  const endedTrials = await client
    .from("account_free_trials")
    .select("user_id, ends_at, archive_at")
    .is("ended_notice_sent_at", null)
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

  let reminded = 0;
  let endedNotified = 0;
  let failed = 0;

  for (const trial of reminders) {
    const recipient = recipients.get(trial.user_id);
    if (!recipient?.email) continue;
    try {
      await sendEmail(
        recipient,
        "Your free trial ends in 3 days",
        `${greeting(recipient)}\n\nYour 14-day free trial ends on ${formatDate(trial.ends_at)}. Choose a plan that works for you to keep your work running without interruption:\n${appUrl}/billing/plans\n`,
      );
      const stamped = await client
        .from("account_free_trials")
        .update({ ending_reminder_sent_at: nowIso })
        .eq("user_id", trial.user_id);
      if (stamped.error) throw stamped.error;
      reminded += 1;
    } catch (error) {
      failed += 1;
      console.error("Free trial reminder failed", error);
    }
  }

  for (const trial of ended) {
    const recipient = recipients.get(trial.user_id);
    if (!recipient?.email) continue;
    try {
      await sendEmail(
        recipient,
        "Your free trial has ended",
        `${greeting(recipient)}\n\nYour free trial has ended, so your account is now disabled and read-only. Choose a plan to continue your work:\n${appUrl}/billing/plans\n\nIf you do not choose a plan, your data will be deleted on ${formatDate(trial.archive_at ?? trial.ends_at)}.\n`,
      );
      const stamped = await client
        .from("account_free_trials")
        .update({ ended_notice_sent_at: nowIso })
        .eq("user_id", trial.user_id);
      if (stamped.error) throw stamped.error;
      endedNotified += 1;
    } catch (error) {
      failed += 1;
      console.error("Free trial ended notice failed", error);
    }
  }

  console.log("Free trial sweep finished", {
    expired: expired.data?.length ?? 0,
    archived: archived.data?.length ?? 0,
    reminded,
    endedNotified,
    failed,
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
