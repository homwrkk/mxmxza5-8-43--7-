const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const sweepSecret = Deno.env.get("ACCOUNT_FREE_TRIALS_SECRET")!;
const brevoApiKey = Deno.env.get("BREVO_API_KEY")!;
const senderEmail = Deno.env.get("BREVO_SENDER_EMAIL")!;
const senderName = Deno.env.get("BREVO_SENDER_NAME")!;
const appUrl = Deno.env.get("PUBLIC_APP_URL")!;

const reminderWindowMs = 3 * 24 * 60 * 60 * 1000;
const readOnlyRetentionMs = 30 * 24 * 60 * 60 * 1000;

const headers = {
  apikey: serviceRoleKey,
  Authorization: `Bearer ${serviceRoleKey}`,
  "content-type": "application/json",
};

type TrialRow = { user_id: string; ends_at: string; archive_at: string | null };
type Recipient = { user_id: string; email: string; first_name: string | null };

const encode = (value: string) => encodeURIComponent(value);

const readRows = async <T>(path: string): Promise<T[]> => {
  const response = await fetch(`${supabaseUrl}/rest/v1/${path}`, { headers });
  if (!response.ok) throw new Error(`Unable to read ${path.split("?")[0]}`);
  return (await response.json()) as T[];
};

const patchRows = async <T>(path: string, values: Record<string, unknown>): Promise<T[]> => {
  const response = await fetch(`${supabaseUrl}/rest/v1/${path}`, {
    method: "PATCH",
    headers: { ...headers, Prefer: "return=representation" },
    body: JSON.stringify(values),
  });
  if (!response.ok) throw new Error(`Unable to update ${path.split("?")[0]}`);
  return (await response.json()) as T[];
};

const readRecipients = async (userIds: string[]) => {
  const recipients = new Map<string, Recipient>();
  if (userIds.length === 0) return recipients;
  const rows = await readRows<Recipient>(
    `user_profiles?select=user_id,email,first_name&user_id=in.(${userIds.map(encode).join(",")})`,
  );
  for (const row of rows) recipients.set(row.user_id, row);
  return recipients;
};

const formatDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

const sendEmail = async (to: Recipient, subject: string, textContent: string) => {
  const response = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": brevoApiKey, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      sender: { email: senderEmail, name: senderName },
      to: [{ email: to.email, name: to.first_name ?? undefined }],
      subject,
      textContent,
    }),
  });
  if (!response.ok) throw new Error(`Brevo rejected the email with status ${response.status}`);
};

const greeting = (recipient: Recipient) => `Hi ${recipient.first_name || "there"},`;

const reminderEmail = (recipient: Recipient, trial: TrialRow) => ({
  subject: "Your free trial ends in 3 days",
  text: `${greeting(recipient)}\n\nYour 14-day free trial ends on ${formatDate(trial.ends_at)}. Choose a plan that works for you to keep your work running without interruption:\n${appUrl}/billing/plans\n`,
});

const endedEmail = (recipient: Recipient, trial: TrialRow) => ({
  subject: "Your free trial has ended",
  text: `${greeting(recipient)}\n\nYour free trial has ended, so your account is now disabled and read-only. Choose a plan to continue your work:\n${appUrl}/billing/plans\n\nIf you do not choose a plan, your data will be deleted on ${formatDate(trial.archive_at ?? trial.ends_at)}.\n`,
});

const expireDueTrials = async (nowIso: string) => {
  const archiveAt = new Date(Date.parse(nowIso) + readOnlyRetentionMs).toISOString();
  const expired = await patchRows<{ user_id: string }>(
    `account_free_trials?status=eq.trialing&ends_at=lte.${encode(nowIso)}&select=user_id`,
    { status: "read_only", read_only_at: nowIso, archive_at: archiveAt, updated_at: nowIso },
  );
  return expired.length;
};

const archiveReadOnlyTrials = async (nowIso: string) => {
  const archived = await patchRows<{ user_id: string }>(
    `account_free_trials?status=eq.read_only&archive_at=lte.${encode(nowIso)}&select=user_id`,
    { status: "archived", archived_at: nowIso, updated_at: nowIso },
  );
  return archived.length;
};

const sendPendingNotices = async (nowIso: string) => {
  const reminderCutoff = new Date(Date.parse(nowIso) + reminderWindowMs).toISOString();
  const reminderTrials = await readRows<TrialRow>(
    `account_free_trials?select=user_id,ends_at,archive_at&status=eq.trialing&ending_reminder_sent_at=is.null&ends_at=lte.${encode(reminderCutoff)}`,
  );
  const endedTrials = await readRows<TrialRow>(
    `account_free_trials?select=user_id,ends_at,archive_at&status=eq.read_only&ended_notice_sent_at=is.null`,
  );
  const recipients = await readRecipients([...reminderTrials, ...endedTrials].map((trial) => trial.user_id));

  let reminded = 0;
  let endedNotified = 0;
  let failed = 0;

  for (const trial of reminderTrials) {
    const recipient = recipients.get(trial.user_id);
    if (!recipient?.email) continue;
    try {
      const email = reminderEmail(recipient, trial);
      await sendEmail(recipient, email.subject, email.text);
      await patchRows(`account_free_trials?user_id=eq.${encode(trial.user_id)}&select=user_id`, { ending_reminder_sent_at: nowIso });
      reminded += 1;
    } catch (error) {
      failed += 1;
      console.error("Free trial reminder failed", error);
    }
  }

  for (const trial of endedTrials) {
    const recipient = recipients.get(trial.user_id);
    if (!recipient?.email) continue;
    try {
      const email = endedEmail(recipient, trial);
      await sendEmail(recipient, email.subject, email.text);
      await patchRows(`account_free_trials?user_id=eq.${encode(trial.user_id)}&select=user_id`, { ended_notice_sent_at: nowIso });
      endedNotified += 1;
    } catch (error) {
      failed += 1;
      console.error("Free trial ended notice failed", error);
    }
  }

  return { reminded, endedNotified, failed };
};

Deno.serve(async (request) => {
  if (request.method !== "POST") return Response.json({ error: "Method not allowed" }, { status: 405 });
  if (!sweepSecret || request.headers.get("x-account-trials-secret") !== sweepSecret) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const nowIso = new Date().toISOString();
    const expired = await expireDueTrials(nowIso);
    const notices = await sendPendingNotices(nowIso);
    const archived = await archiveReadOnlyTrials(nowIso);
    return Response.json({ expired, archived, ...notices });
  } catch (error) {
    console.error("Free trial sweep failed", error);
    return Response.json({ error: "Free trial sweep failed" }, { status: 503 });
  }
});
