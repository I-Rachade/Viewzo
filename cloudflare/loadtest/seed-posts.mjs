// Step 3 of the audit: simulated posts for the load test of the view queue.
// Writes SQL for the common base of the beta (viewzo-beta): CAMPAIGNS paused
// campaigns (code CHARGE-F-…, not funded, hidden from creators), each with one
// Telegram task and 1,000 posts of the simulated accounts of seed.mjs, whose
// links are on loadtest.invalid. With FAKE_VIEW_COUNTER=on the beta makes up
// their views (src/view-counters.ts); nothing calls a real network.
//
//   node seed-posts.mjs 20000 > posts.sql
//   SUBMITTED_HOURS_AGO=2 node seed-posts.mjs 20000 > posts.sql  (lot C: their
//   H+1 capture reminder is due)
//   cleanup-posts.sql removes them.

import { randomUUID } from "node:crypto";

const posts = Number(process.argv[2] ?? 20000);
const PER_CAMPAIGN = 1000;
const campaigns = Math.ceil(posts / PER_CAMPAIGN);
const at = (d) => d.toISOString().replace("Z", "+00:00");
const now = new Date();
const DAY = 86_400_000;
const submittedAt = new Date(now.getTime() - Number(process.env.SUBMITTED_HOURS_AGO ?? 0) * 3_600_000);
// The simulated accounts of seed.mjs: priorityRank from 1,000,000.
const creators = `SELECT "id" FROM "User" WHERE "priorityRank" >= 1000000 ORDER BY "priorityRank"`;

const out = [];
for (let c = 0; c < campaigns; c++) {
  const campaign = randomUUID();
  const task = randomUUID();
  const code = `CHARGE-F-${String(c).padStart(3, "0")}`;
  out.push(
    `INSERT INTO "Campaign" ("id","advertiserId","code","title","objective","startsAt","endsAt","package","budget","contentCase","language","status","countries","updatedAt")
     VALUES ('${campaign}', (${creators} LIMIT 1), '${code}', 'Test de charge des vues', 'AWARENESS', '${at(new Date(now.getTime() - DAY))}', '${at(new Date(now.getTime() + 7 * DAY))}', 'BASIC', 1000000, 'READY', 'fr', 'PAUSED', '["TG"]', '${at(now)}');`,
    `INSERT INTO "CampaignTask" ("id","campaignId","network","contentType","budget","position","creatorRatePer1000")
     VALUES ('${task}', '${campaign}', 'TELEGRAM', 'PROVIDED_ASSETS', 1000000, 0, 450);`,
    `INSERT INTO "TaskAssignment" ("id","taskId","creatorId","status","postUrl","submittedAt")
     SELECT lower(hex(randomblob(16))), '${task}', "id", 'SUBMITTED', 'https://loadtest.invalid/p/' || "id", '${at(submittedAt)}'
     FROM (${creators} LIMIT ${Math.min(PER_CAMPAIGN, posts - c * PER_CAMPAIGN)} OFFSET 0);`,
  );
}
process.stdout.write(out.join("\n") + "\n");
