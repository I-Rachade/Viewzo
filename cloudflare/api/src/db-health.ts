import { report } from "./alerts";
import type { Env } from "./env";

// D1 cannot grow past 10 GB, and that limit cannot be raised. Once a day the
// team hears when the database crosses one of these sizes, early enough to
// move large data out or to change of database (see the audit of December
// 2026, step 5).
export const SIZE_STEPS_GB = [3, 5, 8] as const;
const GB = 1024 ** 3;

/** The size of the database in bytes, as D1 reports it after a query. */
export async function databaseSize(db: D1Database) {
  const { meta } = await db.prepare("SELECT 1").run();
  return meta.size_after ?? 0;
}

/** Once a day, in the run that starts between 6:00 and 6:10 UTC. */
export async function checkDatabaseSize(env: Env, now = new Date()) {
  if (now.getUTCHours() !== 6 || now.getUTCMinutes() >= 10) return "later";
  const bytes = await databaseSize(env.DB);
  const gb = bytes / GB;
  const step = [...SIZE_STEPS_GB].reverse().find((s) => gb >= s);
  if (step) {
    await report(
      env,
      `db.size.${step}`,
      `La base D1 fait ${gb.toFixed(1)} Go (limite fixe : 10 Go). Sortir les gros volumes (commentaires de live, journal) ou préparer le changement de base.`,
      now,
    );
  }
  return { gb: Math.round(gb * 100) / 100 };
}
