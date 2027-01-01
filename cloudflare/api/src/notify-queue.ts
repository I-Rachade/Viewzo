import type { Env } from "./env";
import { notify, saveNotification, type NotificationInput } from "./notifications";
import { queueOn, type JobMessage } from "./view-queue";

// Step 3 of the audit, lot C: the reminders of the cron (proofs, captures,
// lives, brand posts). The cron still claims each reminder, so two runs never
// send the same one; writing the notification (the person's settings, then
// the row in their account base) goes to the queue viewzo-jobs, one message
// per notification, so a long list never holds up the other jobs.
//
// Without JOBS_QUEUE=on, add() writes the notification at once, as before.

export interface NotifyMessage {
  kind: "notify";
  /** The notification's id, fixed when it is put in the queue: a message delivered twice writes once. */
  id: string;
  userId: string;
  input: NotificationInput;
}

const MESSAGES_PER_SEND = 100;

export function notifier(env: Env) {
  const pending: NotifyMessage[] = [];
  return {
    async add(userId: string, input: NotificationInput) {
      if (!queueOn(env)) return notify(env, userId, input);
      pending.push({ kind: "notify", id: crypto.randomUUID(), userId, input });
    },
    /** Sends what was added. What the queue refuses is written at once: a claimed reminder is never lost. */
    async flush() {
      const messages = pending.splice(0);
      if (!messages.length || !queueOn(env)) return 0;
      for (let i = 0; i < messages.length; i += MESSAGES_PER_SEND) {
        try {
          await env.JOBS.sendBatch(messages.slice(i, i + MESSAGES_PER_SEND).map((body): MessageSendRequest<JobMessage> => ({ body })));
        } catch (e) {
          console.error(`jobs: sending notifications failed: ${(e as Error).message}`);
          for (const m of messages.slice(i)) await notify(env, m.userId, m.input);
          return i;
        }
      }
      return messages.length;
    },
  };
}

/** The consumer's part. Throws to have it retried. */
export const deliverNotification = (env: Env, m: NotifyMessage) => saveNotification(env, m.userId, m.input, m.id);
