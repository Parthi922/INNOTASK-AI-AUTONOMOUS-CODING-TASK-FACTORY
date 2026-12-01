import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { getRepoAdapter } from "../server/adapters/index.ts";
import { getDb } from "../server/db.ts";
import {
  CACHE_REPOS_DIR,
  assertApprovedRepoKey,
  assertApprovedRepoUrl,
  assertFullCommitSha,
  assertSafeGitRef,
  resolveConfinedPath,
} from "../server/security.ts";
import { evaluateTaskDiversity } from "../server/services/diversity.ts";
import { buildTaskToml, checkHarborEnvironment } from "../server/services/harbor.ts";
import { generateAllReports } from "../server/services/reporting.ts";

describe("InnoTask AI Security & Allowlist", () => {
  it("accepts strictly approved repositories and rejects arbitrary repos", () => {
    assert.equal(assertApprovedRepoKey("click"), "click");
    assert.equal(assertApprovedRepoKey("zod"), "zod");
    assert.equal(assertApprovedRepoKey("jsoncpp"), "jsoncpp");
    assert.throws(() => assertApprovedRepoKey("requests"));

    assert.equal(assertApprovedRepoUrl("https://github.com/pallets/click"), "https://github.com/pallets/click");
    assert.throws(() => assertApprovedRepoUrl("https://github.com/evil/repo"));
  });

  it("prevents path traversal and validates git refs / 40-char SHAs", () => {
    const safe = resolveConfinedPath(CACHE_REPOS_DIR, "click");
    assert.equal(safe.endsWith(`${path.sep}click`), true);
    assert.throws(() => resolveConfinedPath(CACHE_REPOS_DIR, "..", "etc", "passwd"));

    assert.equal(assertSafeGitRef("8.1.8"), "8.1.8");
    assert.throws(() => assertSafeGitRef("--exec=rm"));
    assert.throws(() => assertSafeGitRef("../main"));

    const sha = "934813e4d421071a1b3db3973c02fe2721359a6e";
    assert.equal(assertFullCommitSha(sha), sha);
    assert.throws(() => assertFullCommitSha("short123"));
  });
});

describe("Database Schema & Reporting", () => {
  it("initializes all 15 normalized tables and seeds approved repositories", () => {
    const db = getDb();
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table'")
      .all() as Array<{ name: string }>;
    const names = new Set(tables.map((t) => t.name));

    for (const expected of [
      "users",
      "projects",
      "repositories",
      "base_commits",
      "repository_analyses",
      "feature_candidates",
      "generated_tasks",
      "reference_solutions",
      "test_cases",
      "task_packages",
      "harbor_runs",
      "validation_results",
      "mutation_results",
      "execution_logs",
      "model_usage",
    ]) {
      assert.equal(names.has(expected), true);
    }

    const repos = db.prepare("SELECT key FROM repositories ORDER BY key").all() as Array<{ key: string }>;
    assert.deepEqual(
      repos.map((r) => r.key),
      ["click", "jsoncpp", "zod"]
    );
  });

  it("generates all 6 automated JSON reports", () => {
    const bundle = generateAllReports();
    assert.ok(bundle.project_summary);
    assert.ok(bundle.repository_analysis);
    assert.ok(bundle.task_diversity_report);
    assert.ok(bundle.validation_report);
    assert.ok(bundle.mutation_report);
    assert.ok(bundle.execution_metrics);
    assert.equal(fs.existsSync(path.join(process.cwd(), "reports", "project_summary.json")), true);
  });
});

describe("Task Diversity Engine & Harbor Packaging", () => {
  it("detects semantic duplicates and selects 5 diverse tasks", () => {
    const mockAnalysis = {
      repoKey: "click" as const,
      language: "Python" as const,
      test_framework: "pytest",
      commit_sha: "934813e4d421071a1b3db3973c02fe2721359a6e",
      total_files: 40,
      source_modules: [],
      public_apis: [{ symbol: "Command", kind: "class", module: "src/click/core.py", signature: "class Command" }],
      test_files: [],
      summary: {
        module_count: 10,
        class_count: 20,
        function_count: 40,
        public_api_count: 50,
        test_file_count: 10,
        total_test_cases: 100,
      },
    };

    const candidates = [
      {
        title: "Add JSON schema export for Click commands",
        slug: "json_schema_export",
        category: "introspection",
        target_module: "src/click/core.py",
        rationale: "Expose structured CLI schema metadata",
        api_surface: "Command.to_json_schema()",
        functional_summary: "Serialize command options and arguments into JSON schema",
      },
      {
        title: "Export JSON schema definition from Click commands",
        slug: "json_schema_duplicate",
        category: "introspection",
        target_module: "src/click/core.py",
        rationale: "Duplicate JSON schema serializer",
        api_surface: "Command.export_json_schema()",
        functional_summary: "Serialize command options and arguments into JSON schema",
      },
      {
        title: "Support mutually exclusive option groups",
        slug: "mutually_exclusive_groups",
        category: "validation",
        target_module: "src/click/decorators.py",
        rationale: "Enforce conflict validation between CLI flags",
        api_surface: "click.mutually_exclusive_group()",
        functional_summary: "Reject conflicting CLI flags at parse time",
      },
      {
        title: "Add fuzzy command suggestion on unknown subcommand",
        slug: "fuzzy_command_suggest",
        category: "ergonomics",
        target_module: "src/click/exceptions.py",
        rationale: "Improve CLI error diagnostics",
        api_surface: "NoSuchCommand.format_message()",
        functional_summary: "Compute edit distance suggestions for mistyped commands",
      },
      {
        title: "Add TOML config file defaults loader",
        slug: "toml_config_loader",
        category: "configuration",
        target_module: "src/click/core.py",
        rationale: "Load default_map from TOML files",
        api_surface: "Context.load_toml_defaults()",
        functional_summary: "Populate default_map automatically from tomllib",
      },
      {
        title: "Support ANSI table column formatting helper",
        slug: "ansi_table_formatter",
        category: "formatting",
        target_module: "src/click/formatting.py",
        rationale: "Render aligned columns cleanly",
        api_surface: "HelpFormatter.write_table()",
        functional_summary: "Format multi-column tables respecting terminal width",
      },
      {
        title: "Fix bug in echo newline",
        slug: "bug_fix_rejected",
        category: "bugfix",
        target_module: "src/click/utils.py",
        rationale: "Fix bug with newline",
        api_surface: "echo()",
        functional_summary: "Fix bug",
      },
    ];

    const res = evaluateTaskDiversity(candidates, mockAnalysis);
    assert.equal(res.selectedFive.length, 5);
    const rejectedBug = res.scored.find((s) => s.slug === "bug_fix_rejected");
    assert.equal(rejectedBug?.selected, false);
    assert.ok(rejectedBug?.rejectionReason?.includes("bug-fix"));
  });

  it("builds valid Harbor 0.25.x task.toml and checks Harbor environment", async () => {
    const toml = buildTaskToml({
      repoKey: "zod",
      taskCode: "task_001",
      title: "Add strictKeys helper",
      category: "validation",
      commitSha: "e30870369d5b8f31ff4d0130d4439fd997deb523",
      testFilename: "test_feature_task_001.test.ts",
    });
    assert.ok(toml.includes('version = "0.25"'));
    assert.ok(toml.includes('base_commit = "e30870369d5b8f31ff4d0130d4439fd997deb523"'));
    assert.ok(toml.includes('license = "MIT"'));

    const env = await checkHarborEnvironment();
    assert.equal(typeof env.harborCliAvailable, "boolean");
    assert.equal(typeof env.dockerAvailable, "boolean");
  });
});

describe("Repository Adapters", () => {
  it("adapter registry provides distinct Click, Zod, and JsonCpp adapters", () => {
    assert.equal(getRepoAdapter("click").getTestFilename("task_001"), "test_feature_task_001.py");
    assert.equal(getRepoAdapter("zod").getTestFilename("task_001"), "test_feature_task_001.test.ts");
    assert.equal(getRepoAdapter("jsoncpp").getTestFilename("task_001"), "test_feature_task_001.cpp");
  });
});
