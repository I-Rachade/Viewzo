import { READ_TOLERANCE } from './capture-reading';
import type { FraudReading } from './fraud-reading';
import { ProofKind, SocialNetwork, ViewSource } from './generated/prisma/client';

export type SignalLevel = 'HIGH' | 'MEDIUM';

export interface RiskSignal {
  code: string;
  level: SignalLevel;
  message: string;
}

export interface RiskInput {
  network: SocialNetwork;
  acceptedAt: Date;
  postUrl: string | null;
  snapshots: { views: number; source: ViewSource; takenAt: Date }[];
  proofs: {
    kind: ProofKind;
    capturedAt: Date | null;
    uploadedAt: Date;
    declaredViews: number | null;
  }[];
  // The creator's account on this network, as checked by the team.
  audience: { followers: number | null; avgStatusViews: number | null } | null;
  // Screenshots of this post also sent for another post.
  duplicateImages: number;
  // Screenshots nearly identical (visual fingerprint) to another post's.
  nearDuplicateImages?: number;
  // Other creators who sent proofs from the same phone or connection.
  sharedDeviceCreators: number;
  history: { reviewed: number; rejected: number };
  // What Claude read on the screenshots (src/fraud-reading.ts), with the
  // views the creator declared on each, and the account's handle.
  aiReadings?: { declaredViews: number | null; reading: FraudReading }[];
  // Validated views of the creator's latest posts on this network.
  pastViews?: number[];
  accountHandle?: string | null;
}

const WEIGHT: Record<SignalLevel, number> = { HIGH: 35, MEDIUM: 15 };
const HOUR = 3600 * 1000;

// Domains a post link may use, per network.
const HOSTS: Partial<Record<SocialNetwork, string[]>> = {
  TIKTOK: ['tiktok.com'],
  INSTAGRAM: ['instagram.com'],
  FACEBOOK: ['facebook.com', 'fb.watch', 'fb.com'],
  YOUTUBE: ['youtube.com', 'youtu.be'],
  SNAPCHAT: ['snapchat.com'],
  X: ['x.com', 'twitter.com'],
  LINKEDIN: ['linkedin.com'],
  THREADS: ['threads.net', 'threads.com'],
  TELEGRAM: ['t.me', 'telegram.me'],
};

export function linkMatchesNetwork(network: SocialNetwork, url: string) {
  const hosts = HOSTS[network];
  if (!hosts) return true;
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return hosts.some((h) => host === h || host.endsWith(`.${h}`));
}

const fmt = (n: number) => n.toLocaleString('fr-FR');

/**
 * Fraud signals of one post and a 0-100 risk score. Pure: everything it
 * needs is passed in, so the rules are easy to test and to explain.
 */
export function assessRisk(input: RiskInput) {
  const signals: RiskSignal[] = [];
  const add = (code: string, level: SignalLevel, message: string) =>
    signals.push({ code, level, message });

  const series = [...input.snapshots].sort(
    (a, b) => a.takenAt.getTime() - b.takenAt.getTime(),
  );
  const latest = series.at(-1)?.views ?? 0;
  const isStatus = input.network === SocialNetwork.WHATSAPP_STATUS;
  const usual = isStatus ? input.audience?.avgStatusViews : null;

  // A jump: in one reading, more views per hour than the account usually
  // gets for a whole post, making up a large share of the total.
  let worst: { gain: number; hours: number } | null = null;
  for (let i = 1; i < series.length; i++) {
    const gain = series[i].views - series[i - 1].views;
    const hours = Math.max(
      1,
      (series[i].takenAt.getTime() - series[i - 1].takenAt.getTime()) / HOUR,
    );
    if (!worst || gain / hours > worst.gain / worst.hours) {
      worst = { gain, hours };
    }
  }
  if (worst && worst.gain > 0) {
    const perHour = worst.gain / worst.hours;
    const reference = usual ?? 1000;
    if (perHour > reference && worst.gain > latest * 0.4) {
      add(
        'SPIKE',
        'HIGH',
        `Saut de ${fmt(worst.gain)} vues en ${Math.round(worst.hours)} h` +
          (usual
            ? `, le compte fait ${fmt(usual)} vues par statut en moyenne`
            : ''),
      );
    }
  }

  for (let i = 1; i < series.length; i++) {
    if (series[i].views < series[i - 1].views) {
      add(
        'VIEWS_DECREASE',
        'MEDIUM',
        `Les vues baissent entre deux relevés (${fmt(series[i - 1].views)} puis ${fmt(series[i].views)})`,
      );
      break;
    }
  }

  if (isStatus && usual && latest > usual * 2) {
    add(
      'ABOVE_AUDIENCE',
      'HIGH',
      `${fmt(latest)} vues, plus du double de la moyenne du compte (${fmt(usual)})`,
    );
  } else if (isStatus && usual && latest > usual * 1.5) {
    add(
      'ABOVE_AUDIENCE',
      'MEDIUM',
      `${fmt(latest)} vues, nettement au-dessus de la moyenne du compte (${fmt(usual)})`,
    );
  } else if (
    !isStatus &&
    input.audience?.followers &&
    latest > input.audience.followers * 10
  ) {
    add(
      'ABOVE_AUDIENCE',
      'MEDIUM',
      `${fmt(latest)} vues pour ${fmt(input.audience.followers)} abonnés`,
    );
  }

  const screenshots = input.proofs.filter(
    (p) => p.kind === ProofKind.SCREENSHOT,
  );
  if (input.duplicateImages > 0) {
    add(
      'DUPLICATE_IMAGE',
      'HIGH',
      'Une capture identique a déjà été envoyée pour une autre publication',
    );
  }
  if (!input.duplicateImages && input.nearDuplicateImages) {
    add(
      'NEAR_DUPLICATE_IMAGE',
      'HIGH',
      'Une capture quasi identique (réenregistrée ou recompressée) a déjà été envoyée pour une autre publication',
    );
  }
  if (
    screenshots.some((p) => p.capturedAt && p.capturedAt < input.acceptedAt)
  ) {
    add(
      'CAPTURED_BEFORE_ACCEPT',
      'HIGH',
      'Une capture date d’avant l’acceptation de la tâche',
    );
  }
  const undated = screenshots.filter((p) => !p.capturedAt).length;
  if (undated) {
    add(
      'MISSING_CAPTURE_TIME',
      'MEDIUM',
      `${undated} capture${undated > 1 ? 's' : ''} sans date de prise`,
    );
  }
  if (isStatus && screenshots.length === 0) {
    add('NO_SCREENSHOT', 'MEDIUM', 'Statut WhatsApp sans aucune capture');
  }
  if (input.postUrl && !linkMatchesNetwork(input.network, input.postUrl)) {
    add(
      'LINK_MISMATCH',
      'HIGH',
      'Le lien ne correspond pas au réseau de la tâche',
    );
  }
  if (input.sharedDeviceCreators > 0) {
    add(
      'SHARED_DEVICE',
      'MEDIUM',
      `Même téléphone ou connexion que ${input.sharedDeviceCreators} autre${input.sharedDeviceCreators > 1 ? 's' : ''} créateur${input.sharedDeviceCreators > 1 ? 's' : ''}`,
    );
  }
  const { reviewed, rejected } = input.history;
  if (reviewed >= 3 && rejected / reviewed > 0.3) {
    add(
      'HISTORY',
      'MEDIUM',
      `${rejected} publication${rejected > 1 ? 's' : ''} refusée${rejected > 1 ? 's' : ''} sur ${reviewed}`,
    );
  }

  const past = input.pastViews ?? [];
  if (past.length >= 3) {
    const sorted = [...past].sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    // Small counts jump easily: only from 1 000 views.
    if (latest >= 1000 && latest > Math.max(median, 1) * 5) {
      add(
        'ABOVE_HISTORY',
        'MEDIUM',
        `${fmt(latest)} vues, plus de 5 fois ses résultats habituels (${fmt(Math.round(median))} en médiane sur ${past.length} publications validées)`,
      );
    }
  }

  for (const s of aiSignals(input)) add(s.code, s.level, s.message);

  const score = Math.min(
    100,
    signals.reduce((s, x) => s + WEIGHT[x.level], 0),
  );
  return { score, signals };
}

/** A handle or profile link reduced to comparable letters and digits. */
export function handleKey(h: string) {
  let v = h.trim().toLowerCase();
  try {
    if (/^https?:\/\//.test(v)) {
      const parts = new URL(v).pathname.split('/').filter(Boolean);
      v = parts.find((p) => p.startsWith('@')) ?? parts[0] ?? '';
    }
  } catch {
    // Not a link: keep the text.
  }
  return v.replace(/^@/, '').replace(/[^a-z0-9]/g, '');
}

/**
 * Signals from the AI reading. They can only add to the score: a reading
 * that is missing, or that finds nothing, changes nothing.
 */
export function aiSignals(input: Pick<RiskInput, 'network' | 'aiReadings' | 'accountHandle'>) {
  const out: RiskSignal[] = [];
  const readings = input.aiReadings ?? [];
  const over = readings.find(
    ({ declaredViews: d, reading: r }) =>
      d !== null && r.views !== null && d > r.views && (d - r.views) / Math.max(d, 1) > READ_TOLERANCE,
  );
  if (over) {
    out.push({
      code: 'AI_VIEWS_MISMATCH',
      level: 'HIGH',
      message: `Vues déclarées ${fmt(over.declaredViews ?? 0)}, mais ${fmt(over.reading.views ?? 0)} lues sur la capture par l’IA`,
    });
  }
  // A statut shows no account name, and its "handle" is a phone number.
  const own = input.accountHandle && input.network !== SocialNetwork.WHATSAPP_STATUS ? handleKey(input.accountHandle) : '';
  if (own) {
    const other = readings.find(({ reading: r }) => {
      const seen = r.handle ? handleKey(r.handle) : '';
      return seen.length >= 3 && !seen.includes(own) && !own.includes(seen);
    });
    if (other) {
      out.push({
        code: 'AI_HANDLE_MISMATCH',
        level: 'HIGH',
        message: `La capture montre le compte « ${other.reading.handle} », pas celui du créateur (${input.accountHandle})`,
      });
    }
  }
  const edited = readings.find(({ reading: r }) => r.editSigns);
  if (edited) {
    out.push({
      code: 'AI_EDIT_SUSPECTED',
      level: 'MEDIUM',
      message: `Retouche probable selon l’IA${edited.reading.editReason ? ` : ${edited.reading.editReason}` : ''}`,
    });
  }
  if (readings.some(({ reading: r }) => r.isPostCapture === false)) {
    out.push({ code: 'AI_NOT_A_CAPTURE', level: 'MEDIUM', message: 'Selon l’IA, une image n’est pas une capture de la publication' });
  }
  return out;
}
