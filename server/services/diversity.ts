import type { RepositoryKnowledgeReport } from "../adapters/types.ts";

export interface CandidateFeatureInput {
  title: string;
  slug: string;
  category: string;
  target_module: string;
  rationale: string;
  api_surface: string;
  functional_summary: string;
}

export interface ScoredCandidate extends CandidateFeatureInput {
  similarityMax: number;
  diversityScore: number;
  existingApiOverlap: number;
  selected: boolean;
  rejectionReason: string | null;
}

export interface DiversityAnalysisResult {
  scored: ScoredCandidate[];
  selectedFive: ScoredCandidate[];
  averageDiversityScore: number;
  pairwiseMatrix: Array<{ a: string; b: string; similarity: number }>;
}

const STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "when", "will",
  "should", "must", "can", "add", "support", "new", "feature", "method", "option",
  "value", "return", "error", "using", "allow", "also", "each", "only", "make",
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOPWORDS.has(w));
}

function buildTfIdfVector(tokens: string[], idf: Map<string, number>): Map<string, number> {
  const tf = new Map<string, number>();
  for (const t of tokens) {
    tf.set(t, (tf.get(t) ?? 0) + 1);
  }
  const vec = new Map<string, number>();
  for (const [term, count] of tf) {
    const normTf = count / Math.max(1, tokens.length);
    vec.set(term, normTf * (idf.get(term) ?? 1));
  }
  return vec;
}

function cosineSim(a: Map<string, number>, b: Map<string, number>): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (const v of a.values()) normA += v * v;
  for (const v of b.values()) normB += v * v;
  for (const [k, va] of a) {
    const vb = b.get(k);
    if (vb) dot += va * vb;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export function evaluateTaskDiversity(
  candidates: CandidateFeatureInput[],
  analysis: RepositoryKnowledgeReport
): DiversityAnalysisResult {
  const existingSymbols = new Set<string>(
    analysis.public_apis.flatMap((api) => [
      api.symbol.toLowerCase(),
      ...(api.methods ?? []).map((m) => m.toLowerCase()),
    ])
  );

  // Build corpus TF-IDF
  const docs = candidates.map((c) =>
    tokenize(`${c.title} ${c.category} ${c.target_module} ${c.rationale} ${c.api_surface} ${c.functional_summary}`)
  );
  const df = new Map<string, number>();
  for (const doc of docs) {
    for (const term of new Set(doc)) {
      df.set(term, (df.get(term) ?? 0) + 1);
    }
  }
  const idf = new Map<string, number>();
  for (const [term, count] of df) {
    idf.set(term, Math.log((candidates.length + 1) / (count + 1)) + 1);
  }
  const vectors = docs.map((d) => buildTfIdfVector(d, idf));

  const pairwiseMatrix: Array<{ a: string; b: string; similarity: number }> = [];
  const simGrid: number[][] = Array.from({ length: candidates.length }, () =>
    Array(candidates.length).fill(0)
  );

  for (let i = 0; i < candidates.length; i++) {
    for (let j = i + 1; j < candidates.length; j++) {
      const textSim = cosineSim(vectors[i], vectors[j]);
      const catPenalty = candidates[i].category === candidates[j].category ? 0.12 : 0;
      const modPenalty = candidates[i].target_module === candidates[j].target_module ? 0.1 : 0;
      const combined = Math.min(1, Number((textSim + catPenalty + modPenalty).toFixed(4)));
      simGrid[i][j] = combined;
      simGrid[j][i] = combined;
      pairwiseMatrix.push({
        a: candidates[i].slug,
        b: candidates[j].slug,
        similarity: combined,
      });
    }
  }

  // Greedy max-diversity selection of 5 distinct candidates
  const selectedIndices: number[] = [];
  const rejectedReasons = new Map<number, string>();

  // First check for suspicious bug-fix language or exact existing symbol collision
  const isBugFix = (c: CandidateFeatureInput): boolean =>
    /\b(fix bug|bugfix|regression fix|typo|patch crash|hotfix)\b/i.test(`${c.title} ${c.rationale}`);

  const symbolOverlap = (c: CandidateFeatureInput): number => {
    const apiTokens = tokenize(c.api_surface);
    if (apiTokens.length === 0) return 0;
    const hits = apiTokens.filter((t) => existingSymbols.has(t)).length;
    return Number((hits / apiTokens.length).toFixed(4));
  };

  const validIndices: number[] = [];
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    if (isBugFix(c)) {
      rejectedReasons.set(i, "Rejected: classified as bug-fix rather than new feature capability.");
      continue;
    }
    validIndices.push(i);
  }

  if (validIndices.length > 0) {
    // Seed with first valid candidate
    selectedIndices.push(validIndices[0]);
    const usedCategories = new Set([candidates[validIndices[0]].category]);

    while (selectedIndices.length < 5 && selectedIndices.length < validIndices.length) {
      let bestIdx = -1;
      let bestScore = -1;

      for (const idx of validIndices) {
        if (selectedIndices.includes(idx)) continue;
        const maxSimToSelected = Math.max(...selectedIndices.map((s) => simGrid[idx][s]));
        if (maxSimToSelected > 0.62 && validIndices.length - rejectedReasons.size > 5) {
          rejectedReasons.set(
            idx,
            `Rejected as semantic duplicate (max similarity ${maxSimToSelected.toFixed(2)} > 0.62).`
          );
          continue;
        }
        const categoryBonus = usedCategories.has(candidates[idx].category) ? 0 : 0.15;
        const score = 1 - maxSimToSelected + categoryBonus;
        if (score > bestScore) {
          bestScore = score;
          bestIdx = idx;
        }
      }

      if (bestIdx === -1) {
        // Fallback if threshold filtered too aggressively: pick highest diversity remaining
        for (const idx of validIndices) {
          if (!selectedIndices.includes(idx)) {
            bestIdx = idx;
            break;
          }
        }
      }
      if (bestIdx === -1) break;
      selectedIndices.push(bestIdx);
      usedCategories.add(candidates[bestIdx].category);
    }
  }

  const scored: ScoredCandidate[] = candidates.map((c, idx) => {
    const isSel = selectedIndices.includes(idx);
    const peers = selectedIndices.filter((s) => s !== idx);
    const maxSim = peers.length > 0 ? Math.max(...peers.map((p) => simGrid[idx][p])) : 0;
    const diversityScore = Number(Math.max(0, Math.min(100, (1 - maxSim) * 100)).toFixed(2));
    return {
      ...c,
      similarityMax: Number(maxSim.toFixed(4)),
      diversityScore,
      existingApiOverlap: symbolOverlap(c),
      selected: isSel,
      rejectionReason: isSel
        ? null
        : rejectedReasons.get(idx) ?? "Not selected among top 5 maximally diverse features.",
    };
  });

  const selectedFive = scored.filter((s) => s.selected);
  const avgDiv =
    selectedFive.length > 0
      ? Number(
          (selectedFive.reduce((acc, s) => acc + s.diversityScore, 0) / selectedFive.length).toFixed(2)
        )
      : 0;

  return {
    scored,
    selectedFive,
    averageDiversityScore: avgDiv,
    pairwiseMatrix,
  };
}
