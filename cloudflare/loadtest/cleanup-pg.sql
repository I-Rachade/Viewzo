-- PostgreSQL trial (.github/workflows/pg-trial.yml): removes the simulated
-- accounts of seed.mjs, with their profiles, sessions and notifications
-- (ON DELETE CASCADE), before seeding them again.
DELETE FROM "User" WHERE "email" LIKE '%@loadtest.invalid';
