-- Removes the simulated posts of seed-posts.mjs (campaigns CHARGE-F-…) and
-- what the view queue wrote for them.
DELETE FROM "ViewSnapshot" WHERE "assignmentId" IN (
  SELECT a."id" FROM "TaskAssignment" a JOIN "CampaignTask" t ON t."id" = a."taskId"
  JOIN "Campaign" c ON c."id" = t."campaignId" WHERE c."code" LIKE 'CHARGE-F-%');
DELETE FROM "TaskAssignment" WHERE "taskId" IN (
  SELECT t."id" FROM "CampaignTask" t JOIN "Campaign" c ON c."id" = t."campaignId" WHERE c."code" LIKE 'CHARGE-F-%');
DELETE FROM "CampaignTask" WHERE "campaignId" IN (SELECT "id" FROM "Campaign" WHERE "code" LIKE 'CHARGE-F-%');
DELETE FROM "Campaign" WHERE "code" LIKE 'CHARGE-F-%';
