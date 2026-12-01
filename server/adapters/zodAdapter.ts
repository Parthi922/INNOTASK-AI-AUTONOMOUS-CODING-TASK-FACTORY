import fs from "node:fs";
import path from "node:path";
import tsPkg from "typescript";
import { resolveConfinedPath, runSubprocess } from "../security.ts";
import type {
  EnvCheckResult,
  ExistingTestVerificationResult,
  PublicApiSymbol,
  RepoAdapter,
  RepositoryKnowledgeReport,
  SandboxTestExecutionResult,
  SourceModuleInfo,
} from "./types.ts";

function findZodSourceRoot(repoDir: string): string {
  const candidates = [
    path.join(repoDir, "packages", "zod", "src"),
    path.join(repoDir, "src"),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return repoDir;
}

function walkFiles(dir: string, exts: string[]): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git" || entry.name === "dist") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, exts));
    } else if (exts.length === 0 || exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out.sort();
}

function parseTypeScriptModule(filePath: string, repoDir: string): {
  moduleInfo: SourceModuleInfo;
  apis: PublicApiSymbol[];
} {
  const content = fs.readFileSync(filePath, "utf8");
  const lines = content.split("\n");
  const rel = path.relative(repoDir, filePath);
  const exports: string[] = [];
  const imports: string[] = [];
  const classes: SourceModuleInfo["classes"] = [];
  const functions: SourceModuleInfo["functions"] = [];
  const apis: PublicApiSymbol[] = [];

  for (const m of content.matchAll(/import\s+(?:type\s+)?[\s\S]*?from\s+["']([^"']+)["']/g)) {
    imports.push(m[1]);
  }
  for (const m of content.matchAll(/export\s+(?:type\s+)?\{([^}]+)\}/g)) {
    for (const part of m[1].split(",")) {
      const sym = part.trim().split(/\s+as\s+/).pop()?.trim();
      if (sym) exports.push(sym);
    }
  }

  // Parse exported/internal classes and their methods via balanced-brace scanning
  const classRe = /(?:^|\n)(export\s+(?:abstract\s+)?)?class\s+([A-Za-z_]\w*)(?:<[^>]*>)?(?:\s+extends\s+([A-Za-z_.\w<>]+))?(?:\s+implements\s+[^{]+)?\s*\{/g;
  for (const m of content.matchAll(classRe)) {
    const isExported = Boolean(m[1]);
    const className = m[2];
    const startIdx = (m.index ?? 0) + m[0].length;
    const lineNum = content.slice(0, m.index ?? 0).split("\n").length;

    let depth = 1;
    let i = startIdx;
    while (i < content.length && depth > 0) {
      if (content[i] === "{") depth++;
      else if (content[i] === "}") depth--;
      i++;
    }
    const body = content.slice(startIdx, i - 1);
    const methods: SourceModuleInfo["classes"][0]["methods"] = [];
    const methodRe = /\n\s{2,4}(?:public\s+|protected\s+|private\s+|static\s+|async\s+|readonly\s+)*([A-Za-z_]\w*)\s*(?:<[^>]*>)?\s*\(([^)]*)\)(?:\s*:\s*([^\n{;]+))?\s*\{/g;
    for (const mm of body.matchAll(methodRe)) {
      const mName = mm[1];
      if (["if", "for", "while", "switch", "catch", "constructor"].includes(mName)) continue;
      const mLine = lineNum + body.slice(0, mm.index ?? 0).split("\n").length - 1;
      methods.push({
        name: mName,
        signature: `(${mm[2].trim()})${mm[3] ? `: ${mm[3].trim()}` : ""}`,
        line: mLine,
        is_public: !mName.startsWith("_"),
      });
    }

    if (isExported) exports.push(className);
    classes.push({
      name: className,
      bases: m[3] ? [m[3]] : [],
      line: lineNum,
      methods,
    });
    if (isExported) {
      apis.push({
        symbol: className,
        kind: "class",
        module: rel,
        signature: `export class ${className}`,
        methods: methods.filter((mt) => mt.is_public).map((mt) => mt.name),
      });
    }
  }

  // Parse top-level functions
  const fnRe = /(?:^|\n)(export\s+)?(?:async\s+)?function\s+([A-Za-z_]\w*)\s*(?:<[^>]*>)?\s*\(([^)]*)\)(?:\s*:\s*([^\n{;]+))?/g;
  for (const m of content.matchAll(fnRe)) {
    const isExported = Boolean(m[1]);
    const fnName = m[2];
    const lineNum = content.slice(0, m.index ?? 0).split("\n").length;
    if (isExported) exports.push(fnName);
    functions.push({
      name: fnName,
      signature: `(${m[3].trim()})${m[4] ? `: ${m[4].trim()}` : ""}`,
      line: lineNum,
      is_public: isExported,
    });
    if (isExported) {
      apis.push({
        symbol: fnName,
        kind: "function",
        module: rel,
        signature: `export function ${fnName}(${m[3].trim()})`,
      });
    }
  }

  // Parse exported consts, types, interfaces, enums
  const declRe = /(?:^|\n)export\s+(const|type|interface|enum)\s+([A-Za-z_]\w*)/g;
  for (const m of content.matchAll(declRe)) {
    const kind = m[1];
    const sym = m[2];
    exports.push(sym);
    apis.push({
      symbol: sym,
      kind,
      module: rel,
      signature: `export ${kind} ${sym}`,
    });
  }

  return {
    moduleInfo: {
      path: rel,
      lines: lines.length,
      exports: [...new Set(exports)],
      imports: [...new Set(imports)],
      classes,
      functions,
    },
    apis,
  };
}

export class ZodAdapter implements RepoAdapter {
  readonly key = "zod" as const;

  getTestFilename(taskCode: string): string {
    return `test_feature_${taskCode}.test.ts`;
  }

  async checkEnvironment(repoDir: string): Promise<EnvCheckResult> {
    const absRepoDir = path.resolve(repoDir);
    const nodeVer = await runSubprocess("node", ["--version"]);
    const bunVer = await runSubprocess("bun", ["--version"]);
    const pkgPath = path.join(absRepoDir, "package.json");
    const tsVersion = (tsPkg as { version?: string }).version || "7.0.2";
    const deps: Record<string, string> = {
      node: nodeVer.stdout.trim() || "unknown",
      bun: bunVer.exitCode === 0 ? bunVer.stdout.trim() : "not installed",
      typescript: tsVersion,
    };

    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
          version?: string;
          devDependencies?: Record<string, string>;
        };
        if (pkg.version) deps["zod-version"] = pkg.version;
        if (pkg.devDependencies?.vitest) deps["vitest-spec"] = pkg.devDependencies.vitest;
      } catch {
        // ignore parse issue
      }
    }

    const ready = bunVer.exitCode === 0 || nodeVer.exitCode === 0;
    return {
      ready,
      runtimeVersion: `Node ${nodeVer.stdout.trim()} / Bun ${bunVer.stdout.trim()}`,
      testRunnerAvailable: bunVer.exitCode === 0,
      testRunnerTool: bunVer.exitCode === 0 ? "bun-test (vitest-compatible)" : "vitest",
      dependencies: deps,
      notes: [
        `TypeScript ${tsVersion} & structural TypeScript parser active.`,
        bunVer.exitCode === 0
          ? "Bun test runner available for zero-install TypeScript test execution."
          : "Requires npm install & vitest inside container.",
      ],
    };
  }

  async verifyExistingTests(repoDir: string): Promise<ExistingTestVerificationResult> {
    const absRepoDir = path.resolve(repoDir);
    const srcRoot = findZodSourceRoot(absRepoDir);
    const allTs = walkFiles(srcRoot, [".test.ts"]);
    const coreTests = allTs
      .filter((f) => /string|number|object|array|enum|union|basic/i.test(path.basename(f)))
      .slice(0, 5);
    const targets = coreTests.length > 0 ? coreTests : allTs.slice(0, 4);

    if (targets.length === 0) {
      return {
        passed: false,
        passedCount: 0,
        failedCount: 1,
        skippedCount: 0,
        runnerUsed: "bun-test",
        summary: "No test files discovered in Zod repository.",
        stdout: "",
        stderr: "",
        durationMs: 0,
      };
    }

    const res = await runSubprocess("bun", ["test", ...targets], {
      cwd: absRepoDir,
      timeoutMs: 90_000,
      stripSecrets: true,
    });
    const combined = res.stdout + "\n" + res.stderr;
    const passMatch = combined.match(/(\d+)\s+pass/i);
    const failMatch = combined.match(/(\d+)\s+fail/i);
    const passedCount = passMatch ? Number(passMatch[1]) : res.exitCode === 0 ? targets.length : 0;
    const failedCount = failMatch ? Number(failMatch[1]) : res.exitCode === 0 ? 0 : 1;

    return {
      passed: res.exitCode === 0 && failedCount === 0,
      passedCount,
      failedCount,
      skippedCount: 0,
      runnerUsed: "bun test",
      summary: `Executed ${targets.length} Zod test suites via Bun: ${passedCount} passed, ${failedCount} failed`,
      stdout: res.stdout,
      stderr: res.stderr,
      durationMs: res.durationMs,
    };
  }

  async analyzeRepository(repoDir: string, commitSha: string): Promise<RepositoryKnowledgeReport> {
    const absRepoDir = path.resolve(repoDir);
    const srcRoot = findZodSourceRoot(absRepoDir);
    const allTsFiles = walkFiles(srcRoot, [".ts"]);
    const sourceFiles = allTsFiles.filter((f) => !f.endsWith(".test.ts") && !f.includes("__tests__"));
    const testFilesRaw = allTsFiles.filter((f) => f.endsWith(".test.ts"));

    const sourceModules: SourceModuleInfo[] = [];
    const publicApis: PublicApiSymbol[] = [];

    for (const file of sourceFiles) {
      const { moduleInfo, apis } = parseTypeScriptModule(file, absRepoDir);
      sourceModules.push(moduleInfo);
      publicApis.push(...apis);
    }

    const testFiles = testFilesRaw.map((f) => {
      const content = fs.readFileSync(f, "utf8");
      const matches = [...content.matchAll(/(?:test|it)\(\s*["'`]([^"'`]+)["'`]/g)].map((m) => m[1]);
      return {
        path: path.relative(absRepoDir, f),
        lines: content.split("\n").length,
        test_count: matches.length,
        test_names: matches.slice(0, 60),
      };
    });

    const totalFiles = walkFiles(absRepoDir, []).length;

    return {
      repoKey: "zod",
      language: "TypeScript",
      test_framework: "Vitest",
      commit_sha: commitSha,
      total_files: totalFiles,
      source_modules: sourceModules,
      public_apis: publicApis,
      test_files: testFiles,
      summary: {
        module_count: sourceModules.length,
        class_count: sourceModules.reduce((a, m) => a + m.classes.length, 0),
        function_count: sourceModules.reduce((a, m) => a + m.functions.length, 0),
        public_api_count: publicApis.length,
        test_file_count: testFiles.length,
        total_test_cases: testFiles.reduce((a, t) => a + t.test_count, 0),
      },
    };
  }

  async getSourceContextForGeneration(repoDir: string, targetHint?: string): Promise<string> {
    const absRepoDir = path.resolve(repoDir);
    const srcRoot = findZodSourceRoot(absRepoDir);
    const preferred = [
      "types.ts",
      "index.ts",
      "external.ts",
      "ZodError.ts",
      "helpers/parseUtil.ts",
      "helpers/util.ts",
      "helpers/errorUtil.ts",
    ];
    if (targetHint) {
      const clean = targetHint.replace(/^src\//, "");
      if (!preferred.includes(clean)) preferred.unshift(clean);
    }

    const chunks: string[] = [];
    let totalChars = 0;
    for (const rel of preferred) {
      const full = path.join(srcRoot, rel);
      if (!fs.existsSync(full)) continue;
      const lines = fs.readFileSync(full, "utf8").split("\n");
      const numbered = lines
        .slice(0, 260)
        .map((line, i) => `${i + 1}: ${line}`)
        .join("\n");
      const repoRel = path.relative(absRepoDir, full);
      const block = `=== FILE: ${repoRel} (${lines.length} lines, showing 1-${Math.min(260, lines.length)}) ===\n${numbered}`;
      if (totalChars + block.length > 36_000) break;
      chunks.push(block);
      totalChars += block.length;
    }

    const sampleTest = walkFiles(srcRoot, [".test.ts"])[0];
    if (sampleTest) {
      const content = fs.readFileSync(sampleTest, "utf8").split("\n").slice(0, 70).join("\n");
      chunks.push(`=== SAMPLE TEST: ${path.relative(absRepoDir, sampleTest)} ===\n${content}`);
    }

    return chunks.join("\n\n");
  }

  getDefaultRegressionTests(analysis: RepositoryKnowledgeReport): string[] {
    const preferred = analysis.test_files
      .filter((t) => /string|number|object|array/i.test(t.path))
      .slice(0, 3)
      .map((t) => t.path);
    return preferred.length > 0 ? preferred : analysis.test_files.slice(0, 3).map((t) => t.path);
  }

  buildTestRunnerScript(testFilename: string, regressionFiles: string[]): string {
    const regList = regressionFiles.join(" ");
    return `#!/usr/bin/env bash
set -euo pipefail

echo "Running feature tests: tests/${testFilename}"
npx vitest run "tests/${testFilename}"

echo "Running regression tests: ${regList}"
npx vitest run ${regList}
`;
  }

  buildDockerfile(commitSha: string): string {
    return `FROM node:22-slim

WORKDIR /workspace

RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*

RUN git clone https://github.com/colinhacks/zod.git /workspace \\
    && git checkout ${commitSha}

RUN npm install

CMD ["npx", "vitest", "run"]
`;
  }

  async runSandboxTests(params: {
    sandboxDir: string;
    testFilename: string;
    regressionFiles: string[];
  }): Promise<SandboxTestExecutionResult> {
    const featureTestPath = resolveConfinedPath(params.sandboxDir, "tests", params.testFilename);

    const rawContent = fs.readFileSync(featureTestPath, "utf8");
    if (rawContent.includes('from "vitest"') || rawContent.includes("from 'vitest'")) {
      const normalized = rawContent.replace(/from\s+["']vitest["']/g, 'from "bun:test"');
      fs.writeFileSync(featureTestPath, normalized, "utf8");
    }

    const fRes = await runSubprocess("bun", ["test", featureTestPath], {
      cwd: params.sandboxDir,
      timeoutMs: 45_000,
      stripSecrets: true,
    });
    const fCombined = fRes.stdout + "\n" + fRes.stderr;
    const fPassMatch = fCombined.match(/(\d+)\s+pass/i);
    const fFailMatch = fCombined.match(/(\d+)\s+fail/i);
    const featurePassed = fPassMatch ? Number(fPassMatch[1]) : 0;
    const featureFailed = fFailMatch ? Number(fFailMatch[1]) : fRes.exitCode !== 0 ? 1 : 0;

    let regressionPassed = 0;
    let regressionFailed = 0;
    let regOut = "";
    let regErr = "";
    let regMs = 0;
    let timedOut = fRes.timedOut;

    const regPaths = params.regressionFiles
      .map((r) => resolveConfinedPath(params.sandboxDir, r))
      .filter((p) => fs.existsSync(p));
    if (regPaths.length > 0) {
      const rRes = await runSubprocess("bun", ["test", ...regPaths], {
        cwd: params.sandboxDir,
        timeoutMs: 60_000,
        stripSecrets: true,
      });
      regMs = rRes.durationMs;
      timedOut = timedOut || rRes.timedOut;
      regOut = rRes.stdout;
      regErr = rRes.stderr;
      const rCombined = rRes.stdout + "\n" + rRes.stderr;
      const rPassMatch = rCombined.match(/(\d+)\s+pass/i);
      const rFailMatch = rCombined.match(/(\d+)\s+fail/i);
      regressionPassed = rPassMatch ? Number(rPassMatch[1]) : rRes.exitCode === 0 ? regPaths.length : 0;
      regressionFailed = rFailMatch ? Number(rFailMatch[1]) : rRes.exitCode !== 0 ? 1 : 0;
    }

    fs.writeFileSync(featureTestPath, rawContent, "utf8");

    return {
      featurePassed,
      featureFailed,
      regressionPassed,
      regressionFailed,
      stdout: fRes.stdout + (regOut ? `\n--- REGRESSION ---\n${regOut}` : ""),
      stderr: fRes.stderr + regErr,
      durationMs: fRes.durationMs + regMs,
      timedOut,
    };
  }
}
