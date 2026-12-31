// The same as bucketOf and baseOfBucket in src/shards.ts, for the scripts
// (test/split-copy.test.ts checks that both agree).
export const BUCKETS = 64;
export const ACCOUNT_BASES = 8;

export function bucketOf(userId) {
  let h = 0x811c9dc5;
  for (let i = 0; i < userId.length; i++) {
    h ^= userId.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) % BUCKETS;
}

export function baseOfBucket(shardMap, bucket) {
  const map = shardMap?.split(",").map((n) => Number(n.trim()));
  if (map && map.length === BUCKETS && map.every((n) => Number.isInteger(n) && n >= 0 && n < ACCOUNT_BASES)) {
    return map[bucket];
  }
  return bucket % ACCOUNT_BASES;
}
