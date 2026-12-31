import { describe, expect, it } from "vitest";
// @ts-expect-error: a plain script, without types.
import * as script from "../scripts/buckets.mjs";
import { baseOfBucket, bucketOf, BUCKETS } from "../src/shards";

describe("scripts/buckets.mjs", () => {
  it("puts every account in the same base as the API", () => {
    const map = Array.from({ length: BUCKETS }, (_, b) => (b * 3) % 8).join(",");
    for (let i = 0; i < 2000; i++) {
      const id = i % 3 ? crypto.randomUUID() : `+22890${String(i).padStart(6, "0")}`;
      expect(script.bucketOf(id)).toBe(bucketOf(id));
      expect(script.baseOfBucket(undefined, bucketOf(id))).toBe(baseOfBucket({}, bucketOf(id)));
      expect(script.baseOfBucket(map, bucketOf(id))).toBe(baseOfBucket({ SHARD_MAP: map }, bucketOf(id)));
    }
  });
});
