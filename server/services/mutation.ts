import fs from "node:fs";
import path from "node:path";
import { getRepoAdapter } from "../adapters/index.ts";
import { appendLog, getDb } from "../db.ts";
import { resolveConfinedPath, runSubprocess, type RepoKey } from "../security.ts";
import { createIsolatedSandbox } from "./harbor.ts";

export interface MutantRecord {
  id: string;
  file: string;
  line: number;
  operator: string;
  originalSnippet: string;
  mutatedSnippet: string;
  status: "killed" | "survived" | "error";
  durationMs: number;
}

interface MutationRule {
  name: string;
  pattern: RegExp;
  replace: string;
}

const MUTATION_RULES_BY_LANG: Record<"Python" | "TypeScript" | "C++", MutationRule[]> = {
  Python: [
    { name: "invert_eq", pattern: /(\s)==(\s)/, replace: "$1!=$2" },
    { name: "invert_neq", pattern: /(\s)!=(\s)/, replace: "$1==$2" },
    { name: "negate_is_none", pattern: /\bis None\b/, replace: "is not None" },
    { name: "negate_is_not_none", pattern: /\bis not None\b/, replace: "is None" },
    { name: "flip_true", pattern: /\breturn True\b/, replace: "return False" },
    { name: "flip_false", pattern: /\breturn False\b/, replace: "return True" },
    { name: "swap_gt_lt", pattern: /(\s)>(\s)/, replace: "$1<$2" },
    { name: "swap_plus_minus", pattern: /(\s)\+(\s)/, replace: "$1-$2" },
  ],
  TypeScript: [
    { name: "invert_strict_eq", pattern: /(\s)===(\s)/, replace: "$1!==$2" },
    { name: "invert_strict_neq", pattern: /(\s)!==(\s)/, replace: "$1===$2" },
    { name: "flip_true", pattern: /\breturn true\b/, replace: "return false" },
    { name: "flip_false", pattern: /\breturn false\b/, replace: "return true" },
    { name: "swap_gte_lt", pattern: /(\s)>=(\s)/, replace: "$1<$2" },
    { name: "swap_gt_lte", pattern: /(\s)>(\s)/, replace: "$1<=$2" },
    { name: "swap_and_or", pattern: /(\s)&&(\s)/, replace: "$1||$2" },
  ],
  "C++": [
    { name: "invert_eq", pattern: /(\s)==(\s)/, replace: "$1!=$2" },
    { name: "invert_neq", pattern: /(\s)!=(\s)/, replace: "$1==$2" },
    { name: "flip_true", pattern: /\breturn true\b/, replace: "return false" },
    { name: "flip_false", pattern: /\breturn false\b/, replace: "return true" },
    { name: "swap_gt_lt", pattern: /(\s)>(\s)/, replace: "$1<$2" },
    { name: "swap_gte_lte", pattern: /(\s)>=(\s)/, replace: "$1<=$2" },
  ],
};

function generateControlledMutants(
  sandboxDir: string,
  modifiedFiles: string[],
  language: "Python" | "TypeScript" | "C++",
  maxMutants = 6
): Array<{ file: string; line: number; operator: string; original: string; mutated: string; fullMutatedContent: string }> {
  const rules = MUTATION_RULES_BY_LANG[language];
  const candidates: Array<{
    file: string;
    line: number;
    operator: string;
    original: string;
    mutated: string;
    fullMutatedContent: string;
  }> = [];

  for (const relFile of modifiedFiles) {
    if (relFile.startsWith("tests/") || relFile.includes("test_")) continue;
    const fullPath = resolveConfinedPath(sandboxDir, relFile);
    if (!fs.existsSync(fullPath)) continue;
    const content = fs.readFileSync(fullPath, "utf8");
    const lines = content.split("\n");

    for (let idx = 0; idx < lines.length && candidates.length < maxMutants * 2; idx++) {
      const lineText = lines[idx];
      const trimmed = lineText.trim();
      if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("//") || trimmed.startsWith("*")) continue;

      for (const rule of rules) {
        if (rule.pattern.test(lineText)) {
          const mutatedLine = lineText.replace(rule.pattern, rule.replace);
          if (mutatedLine !== lineText) {
            const mutatedLines = [...lines];
            mutatedLines[idx] = mutatedLine;
            candidates.push({
              file: relFile,
              line: idx + 1,
              operator: rule.name,
              original: trimmed.slice(0, 120),
              mutated: mutatedLine.trim().slice(0, 120),
              fullMutatedContent: mutatedLines.join("\n"),
            });
            break;
          }
        }
      }
    }
  }

  return candidates.slice(0, maxMutants);
}

export async function runMutationTesting(taskId: number, runKey?: string): Promise<{
  mutationResultId: number;
  totalMutants: number;
  killedMutants: number;
  survivedMutants: number;
  mutationScore: number;
  mutants: MutantRecord[];
  weakTests: string[];
}> {
  const db = getDb();
  const task = db
    .prepare(
      `SELECT t.*, r.key as repo_key, r.language, r.local_path, r.id as repo_id,
              rs.patch_content, rs.modified_files_json,
              tc.test_filename, tc.test_content
       FROM generated_tasks t
       JOIN repositories r ON r.id = t.repository_id
       JOIN reference_solutions rs ON rs.task_id = t.id
       JOIN test_cases tc ON tc.task_id = t.id
       WHERE t.id = ?`
    )
    .get(taskId) as
    | {
        id: number;
        task_code: string;
        repo_key: RepoKey;
        language: "Python" | "TypeScript" | "C++";
        local_path: string;
        repo_id: number;
        patch_content: string;
        modified_files_json: string;
        test_filename: string;
        test_content: string;
      }
    | undefined;

  if (!task) {
    throw new Error(`Task id ${taskId} not found.`);
  }

  const adapter = getRepoAdapter(task.repo_key);
  const modifiedFiles = JSON.parse(task.modified_files_json) as string[];
  const baseSandbox = await createIsolatedSandbox(
    task.local_path,
    `mut_${task.repo_key}_${task.task_code}_${Date.now()}`
  );

  try {
    const patchFile = resolveConfinedPath(baseSandbox, ".solution.patch");
    fs.writeFileSync(patchFile, task.patch_content.endsWith("\n") ? task.patch_content : `${task.patch_content}\n`, "utf8");
    const applyRes = await runSubprocess("git", ["apply", patchFile], { cwd: baseSandbox, timeoutMs: 20_000 });
    if (applyRes.exitCode !== 0) {
      throw new Error(`Cannot run mutation testing: oracle patch failed to apply (${applyRes.stderr})`);
    }

    const testsDir = resolveConfinedPath(baseSandbox, "tests");
    fs.mkdirSync(testsDir, { recursive: true });
    fs.writeFileSync(resolveConfinedPath(testsDir, task.test_filename), task.test_content, "utf8");

    const mutantsSpec = generateControlledMutants(baseSandbox, modifiedFiles, task.language, 5);
    const mutantResults: MutantRecord[] = [];
    const weakTests: string[] = [];

    for (let i = 0; i < mutantsSpec.length; i++) {
      const m = mutantsSpec[i];
      const targetPath = resolveConfinedPath(baseSandbox, m.file);
      const originalFileContent = fs.readFileSync(targetPath, "utf8");

      const started = Date.now();
      try {
        fs.writeFileSync(targetPath, m.fullMutatedContent, "utf8");
        const testRes = await adapter.runSandboxTests({
          sandboxDir: baseSandbox,
          testFilename: task.test_filename,
          regressionFiles: [],
        });
        const killed = testRes.featureFailed > 0;
        if (!killed) {
          weakTests.push(
            `Mutant M${i + 1} (${m.operator} at ${m.file}:${m.line}) survived: feature tests still passed.`
          );
        }
        mutantResults.push({
          id: `M${i + 1}`,
          file: m.file,
          line: m.line,
          operator: m.operator,
          originalSnippet: m.original,
          mutatedSnippet: m.mutated,
          status: killed ? "killed" : "survived",
          durationMs: Date.now() - started,
        });
      } catch {
        mutantResults.push({
          id: `M${i + 1}`,
          file: m.file,
          line: m.line,
          operator: m.operator,
          originalSnippet: m.original,
          mutatedSnippet: m.mutated,
          status: "error",
          durationMs: Date.now() - started,
        });
      } finally {
        fs.writeFileSync(targetPath, originalFileContent, "utf8");
      }
    }

    const totalMutants = mutantResults.length;
    const killedMutants = mutantResults.filter((m) => m.status === "killed").length;
    const survivedMutants = mutantResults.filter((m) => m.status === "survived").length;
    const mutationScore =
      totalMutants > 0 ? Number(((killedMutants / totalMutants) * 100).toFixed(2)) : 0;

    const insertRes = db
      .prepare(
        `INSERT INTO mutation_results (task_id, total_mutants, killed_mutants, survived_mutants, mutation_score, mutants_json, weak_tests_json)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        task.id,
        totalMutants,
        killedMutants,
        survivedMutants,
        mutationScore,
        JSON.stringify(mutantResults),
        JSON.stringify(weakTests)
      );

    appendLog({
      runKey: runKey ?? `mut_${task.id}_${Date.now()}`,
      repositoryId: task.repo_id,
      taskId: task.id,
      stage: "mutation_testing",
      level: mutationScore >= 60 ? "success" : "warn",
      message: `Mutation suite finished: ${killedMutants}/${totalMutants} mutants killed (${mutationScore}%)`,
      details: { weakTests },
    });

    return {
      mutationResultId: Number(insertRes.lastInsertRowid),
      totalMutants,
      killedMutants,
      survivedMutants,
      mutationScore,
      mutants: mutantResults,
      weakTests,
    };
  } finally {
    fs.rmSync(baseSandbox, { recursive: true, force: true });
  }
}
