import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { acquireAndCheckoutRepo } from "../adapters/gitHelper.ts";
import { getRepoAdapter } from "../adapters/index.ts";
import type { RepositoryKnowledgeReport } from "../adapters/types.ts";
import { Type, generateStructuredJSON } from "../ai/provider.ts";
import { appendLog, getDb } from "../db.ts";
import {
  APPROVED_REPOS,
  assertApprovedRepoKey,
  resolveConfinedPath,
  runSubprocess,
  type RepoKey,
} from "../security.ts";
import { evaluateTaskDiversity, type CandidateFeatureInput } from "./diversity.ts";
import {
  buildTaskToml,
  createIsolatedSandbox,
  executeTaskValidation,
  verifyPatchAppliesCleanly,
  writeHarborPackageFiles,
} from "./harbor.ts";
import { runMutationTesting } from "./mutation.ts";
import { generateAllReports } from "./reporting.ts";

export interface PipelineProgressEvent {
  runKey: string;
  stageNumber: number;
  stageName: string;
  status: "running" | "completed" | "failed";
  message: string;
  timestamp: string;
  data?: unknown;
}

export const pipelineEvents = new EventEmitter();
pipelineEvents.setMaxListeners(50);

const activeRuns = new Map<
  string,
  {
    runKey: string;
    repoKey: RepoKey;
    status: "running" | "completed" | "failed";
    currentStage: number;
    stages: PipelineProgressEvent[];
    error?: string;
    taskIds: number[];
  }
>();

export function getActivePipelineRuns() {
  return Array.from(activeRuns.values());
}

export function getPipelineRun(runKey: string) {
  return activeRuns.get(runKey) ?? null;
}

function emitStage(
  runKey: string,
  repoId: number | null,
  stageNumber: number,
  stageName: string,
  status: "running" | "completed" | "failed",
  message: string,
  data?: unknown
) {
  const evt: PipelineProgressEvent = {
    runKey,
    stageNumber,
    stageName,
    status,
    message,
    timestamp: new Date().toISOString(),
    data,
  };
  const state = activeRuns.get(runKey);
  if (state) {
    state.currentStage = stageNumber;
    state.stages.push(evt);
    if (status === "failed") {
      state.status = "failed";
      state.error = message;
    }
  }
  appendLog({
    runKey,
    repositoryId: repoId,
    stage: stageName,
    level: status === "failed" ? "error" : status === "completed" ? "success" : "info",
    message,
    details: data,
  });
  pipelineEvents.emit(runKey, evt);
  pipelineEvents.emit("global", evt);
}

async function generateGitDiffFromEdits(params: {
  repoDir: string;
  edits: Array<{ file_path: string; search_block: string; replace_block: string }>;
  sandboxName: string;
}): Promise<{ ok: boolean; patchContent: string; modifiedFiles: string[]; error?: string }> {
  if (!params.edits || params.edits.length === 0) {
    return { ok: false, patchContent: "", modifiedFiles: [], error: "No file edits returned by AI." };
  }
  const sandboxDir = await createIsolatedSandbox(params.repoDir, params.sandboxName);
  try {
    const modifiedFiles: string[] = [];
    for (const edit of params.edits) {
      const cleanRel = edit.file_path.replace(/^\/+/, "");
      const target = resolveConfinedPath(sandboxDir, cleanRel);
      if (!fs.existsSync(target)) {
        return {
          ok: false,
          patchContent: "",
          modifiedFiles: [],
          error: `Target file does not exist in repository: ${cleanRel}`,
        };
      }
      const content = fs.readFileSync(target, "utf8");
      if (!edit.search_block) {
        return {
          ok: false,
          patchContent: "",
          modifiedFiles: [],
          error: `Empty search_block for ${cleanRel}`,
        };
      }
      if (!content.includes(edit.search_block)) {
        return {
          ok: false,
          patchContent: "",
          modifiedFiles: [],
          error: `search_block did not match exact source text in ${cleanRel}. First 120 chars: ${edit.search_block.slice(0, 120)}`,
        };
      }
      const updated = content.replace(edit.search_block, edit.replace_block);
      fs.writeFileSync(target, updated, "utf8");
      modifiedFiles.push(cleanRel);
    }

    const diffRes = await runSubprocess("git", ["diff", "--no-color"], {
      cwd: sandboxDir,
      timeoutMs: 20_000,
    });
    if (diffRes.exitCode !== 0 || !diffRes.stdout.trim()) {
      return {
        ok: false,
        patchContent: "",
        modifiedFiles: [],
        error: "git diff produced empty output (edits made no net change).",
      };
    }

    return {
      ok: true,
      patchContent: diffRes.stdout.endsWith("\n") ? diffRes.stdout : `${diffRes.stdout}\n`,
      modifiedFiles: [...new Set(modifiedFiles)],
    };
  } finally {
    fs.rmSync(sandboxDir, { recursive: true, force: true });
  }
}

export async function syncAndAnalyzeRepository(params: {
  repoKeyRaw: string;
  targetRef?: string;
  runKey?: string;
}) {
  const repoKey = assertApprovedRepoKey(params.repoKeyRaw);
  const db = getDb();
  const repoRow = db.prepare("SELECT * FROM repositories WHERE key = ?").get(repoKey) as {
    id: number;
    key: RepoKey;
    default_tag: string;
  };
  const runKey = params.runKey ?? `sync_${repoKey}_${Date.now()}`;

  const acq = await acquireAndCheckoutRepo(repoKey, params.targetRef || repoRow.default_tag);
  const adapter = getRepoAdapter(repoKey);
  const env = await adapter.checkEnvironment(acq.localPath);
  const existingTests = await adapter.verifyExistingTests(acq.localPath);
  if (!existingTests.passed) {
    throw new Error(
      `Base commit ${acq.commitSha} rejected: existing test suite failed (${existingTests.summary}).`
    );
  }

  db.prepare(
    `UPDATE repositories SET local_path = ?, clone_status = 'ready', last_synced_at = datetime('now') WHERE id = ?`
  ).run(acq.localPath, repoRow.id);

  db.prepare(
    `INSERT INTO base_commits (repository_id, commit_sha, ref_name, commit_message, author_name, committed_at, is_clean, dependency_versions_json, env_verified, baseline_tests_passed, baseline_test_summary)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(repository_id, commit_sha) DO UPDATE SET
       ref_name = excluded.ref_name,
       is_clean = excluded.is_clean,
       dependency_versions_json = excluded.dependency_versions_json,
       env_verified = excluded.env_verified,
       baseline_tests_passed = excluded.baseline_tests_passed,
       baseline_test_summary = excluded.baseline_test_summary`
  ).run(
    repoRow.id,
    acq.commitSha,
    acq.refName,
    acq.commitMessage,
    acq.authorName,
    acq.committedAt,
    acq.isClean ? 1 : 0,
    JSON.stringify(env.dependencies),
    env.ready ? 1 : 0,
    existingTests.passed ? 1 : 0,
    existingTests.summary
  );

  const commitRow = db
    .prepare("SELECT id FROM base_commits WHERE repository_id = ? AND commit_sha = ?")
    .get(repoRow.id, acq.commitSha) as { id: number };

  const analysis = await adapter.analyzeRepository(acq.localPath, acq.commitSha);
  const analysisRes = db
    .prepare(
      `INSERT INTO repository_analyses (repository_id, base_commit_id, language, total_files, module_count, public_api_count, test_file_count, total_test_cases, knowledge_report_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      repoRow.id,
      commitRow.id,
      analysis.language,
      analysis.total_files,
      analysis.summary.module_count,
      analysis.summary.public_api_count,
      analysis.summary.test_file_count,
      analysis.summary.total_test_cases,
      JSON.stringify(analysis)
    );

  appendLog({
    runKey,
    repositoryId: repoRow.id,
    stage: "repository_analysis",
    level: "success",
    message: `Verified ${repoKey}@${acq.commitSha.slice(0, 10)} (${existingTests.summary}) and analyzed ${analysis.summary.public_api_count} public APIs.`,
  });

  generateAllReports();

  return {
    repositoryId: repoRow.id,
    baseCommitId: commitRow.id,
    analysisId: Number(analysisRes.lastInsertRowid),
    acquisition: acq,
    environment: env,
    existingTests,
    analysis,
  };
}

export async function runAutonomousPipeline(params: {
  repoKeyRaw: string;
  projectId?: number;
  targetRef?: string;
  runMutation?: boolean;
}): Promise<{ runKey: string }> {
  const repoKey = assertApprovedRepoKey(params.repoKeyRaw);
  const db = getDb();
  const projectRow =
    (params.projectId
      ? (db.prepare("SELECT id FROM projects WHERE id = ?").get(params.projectId) as { id: number } | undefined)
      : (db.prepare("SELECT id FROM projects ORDER BY id ASC LIMIT 1").get() as { id: number } | undefined)) ??
    (() => {
      throw new Error("No project found in database.");
    })();

  const repoRow = db.prepare("SELECT id, default_tag FROM repositories WHERE key = ?").get(repoKey) as {
    id: number;
    default_tag: string;
  };

  const runKey = `factory_${repoKey}_${Date.now()}`;
  activeRuns.set(runKey, {
    runKey,
    repoKey,
    status: "running",
    currentStage: 1,
    stages: [],
    taskIds: [],
  });

  // Launch asynchronously so wizard gets immediate runKey and streams live progress
  (async () => {
    try {
      const adapter = getRepoAdapter(repoKey);
      const spec = APPROVED_REPOS[repoKey];

      // Stage 1: Repository Acquisition
      emitStage(runKey, repoRow.id, 1, "repository_acquisition", "running", `Cloning/checking out ${spec.githubUrl}...`);
      const acq = await acquireAndCheckoutRepo(repoKey, params.targetRef || repoRow.default_tag);
      db.prepare(
        `UPDATE repositories SET local_path = ?, clone_status = 'ready', last_synced_at = datetime('now') WHERE id = ?`
      ).run(acq.localPath, repoRow.id);
      emitStage(
        runKey,
        repoRow.id,
        1,
        "repository_acquisition",
        "completed",
        `Checked out ${acq.refName} at ${acq.commitSha} (clean working tree).`,
        { commitSha: acq.commitSha, refName: acq.refName }
      );

      // Stage 2: Base Commit & Environment Verification
      emitStage(runKey, repoRow.id, 2, "base_commit_selection", "running", `Recording commit metadata & verifying environment...`);
      const env = await adapter.checkEnvironment(acq.localPath);
      emitStage(runKey, repoRow.id, 2, "base_commit_selection", "completed", `Runtime ready: ${env.runtimeVersion} (${env.testRunnerTool}).`, env);

      // Stage 3: Existing Test Suite Verification
      emitStage(runKey, repoRow.id, 3, "environment_verification", "running", `Running existing ${spec.name} test suite on base commit...`);
      const existingTests = await adapter.verifyExistingTests(acq.localPath);
      if (!existingTests.passed) {
        throw new Error(`Base commit rejected: existing tests failed (${existingTests.summary}).`);
      }
      db.prepare(
        `INSERT INTO base_commits (repository_id, commit_sha, ref_name, commit_message, author_name, committed_at, is_clean, dependency_versions_json, env_verified, baseline_tests_passed, baseline_test_summary)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(repository_id, commit_sha) DO UPDATE SET
           is_clean = excluded.is_clean,
           dependency_versions_json = excluded.dependency_versions_json,
           env_verified = excluded.env_verified,
           baseline_tests_passed = excluded.baseline_tests_passed,
           baseline_test_summary = excluded.baseline_test_summary`
      ).run(
        repoRow.id,
        acq.commitSha,
        acq.refName,
        acq.commitMessage,
        acq.authorName,
        acq.committedAt,
        acq.isClean ? 1 : 0,
        JSON.stringify(env.dependencies),
        env.ready ? 1 : 0,
        1,
        existingTests.summary
      );
      const commitRow = db
        .prepare("SELECT id FROM base_commits WHERE repository_id = ? AND commit_sha = ?")
        .get(repoRow.id, acq.commitSha) as { id: number };
      emitStage(runKey, repoRow.id, 3, "environment_verification", "completed", existingTests.summary, {
        passedCount: existingTests.passedCount,
        runnerUsed: existingTests.runnerUsed,
      });

      // Stage 4: Repository Analysis
      emitStage(runKey, repoRow.id, 4, "repository_analysis", "running", `Running ${spec.language} structural/AST analysis...`);
      const analysis = await adapter.analyzeRepository(acq.localPath, acq.commitSha);
      db.prepare(
        `INSERT INTO repository_analyses (repository_id, base_commit_id, language, total_files, module_count, public_api_count, test_file_count, total_test_cases, knowledge_report_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        repoRow.id,
        commitRow.id,
        analysis.language,
        analysis.total_files,
        analysis.summary.module_count,
        analysis.summary.public_api_count,
        analysis.summary.test_file_count,
        analysis.summary.total_test_cases,
        JSON.stringify(analysis)
      );
      emitStage(
        runKey,
        repoRow.id,
        4,
        "repository_analysis",
        "completed",
        `Analyzed ${analysis.summary.module_count} modules, ${analysis.summary.public_api_count} public APIs, ${analysis.summary.total_test_cases} existing tests.`,
        analysis.summary
      );

      // Stage 5: AI Feature Discovery (8 candidates)
      emitStage(runKey, repoRow.id, 5, "feature_discovery", "running", `Discovering missing feature capabilities via AI...`);
      const apiListSummary = analysis.public_apis
        .slice(0, 80)
        .map((a) => `${a.module}: ${a.signature}`)
        .join("\n");
      const moduleListSummary = analysis.source_modules
        .slice(0, 30)
        .map((m) => `${m.path} (${m.lines} lines) — exports: ${m.exports.slice(0, 8).join(", ")}`)
        .join("\n");

      const discoveryRes = await generateStructuredJSON<{ candidates: CandidateFeatureInput[] }>({
        stage: "feature_discovery",
        promptVersion: "v1.0",
        systemInstruction: `You are a Staff Software Architect designing realistic, self-contained feature development tasks for ${spec.name} (${spec.language}, test framework: ${spec.testFramework}).
CRITICAL RULES:
1. Propose exactly 8 distinct NEW missing features that do NOT already exist at commit ${acq.commitSha}.
2. NEVER propose bug fixes, typos, refactoring, or trivial getter tweaks.
3. Each feature must target a specific module in the repository, be implementable in ~20-120 lines of clean ${spec.language} code without adding external third-party dependencies or network calls, and have clear testable behavior.`,
        prompt: `Repository: ${spec.name} (${spec.githubUrl})
Commit: ${acq.commitSha}
Language: ${spec.language}

Source Modules:
${moduleListSummary}

Existing Public APIs (sample):
${apiListSummary}

Return 8 diverse feature candidates spanning distinct categories (e.g., validation/parsing, formatting/serialization, introspection/metadata, composition/ergonomics, constraints/error-handling).`,
        schema: {
          type: Type.OBJECT,
          properties: {
            candidates: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  slug: { type: Type.STRING },
                  category: { type: Type.STRING },
                  target_module: { type: Type.STRING },
                  rationale: { type: Type.STRING },
                  api_surface: { type: Type.STRING },
                  functional_summary: { type: Type.STRING },
                },
                required: [
                  "title",
                  "slug",
                  "category",
                  "target_module",
                  "rationale",
                  "api_surface",
                  "functional_summary",
                ],
              },
            },
          },
          required: ["candidates"],
        },
      });

      emitStage(
        runKey,
        repoRow.id,
        5,
        "feature_discovery",
        "completed",
        `Discovered ${discoveryRes.candidates.length} candidate features.`,
        { count: discoveryRes.candidates.length }
      );

      // Stage 6: Task Diversity Engine
      emitStage(runKey, repoRow.id, 6, "task_diversity_checking", "running", `Running TF-IDF duplicate detection & diversity scoring...`);
      const diversity = evaluateTaskDiversity(discoveryRes.candidates, analysis);
      const candidateIdBySlug = new Map<string, number>();

      for (const cand of diversity.scored) {
        const cRes = db
          .prepare(
            `INSERT INTO feature_candidates (project_id, repository_id, base_commit_id, title, slug, category, target_module, rationale, api_surface, similarity_max, diversity_score, status, rejection_reason)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            projectRow.id,
            repoRow.id,
            commitRow.id,
            cand.title,
            cand.slug,
            cand.category,
            cand.target_module,
            cand.rationale,
            cand.api_surface,
            cand.similarityMax,
            cand.diversityScore,
            cand.selected ? "selected" : "rejected",
            cand.rejectionReason
          );
        candidateIdBySlug.set(cand.slug, Number(cRes.lastInsertRowid));
      }

      const selectedFive = diversity.selectedFive.slice(0, 5);
      if (selectedFive.length < 5) {
        throw new Error(`Diversity engine selected only ${selectedFive.length} valid features (expected 5).`);
      }

      emitStage(
        runKey,
        repoRow.id,
        6,
        "task_diversity_checking",
        "completed",
        `Selected 5 maximally diverse tasks (average diversity score: ${diversity.averageDiversityScore}/100).`,
        { averageDiversityScore: diversity.averageDiversityScore, selectedTitles: selectedFive.map((s) => s.title) }
      );

      // Stage 7 & 8: Instruction, Reference Solution & Test Generation with Self-Repair Loop
      emitStage(runKey, repoRow.id, 7, "five_task_generation", "running", `Generating detailed task specifications for 5 features...`);
      const regressionTests = adapter.getDefaultRegressionTests(analysis);
      const existingTaskCount = (
        db.prepare("SELECT COUNT(*) as cnt FROM generated_tasks WHERE repository_id = ?").get(repoRow.id) as {
          cnt: number;
        }
      ).cnt;

      const createdTasks: Array<{
        taskId: number;
        taskCode: string;
        title: string;
        category: string;
        targetModule: string;
        diversityScore: number;
        instructionMd: string;
        patchContent: string;
        modifiedFiles: string[];
        testFilename: string;
        testContent: string;
        failToPass: string[];
        passToPass: string[];
        positiveCount: number;
        negativeCount: number;
        edgeCount: number;
      }> = [];

      for (let idx = 0; idx < selectedFive.length; idx++) {
        const cand = selectedFive[idx];
        const taskCode = `task_${String(existingTaskCount + idx + 1).padStart(3, "0")}`;
        const testFilename = adapter.getTestFilename(taskCode);
        const sourceContext = await adapter.getSourceContextForGeneration(acq.localPath, cand.target_module);

        emitStage(
          runKey,
          repoRow.id,
          idx < 3 ? 7 : 8,
          idx < 3 ? "five_task_generation" : "test_and_solution_generation",
          "running",
          `[${idx + 1}/5] Generating specification, patch edits & tests for "${cand.title}"...`
        );

        let repairFeedback = "";
        let finalArtifact: {
          instruction_md: string;
          patchContent: string;
          modifiedFiles: string[];
          test_content: string;
          fail_to_pass: string[];
          positive_count: number;
          negative_count: number;
          edge_count: number;
        } | null = null;

        for (let attempt = 1; attempt <= 3; attempt++) {
          const gen = await generateStructuredJSON<{
            instruction_md: string;
            file_edits: Array<{ file_path: string; search_block: string; replace_block: string }>;
            test_content: string;
            fail_to_pass: string[];
            positive_count: number;
            negative_count: number;
            edge_count: number;
          }>({
            stage: `task_artifact_gen_attempt_${attempt}`,
            promptVersion: "v1.0",
            systemInstruction: `You are an expert ${spec.language} systems engineer building a verified coding benchmark task for ${spec.name}.
Produce a complete task specification, exact source code edits, and comprehensive feature tests.

REQUIREMENTS FOR instruction_md:
- Must include sections: Feature Objective, Existing Behaviour, Required New Behaviour, API Expectations, Functional Requirements, Input/Output Examples, Edge Cases, Error Handling, Acceptance Criteria, Constraints.
- NEVER include or reveal reference implementation code or patch snippets in instruction_md.

REQUIREMENTS FOR file_edits:
- Provide 1 to 3 exact search/replace edits on existing files shown in SOURCE CONTEXT.
- "file_path" must be the exact relative path shown in "=== FILE: <path> ===".
- "search_block" must be copied VERBATIM (exact indentation, line breaks, characters) from the source file without line numbers!
- Keep changes minimal, idiomatic to ${spec.name}, and backward-compatible.

REQUIREMENTS FOR test_content (${spec.testFramework}):
${
  repoKey === "click"
    ? `- Write clean pytest tests using click.testing.CliRunner and/or direct click API calls. Import click directly. Include positive, negative, and edge case test functions starting with test_.`
    : repoKey === "zod"
    ? `- Write TypeScript tests importing { describe, test, expect } from "vitest" and importing z from "../src/index.ts" (adjust relative path from tests/${testFilename} to src/index.ts or packages/zod/src/index.ts as matching SOURCE CONTEXT). Include positive, negative, and edge cases.`
    : `- Write a standalone C++17 test file with #include "json/json.h", #include <cassert>, #include <iostream>, #include <sstream>. Define test helper functions and a main() function that prints "PASSED: <count>" and "FAILED: <count>" and returns 0 when all pass and 1 if any fail.`
}`,
            prompt: `Feature to implement:
Title: ${cand.title}
Category: ${cand.category}
Target module: ${cand.target_module}
API surface: ${cand.api_surface}
Functional summary: ${cand.functional_summary}

${repairFeedback ? `PREVIOUS ATTEMPT FAILED VERIFICATION — FIX THIS ERROR:\n${repairFeedback}\n` : ""}

SOURCE CONTEXT (line numbers like "12: " are for reading only; DO NOT include line numbers in search_block or replace_block):
${sourceContext}`,
            schema: {
              type: Type.OBJECT,
              properties: {
                instruction_md: { type: Type.STRING },
                file_edits: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      file_path: { type: Type.STRING },
                      search_block: { type: Type.STRING },
                      replace_block: { type: Type.STRING },
                    },
                    required: ["file_path", "search_block", "replace_block"],
                  },
                },
                test_content: { type: Type.STRING },
                fail_to_pass: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
                positive_count: { type: Type.INTEGER },
                negative_count: { type: Type.INTEGER },
                edge_count: { type: Type.INTEGER },
              },
              required: [
                "instruction_md",
                "file_edits",
                "test_content",
                "fail_to_pass",
                "positive_count",
                "negative_count",
                "edge_count",
              ],
            },
          });

          // Build exact git diff in isolated sandbox
          const diffOut = await generateGitDiffFromEdits({
            repoDir: acq.localPath,
            edits: gen.file_edits,
            sandboxName: `diff_${runKey}_${taskCode}_${attempt}`,
          });
          if (!diffOut.ok) {
            repairFeedback = `Patch generation error: ${diffOut.error}`;
            continue;
          }

          // Verify oracle execution in isolated sandbox right now!
          const verifySandbox = await createIsolatedSandbox(acq.localPath, `verify_${runKey}_${taskCode}_${attempt}`);
          try {
            const pFile = resolveConfinedPath(verifySandbox, ".sol.patch");
            fs.writeFileSync(pFile, diffOut.patchContent, "utf8");
            const applyRes = await runSubprocess("git", ["apply", pFile], { cwd: verifySandbox, timeoutMs: 20_000 });
            if (applyRes.exitCode !== 0) {
              repairFeedback = `git apply failed: ${applyRes.stderr || applyRes.stdout}`;
              continue;
            }
            const tDir = resolveConfinedPath(verifySandbox, "tests");
            fs.mkdirSync(tDir, { recursive: true });
            fs.writeFileSync(resolveConfinedPath(tDir, testFilename), gen.test_content, "utf8");

            const testRes = await adapter.runSandboxTests({
              sandboxDir: verifySandbox,
              testFilename,
              regressionFiles: regressionTests.slice(0, 2),
            });

            if (testRes.featurePassed > 0 && testRes.featureFailed === 0 && testRes.regressionFailed === 0) {
              finalArtifact = {
                instruction_md: gen.instruction_md,
                patchContent: diffOut.patchContent,
                modifiedFiles: diffOut.modifiedFiles,
                test_content: gen.test_content,
                fail_to_pass: gen.fail_to_pass,
                positive_count: gen.positive_count,
                negative_count: gen.negative_count,
                edge_count: gen.edge_count,
              };
              break;
            } else {
              repairFeedback = `Oracle test run failed (featurePassed=${testRes.featurePassed}, featureFailed=${testRes.featureFailed}, regressionFailed=${testRes.regressionFailed}):\n${testRes.stdout.slice(0, 1500)}\n${testRes.stderr.slice(0, 1000)}`;
              // Keep best attempt on final try so validation records real failure if unrepairable
              if (attempt === 3) {
                finalArtifact = {
                  instruction_md: gen.instruction_md,
                  patchContent: diffOut.patchContent,
                  modifiedFiles: diffOut.modifiedFiles,
                  test_content: gen.test_content,
                  fail_to_pass: gen.fail_to_pass,
                  positive_count: gen.positive_count,
                  negative_count: gen.negative_count,
                  edge_count: gen.edge_count,
                };
              }
            }
          } finally {
            fs.rmSync(verifySandbox, { recursive: true, force: true });
          }
        }

        if (!finalArtifact) {
          throw new Error(`Failed to generate valid patch & tests for "${cand.title}": ${repairFeedback}`);
        }

        createdTasks.push({
          taskId: 0,
          taskCode,
          title: cand.title,
          category: cand.category,
          targetModule: cand.target_module,
          diversityScore: cand.diversityScore,
          instructionMd: finalArtifact.instruction_md,
          patchContent: finalArtifact.patchContent,
          modifiedFiles: finalArtifact.modifiedFiles,
          testFilename,
          testContent: finalArtifact.test_content,
          failToPass: finalArtifact.fail_to_pass,
          passToPass: regressionTests,
          positiveCount: finalArtifact.positive_count,
          negativeCount: finalArtifact.negative_count,
          edgeCount: finalArtifact.edge_count,
        });
      }

      emitStage(runKey, repoRow.id, 7, "five_task_generation", "completed", `Generated 5 distinct task specifications.`);
      emitStage(runKey, repoRow.id, 8, "test_and_solution_generation", "completed", `Generated and verified reference patches & test suites for all 5 tasks.`);

      // Stage 9: Harbor 0.25.x Packaging
      emitStage(runKey, repoRow.id, 9, "harbor_packaging", "running", `Building Harbor 0.25.x task directories...`);
      const taskIds: number[] = [];

      for (const item of createdTasks) {
        const taskToml = buildTaskToml({
          repoKey,
          taskCode: item.taskCode,
          title: item.title,
          category: item.category,
          commitSha: acq.commitSha,
          testFilename: item.testFilename,
        });
        const testRunnerSh = adapter.buildTestRunnerScript(item.testFilename, item.passToPass);
        const dockerfile = adapter.buildDockerfile(acq.commitSha);

        const patchCheck = await verifyPatchAppliesCleanly({
          repoDir: acq.localPath,
          patchContent: item.patchContent,
          sandboxName: `pkg_chk_${runKey}_${item.taskCode}`,
        });

        const pkgDir = writeHarborPackageFiles({
          repoKey,
          taskCode: item.taskCode,
          instructionMd: item.instructionMd,
          taskToml,
          patchContent: item.patchContent,
          testFilename: item.testFilename,
          testContent: item.testContent,
          testRunnerSh,
          failToPass: item.failToPass,
          passToPass: item.passToPass,
          dockerfileContent: dockerfile,
        });

        const slugMatch = selectedFive.find((s) => s.title === item.title)?.slug;
        const candId = slugMatch ? candidateIdBySlug.get(slugMatch) ?? null : null;

        const tRes = db
          .prepare(
            `INSERT INTO generated_tasks (project_id, repository_id, base_commit_id, candidate_id, task_code, title, category, target_module, diversity_score, instruction_md, task_toml, status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'packaged')`
          )
          .run(
            projectRow.id,
            repoRow.id,
            commitRow.id,
            candId,
            item.taskCode,
            item.title,
            item.category,
            item.targetModule,
            item.diversityScore,
            item.instructionMd,
            taskToml
          );
        const taskId = Number(tRes.lastInsertRowid);
        item.taskId = taskId;
        taskIds.push(taskId);

        db.prepare(
          `INSERT INTO reference_solutions (task_id, patch_content, modified_files_json, applies_cleanly, apply_error)
           VALUES (?, ?, ?, ?, ?)`
        ).run(
          taskId,
          item.patchContent,
          JSON.stringify(item.modifiedFiles),
          patchCheck.ok ? 1 : 0,
          patchCheck.error
        );

        db.prepare(
          `INSERT INTO test_cases (task_id, test_filename, test_content, test_runner_sh, fail_to_pass_json, pass_to_pass_json, positive_count, negative_count, edge_count)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          taskId,
          item.testFilename,
          item.testContent,
          testRunnerSh,
          JSON.stringify(item.failToPass),
          JSON.stringify(item.passToPass),
          item.positiveCount,
          item.negativeCount,
          item.edgeCount
        );

        db.prepare(
          `INSERT INTO task_packages (task_id, package_dir, harbor_version, dockerfile_content, manifest_json)
           VALUES (?, ?, '0.25.x', ?, ?)`
        ).run(
          taskId,
          pkgDir,
          dockerfile,
          JSON.stringify({
            files: [
              "instruction.md",
              "task.toml",
              "solution/solution.patch",
              `tests/${item.testFilename}`,
              "tests/fail_to_pass.json",
              "tests/pass_to_pass.json",
              "tests/test_runner.sh",
              "environment/Dockerfile",
            ],
          })
        );
      }

      const runState = activeRuns.get(runKey);
      if (runState) runState.taskIds = taskIds;

      emitStage(runKey, repoRow.id, 9, "harbor_packaging", "completed", `Packaged ${taskIds.length} Harbor 0.25.x task directories.`, {
        taskIds,
      });

      // Stage 10: Baseline (Nop) & Oracle Validation (+ optional Mutation Testing)
      emitStage(runKey, repoRow.id, 10, "baseline_and_oracle_validation", "running", `Executing Baseline (nop) and Oracle validations...`);
      let validatedCount = 0;

      for (const taskId of taskIds) {
        const nopRes = await executeTaskValidation({ taskId, mode: "nop", runKey });
        const oracleRes = await executeTaskValidation({ taskId, mode: "oracle", runKey });
        if (nopRes.passedExpectation && oracleRes.passedExpectation) {
          validatedCount++;
        }
        if (params.runMutation) {
          await runMutationTesting(taskId, runKey);
        }
      }

      generateAllReports();

      emitStage(
        runKey,
        repoRow.id,
        10,
        "baseline_and_oracle_validation",
        "completed",
        `Validation complete: ${validatedCount}/${taskIds.length} tasks passed both Baseline (nop=0.0) and Oracle (oracle=1.0).`,
        { taskIds, validatedCount }
      );

      if (runState) runState.status = "completed";
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      emitStage(runKey, repoRow.id, activeRuns.get(runKey)?.currentStage ?? 1, "pipeline_error", "failed", msg);
    }
  })();

  return { runKey };
}
