-- Sample rows for scripts/restore-rehearsal.sh: quotes, line breaks and
-- semicolons, a payment with its transaction, and a balance that has since
-- been frozen (the wallet guard would refuse that withdrawal today).
INSERT INTO "User" ("id","firstName","phone","country","priorityRank","staffCountries","updatedAt") VALUES
 ('u1', 'Séna d''Aného; 😀', '+22890000001', 'TG', 1, '["TG","BJ"]', '2026-12-01T08:00:00.000+00:00'),
 ('u2', 'Ligne 1
ligne 2 -- "x"', '+22997000002', 'BJ', 1, '[]', '2026-12-01T08:00:00.000+00:00');
INSERT INTO "Payment" ("id","userId","kind","provider","reference","amount","phone","status","updatedAt") VALUES
 ('p1', 'u1', 'WITHDRAWAL', 'local', 'VZ-1', 4000, '+22890000001', 'SUCCEEDED', '2026-12-02T08:00:00.000+00:00');
INSERT INTO "Transaction" ("id","userId","type","amount","status","availableAt","updatedAt") VALUES
 ('t1', 'u1', 'EARNING', 5000, 'COMPLETED', '2026-12-01T08:00:00.000+00:00', '2026-12-01T08:00:00.000+00:00');
INSERT INTO "Transaction" ("id","userId","type","amount","status","availableAt","paymentId","updatedAt") VALUES
 ('t2', 'u1', 'WITHDRAWAL', -4000, 'COMPLETED', '2026-12-02T08:00:00.000+00:00', 'p1', '2026-12-02T08:00:00.000+00:00');
UPDATE "Transaction" SET "frozen" = 1 WHERE "id" = 't1';
