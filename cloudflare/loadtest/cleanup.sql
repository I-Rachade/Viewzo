-- Removes the simulated accounts of the load test (seed.mjs) from the beta.
-- Their profiles, sessions and notifications go with them (ON DELETE CASCADE).
PRAGMA defer_foreign_keys = on;
DELETE FROM "User" WHERE "email" LIKE '%@loadtest.invalid';
