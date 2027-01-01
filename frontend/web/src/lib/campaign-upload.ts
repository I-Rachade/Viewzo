import {
  ApiError,
  CampaignFile,
  CampaignFilePurpose,
  campaignsApi,
  CampaignUpload,
  campaignUploadsApi,
  putBytes,
  putToStorage,
} from "./api";

// Files up to this size go in one request, as before.
const ONE_REQUEST = 5 * 1024 * 1024;
// How long to keep trying without a single part getting through.
const GIVE_UP_MS = 10 * 60 * 1000;
const PAUSES_MS = [1_000, 3_000, 8_000, 15_000, 30_000];
// Failures in a row of one part sent straight to R2 before the rest goes
// through the API, as before (a blocked address, a network that refuses R2).
const DIRECT_TRIES = 3;

export interface UploadProgress {
  // 0 to 100.
  percent: number;
  // The line is down; the upload goes on by itself when it is back.
  waiting: boolean;
}

export class UploadCancelled extends Error {}

const LOST =
  "Connexion perdue. Choisis le même fichier à nouveau : l’envoi reprend où il s’est arrêté.";

// Which upload this browser has begun for a file, to go on with it even after
// the page was closed. The API drops uploads left alone for a day.
const key = (file: File, purpose: CampaignFilePurpose) =>
  `viewzo.upload.${purpose}.${file.name}.${file.size}.${file.lastModified}`;

function remember(k: string, id: string | null) {
  try {
    if (id) localStorage.setItem(k, id);
    else localStorage.removeItem(k);
  } catch {
    // Storage blocked: a closed page starts the file again.
  }
}

function remembered(k: string) {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}

/** Waits [ms], or less when the browser is back online or the person cancels. */
function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      window.removeEventListener("online", done);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    window.addEventListener("online", done);
    signal.addEventListener("abort", done);
  });
}

// Worth another try: no answer, a busy server, or a part that arrived cut.
const isPassing = (status: number | undefined) =>
  !status || status === 408 || status === 429 || status >= 500;

/**
 * Sends a campaign file. A big one goes in parts: after a cut only the part
 * under way is sent again, and choosing the same file later goes on from
 * there.
 */
export async function sendCampaignFile(
  file: File,
  purpose: CampaignFilePurpose,
  onProgress: (p: UploadProgress) => void,
  signal: AbortSignal,
): Promise<CampaignFile> {
  if (file.size <= ONE_REQUEST) {
    onProgress({ percent: 0, waiting: false });
    return campaignsApi.uploadFile(file, purpose);
  }

  let lastSuccess = Date.now();
  let failures = 0;
  let sent = 0;
  const show = (waiting: boolean, extra = 0) =>
    onProgress({
      percent: Math.min(99, Math.floor(((sent + extra) / file.size) * 100)),
      waiting,
    });
  /** After a passing failure: waits, or gives up after ten minutes of them. */
  async function hold() {
    if (Date.now() - lastSuccess > GIVE_UP_MS) throw new Error(LOST);
    show(true);
    await pause(PAUSES_MS[Math.min(failures++, PAUSES_MS.length - 1)], signal);
    if (signal.aborted) throw new UploadCancelled();
  }
  /** An API call, repeated until the line lets it through. */
  async function through<T>(action: () => Promise<T>): Promise<T> {
    for (;;) {
      if (signal.aborted) throw new UploadCancelled();
      try {
        const result = await action();
        lastSuccess = Date.now();
        failures = 0;
        return result;
      } catch (e) {
        if (e instanceof ApiError && !isPassing(e.status)) throw e;
        await hold();
      }
    }
  }

  const k = key(file, purpose);
  let upload: CampaignUpload | null = null;
  const begun = remembered(k);
  if (begun) {
    try {
      upload = await through(() => campaignUploadsApi.get(begun));
    } catch (e) {
      // Finished, dropped after a day, or another account's: start again.
      if (!(e instanceof ApiError)) throw e;
    }
  }
  upload ??= await through(() => campaignUploadsApi.start(file, purpose));
  const { id, partBytes, parts } = upload;
  remember(k, id);

  const sizeOf = (n: number) =>
    Math.min(partBytes, file.size - (n - 1) * partBytes);
  const received = new Set(upload.received);
  sent = [...received].reduce((sum, n) => sum + sizeOf(n), 0);
  show(false);

  let direct = !!upload.direct;
  /** Part n straight to R2: a fresh signed URL, the bytes, then the ETag to the API. */
  async function sendDirect(n: number, bytes: Blob) {
    const { url } = await through(() => campaignUploadsApi.partUrl(id, n));
    const result = await putToStorage(url, bytes, { signal, onProgress: (b) => show(false, b) });
    if (result.status === 200 && result.etag) {
      await through(() => campaignUploadsApi.partDone(id, n, result.etag!));
    }
    return result;
  }

  try {
    for (let n = 1; n <= parts; n++) {
      let directFailures = 0;
      while (!received.has(n)) {
        if (signal.aborted) throw new UploadCancelled();
        const start = (n - 1) * partBytes;
        const bytes = file.slice(start, start + sizeOf(n));
        const { status, message, etag } = direct
          ? await sendDirect(n, bytes)
          : await putBytes(`/me/campaign-uploads/${id}/parts/${n}`, bytes, {
              signal,
              onProgress: (b) => show(false, b),
            });
        if (status === 200 && (!direct || etag)) {
          received.add(n);
          sent += sizeOf(n);
          lastSuccess = Date.now();
          failures = 0;
          show(false);
        } else if (direct) {
          // R2 said no or could not be reached: the API takes over after a few tries.
          if (++directFailures >= DIRECT_TRIES) direct = false;
          else await hold();
        } else if (isPassing(status) || message === "Morceau incomplet") {
          await hold();
        } else {
          throw new ApiError(
            message ?? "Une erreur est survenue",
            undefined,
            status,
          );
        }
      }
    }
    const saved = await through(() => campaignUploadsApi.complete(id));
    // A part sent straight to R2 that did not hold: /complete answers
    // UPLOAD_INCOMPLETE, the upload stops, and the file starts again when chosen again.
    remember(k, null);
    return saved;
  } catch (e) {
    // Refused by the API or cancelled: nothing to go on with later. After a
    // lost session the upload stays, and goes on once signed in again.
    const refused = e instanceof ApiError && e.status !== 401;
    if (refused || e instanceof UploadCancelled) {
      remember(k, null);
      void campaignUploadsApi.cancel(id).catch(() => {});
      if (signal.aborted) throw new UploadCancelled();
    }
    throw e;
  }
}
