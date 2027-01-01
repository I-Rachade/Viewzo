import { AwsClient } from "aws4fetch";
import type { Env } from "./env";

// Parts of a big file sent by the browser straight to R2, without going
// through the Worker: the Worker only signs, for each part, a PUT to R2's S3
// API valid a few minutes, for that exact size (Content-Length is signed).
// Needs an R2 API token with Object Read & Write on the FILES bucket:
//
//   R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY   (secrets, from that token)
//   CLOUDFLARE_ACCOUNT_ID                    (put by the workflows with the two above)
//   R2_FILES_BUCKET, R2_JURISDICTION         (vars in wrangler.jsonc)
//
// and the bucket's CORS rule (scripts/files-cors.sh), so the browser may PUT
// and read the ETag R2 answers. Without them, everything goes through the
// Worker as before (src/campaign-uploads.ts).

// Long enough for a 5 MB part on a slow line, short enough to be useless later.
export const SIGNED_FOR_SECONDS = 15 * 60;

export type DirectEnv = Pick<
  Env,
  "R2_ACCESS_KEY_ID" | "R2_SECRET_ACCESS_KEY" | "CLOUDFLARE_ACCOUNT_ID" | "R2_FILES_BUCKET" | "R2_JURISDICTION" | "DIRECT_UPLOADS"
>;

/** True when parts may go straight to R2. DIRECT_UPLOADS=off turns it off without a deploy of the secrets. */
export function directUploads(env: DirectEnv) {
  return !!(env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY && env.CLOUDFLARE_ACCOUNT_ID && env.R2_FILES_BUCKET) && env.DIRECT_UPLOADS !== "off";
}

function objectUrl(env: DirectEnv, key: string) {
  const zone = env.R2_JURISDICTION && env.R2_JURISDICTION !== "default" ? `.${env.R2_JURISDICTION}` : "";
  const path = key.split("/").map(encodeURIComponent).join("/");
  return new URL(`https://${env.CLOUDFLARE_ACCOUNT_ID}${zone}.r2.cloudflarestorage.com/${env.R2_FILES_BUCKET}/${path}`);
}

/** A URL that lets its holder PUT exactly `size` bytes as part `number` of this multipart upload, for a few minutes. */
export async function signedPartUrl(
  env: DirectEnv,
  upload: { key: string; uploadId: string },
  number: number,
  size: number,
  now = new Date(),
) {
  const client = new AwsClient({
    accessKeyId: env.R2_ACCESS_KEY_ID!,
    secretAccessKey: env.R2_SECRET_ACCESS_KEY!,
    service: "s3",
    region: "auto",
  });
  const url = objectUrl(env, upload.key);
  url.searchParams.set("partNumber", String(number));
  url.searchParams.set("uploadId", upload.uploadId);
  url.searchParams.set("X-Amz-Expires", String(SIGNED_FOR_SECONDS));
  const signed = await client.sign(url.toString(), {
    method: "PUT",
    headers: { "content-length": String(size) },
    aws: { signQuery: true, allHeaders: true, datetime: now.toISOString().replace(/[:-]|\.\d{3}/g, "") },
  });
  return { url: signed.url, expiresAt: new Date(now.getTime() + SIGNED_FOR_SECONDS * 1000) };
}
