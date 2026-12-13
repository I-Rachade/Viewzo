// Prints the tables of migrations/0001_init.sql in an order where every table
// comes before the tables it points to (children first), so that DELETE
// statements never hit an ON DELETE RESTRICT, which D1 checks at once even
// with deferred foreign keys. Fails on a cycle of required references.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function deleteOrder() {

const sql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");
const parents = new Map();
for (const m of sql.matchAll(/CREATE TABLE "([^"]+)" \(([\s\S]*?)\n\);/g)) {
  const refs = [...m[2].matchAll(/REFERENCES "([^"]+)"/g)].map((r) => r[1]).filter((p) => p !== m[1]);
  parents.set(m[1], new Set(refs));
}
const order = [];
const left = new Map([...parents].map(([t, ps]) => [t, new Set(ps)]));
// A table can be emptied once no remaining table points to it.
while (left.size) {
  const free = [...left.keys()].filter((t) => ![...left.values()].some((ps) => ps.has(t)));
  if (!free.length) throw new Error(`Reference cycle between: ${[...left.keys()].join(", ")}`);
  for (const t of free.sort()) {
    order.push(t);
    left.delete(t);
  }
}
return order;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(deleteOrder().join(" "));
}
