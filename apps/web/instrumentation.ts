/**
 * Next.js server startup hook.
 *
 * Runs a lightweight in-process scheduler (compatible with single-container
 * Dokploy deployments with zero external cron). Each tick records the AUTO
 * recurrings that are due and then sends the daily PWA Web Push notifications
 * (only when push is configured). Both are no-ops when nothing is due.
 *
 * Set `DISABLE_INTERNAL_CRON=true` if you prefer triggering
 * `POST /api/cron/notifications` via Dokploy Schedules or an external cron.
 */

const TICK_INTERVAL_MS = 5 * 60 * 1000; // every 5 minutes
const INITIAL_DELAY_MS = 30 * 1000; // wait 30s after cold start

declare global {
  var __firecentNotificationCronStarted: boolean | undefined;
}

export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.DISABLE_INTERNAL_CRON === "true") return;
  if (process.env.NODE_ENV === "test") return;
  if (globalThis.__firecentNotificationCronStarted) return;

  globalThis.__firecentNotificationCronStarted = true;

  const { dispatchDueDailyNotifications, isPushConfigured } = await import(
    "@app/api/push-notifications"
  );
  const { postDueAutoRecurrings } = await import("@app/api/recurring-posting");

  const runTick = async () => {
    // Recurrings first, so notifications already see them as recorded.
    try {
      const { posted } = await postDueAutoRecurrings();
      if (posted > 0) console.info(`[recurring-cron] posted=${posted}`);
    } catch (err) {
      console.error("[recurring-cron] tick failed:", err);
    }

    if (!isPushConfigured()) return;
    try {
      const res = await dispatchDueDailyNotifications();
      if (res.usersNotified > 0 || res.pushesFailed > 0) {
        console.info(
          `[push-cron] checked=${res.usersChecked} notified=${res.usersNotified} sent=${res.pushesSent} failed=${res.pushesFailed} pruned=${res.subscriptionsPruned} (${res.durationMs}ms)`,
        );
      }
    } catch (err) {
      console.error("[push-cron] tick failed:", err);
    }
  };

  const initialTimer = setTimeout(() => {
    void runTick();
    const interval = setInterval(() => {
      void runTick();
    }, TICK_INTERVAL_MS);
    interval.unref?.();
  }, INITIAL_DELAY_MS);
  initialTimer.unref?.();
}
