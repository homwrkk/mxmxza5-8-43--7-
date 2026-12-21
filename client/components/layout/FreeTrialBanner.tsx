import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { supabase, useSupabaseAuth } from "../../lib/supabase";

type FreeTrial = {
  status: "trialing" | "read_only" | "archived";
  ends_at: string;
  archive_at: string | null;
};

const countdownWindowMs = 3 * 24 * 60 * 60 * 1000;

const pad = (value: number) => String(value).padStart(2, "0");

const formatRemaining = (milliseconds: number) => {
  const totalSeconds = Math.floor(milliseconds / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${days}d ${pad(hours)}h ${pad(minutes)}m ${pad(seconds)}s`;
};

const formatDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

const planLink = (
  <Link
    to="/billing/plans"
    className="inline-flex items-center justify-center rounded-full bg-sheraton-navy px-4 py-2 text-sm font-semibold text-white hover:opacity-90"
  >
    Choose a plan
  </Link>
);

export default function FreeTrialBanner() {
  const { session } = useSupabaseAuth();
  const userId = session?.user.id ?? null;
  const [trial, setTrial] = useState<FreeTrial | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!userId) {
      setTrial(null);
      return;
    }
    let active = true;
    supabase
      .from("account_free_trials")
      .select("status, ends_at, archive_at")
      .eq("user_id", userId)
      .maybeSingle()
      .then(({ data, error }) => {
        if (!active) return;
        if (error) {
          console.error("Unable to load free trial status", error);
          return;
        }
        setTrial(data as FreeTrial | null);
      });
    return () => {
      active = false;
    };
  }, [userId]);

  const isTrialing = trial?.status === "trialing";

  useEffect(() => {
    if (!isTrialing) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [isTrialing]);

  if (!trial) return null;

  if (trial.status === "trialing") {
    const remaining = Date.parse(trial.ends_at) - now;
    if (remaining > countdownWindowMs) return null;
    return (
      <div role="status" className="flex flex-col gap-3 border-b border-sheraton-gold bg-sheraton-cream px-4 py-3 text-sm text-sheraton-navy sm:flex-row sm:items-center sm:justify-between sm:px-8">
        {remaining > 0 ? (
          <p>
            Your free trial ends in <span className="font-semibold tabular-nums">{formatRemaining(remaining)}</span>. Choose a plan that works for you.
          </p>
        ) : (
          <p>Your free trial has ended. Choose a plan to keep your work running.</p>
        )}
        {planLink}
      </div>
    );
  }

  if (trial.status === "read_only") {
    return (
      <div role="alert" className="flex flex-col gap-3 border-b border-sheraton-gold bg-sheraton-cream px-4 py-3 text-sm text-sheraton-navy sm:flex-row sm:items-center sm:justify-between sm:px-8">
        <p>
          Your free trial has ended and your account is read-only. Choose a plan to continue your work.
          {trial.archive_at ? ` Data is deleted on ${formatDate(trial.archive_at)} if no plan is chosen.` : ""}
        </p>
        {planLink}
      </div>
    );
  }

  return (
    <div role="alert" className="flex flex-col gap-3 border-b border-sheraton-gold bg-sheraton-cream px-4 py-3 text-sm text-sheraton-navy sm:flex-row sm:items-center sm:justify-between sm:px-8">
      <p>Your account is archived. Choose a plan to reactivate it.</p>
      {planLink}
    </div>
  );
}
