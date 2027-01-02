// A text classifier small enough to train and run inside the Worker, with no
// paid service: multinomial naive Bayes on words, word pairs and letter
// groups. It answers a label and how sure it is (0 to 1), which is what the
// tiers of src/learning/tiers.ts need to hand it the cases it is sure of.
//
// Written for the live comments first (src/learning/live-intent.ts) but it
// knows nothing about them: any task that sorts short texts into labels can
// use it (brand comments, disputes, product categories).

/** Lower case, no accents, letters repeated three times or more kept twice ("ouiiii" → "oui" is too much, "ouii"). */
export function normalizeText(text: string) {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/(.)\1{2,}/gu, "$1$1")
    .replace(/\s+/g, " ")
    .trim();
}

const WORD = /[a-z]+|\d+|\p{Extended_Pictographic}/gu;

/** The features of a text: words (numbers as <n>), pairs of words and letter groups of 3. */
export function features(text: string): string[] {
  const words = (normalizeText(text).match(WORD) ?? []).map((w) => (/^\d+$/.test(w) ? "<n>" : w));
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    out.push(`w:${w}`);
    if (i > 0) out.push(`b:${words[i - 1]}_${w}`);
    if (w.length > 3 && /^[a-z]+$/.test(w)) {
      const padded = `^${w}$`;
      for (let j = 0; j + 3 <= padded.length; j++) out.push(`c:${padded.slice(j, j + 3)}`);
    }
  }
  if (!words.length) out.push("vide");
  return out;
}

export interface Example {
  text: string;
  label: string;
}

export interface NaiveBayesModel {
  kind: "naive-bayes";
  labels: string[];
  /** log P(label). */
  priors: number[];
  /** Per feature, log P(feature | label) for each label. */
  likelihood: Record<string, number[]>;
  /**
   * Memory: texts seen often enough with always the same label (greetings,
   * emojis, "je prends"). Answered with full confidence, before the features.
   */
  memo: Record<string, string>;
}

export interface TrainOptions {
  /** Features kept, the most frequent ones (keeps the JSON small). */
  maxFeatures?: number;
  /** A feature seen fewer times than this is dropped. */
  minCount?: number;
  /** Times a text must be seen, always with one label, to go into the memory. */
  memoMin?: number;
}

const round = (x: number) => Math.round(x * 1000) / 1000;

export function trainNaiveBayes(examples: Example[], opts: TrainOptions = {}): NaiveBayesModel {
  const maxFeatures = opts.maxFeatures ?? 6000;
  const minCount = opts.minCount ?? 2;
  const memoMin = opts.memoMin ?? 3;
  const labels = [...new Set(examples.map((e) => e.label))].sort();
  const index = new Map(labels.map((l, i) => [l, i]));
  const docs = labels.map(() => 0);
  const counts = new Map<string, number[]>();
  const memoSeen = new Map<string, Map<string, number>>();

  for (const e of examples) {
    const li = index.get(e.label)!;
    docs[li]++;
    for (const f of features(e.text)) {
      let row = counts.get(f);
      if (!row) counts.set(f, (row = labels.map(() => 0)));
      row[li]++;
    }
    const key = normalizeText(e.text);
    if (key) {
      const seen = memoSeen.get(key) ?? new Map<string, number>();
      seen.set(e.label, (seen.get(e.label) ?? 0) + 1);
      memoSeen.set(key, seen);
    }
  }

  const kept = [...counts.entries()]
    .map(([f, row]) => [f, row, row.reduce((a, b) => a + b, 0)] as const)
    .filter(([, , total]) => total >= minCount)
    .sort((a, b) => b[2] - a[2])
    .slice(0, maxFeatures);
  const vocabulary = kept.length + 1;
  const totals = labels.map((_, li) => kept.reduce((sum, [, row]) => sum + row[li], 0));
  const likelihood: Record<string, number[]> = {};
  for (const [f, row] of kept) {
    likelihood[f] = row.map((c, li) => round(Math.log((c + 1) / (totals[li] + vocabulary))));
  }
  const memo: Record<string, string> = {};
  for (const [key, seen] of memoSeen) {
    if (seen.size === 1) {
      const [[label, n]] = [...seen];
      if (n >= memoMin) memo[key] = label;
    }
  }
  return {
    kind: "naive-bayes",
    labels,
    priors: docs.map((d) => round(Math.log((d + 1) / (examples.length + labels.length)))),
    likelihood,
    memo,
  };
}

export interface Prediction {
  label: string;
  /** Probability of that label, 0 to 1. */
  confidence: number;
  /** Answered from the memory. */
  remembered: boolean;
}

export function predict(model: NaiveBayesModel, text: string): Prediction {
  const remembered = model.memo[normalizeText(text)];
  if (remembered) return { label: remembered, confidence: 1, remembered: true };
  const scores = [...model.priors];
  for (const f of features(text)) {
    const row = model.likelihood[f];
    // Unknown features say nothing: naive Bayes would only add the same small
    // number to every label, skewed by how much text each label had.
    if (!row) continue;
    for (let i = 0; i < scores.length; i++) scores[i] += row[i];
  }
  const top = Math.max(...scores);
  const exp = scores.map((s) => Math.exp(s - top));
  const sum = exp.reduce((a, b) => a + b, 0);
  let best = 0;
  for (let i = 1; i < exp.length; i++) if (exp[i] > exp[best]) best = i;
  return { label: model.labels[best] ?? "", confidence: exp[best] / sum, remembered: false };
}
