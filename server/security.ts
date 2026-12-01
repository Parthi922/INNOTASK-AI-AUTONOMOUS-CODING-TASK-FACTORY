import { execFile } from "node:child_process";
import path from "node:path";

export type RepoKey = "click" | "zod" | "jsoncpp";

export interface ApprovedRepoSpec {
  key: RepoKey;
  name: string;
  githubUrl: string;
  language: "Python" | "TypeScript" | "C++";
  testFramework: string;
  defaultTag: string;
  license: string;
  description: string;
}

export const APPROVED_REPOS: Record<RepoKey, ApprovedRepoSpec> = {
  click: {
    key: "click",
    name: "Click",
    githubUrl: "https://github.com/pallets/click",
    language: "Python",
    testFramework: "pytest",
    defaultTag: "8.1.8",
    license: "BSD-3-Clause",
    description: "Python composable command line interface toolkit",
  },
  zod: {
    key: "zod",
    name: "Zod",
    githubUrl: "https://github.com/colinhacks/zod",
    language: "TypeScript",
    testFramework: "Vitest",
    defaultTag: "v3.24.2",
    license: "MIT",
    description: "TypeScript-first schema declaration and validation library",
  },
  jsoncpp: {
    key: "jsoncpp",
    name: "JsonCpp",
    githubUrl: "https://github.com/open-source-parsers/jsoncpp",
    language: "C++",
    testFramework: "CMake & ctest",
    defaultTag: "1.9.6",
    license: "MIT",
    description: "C++ library for interacting with JSON values, readers, and writers",
  },
};

export const WORKSPACE_ROOT = path.resolve(process.cwd());
export const CACHE_REPOS_DIR = path.resolve(WORKSPACE_ROOT, ".cache", "repos");
export const SANDBOX_ROOT_DIR = path.resolve(WORKSPACE_ROOT, ".cache", "sandboxes");
export const GENERATED_TASKS_DIR = path.resolve(WORKSPACE_ROOT, "generated_tasks");
export const REPORTS_DIR = path.resolve(WORKSPACE_ROOT, "reports");
export const DATA_DIR = path.resolve(WORKSPACE_ROOT, "data");

export function assertApprovedRepoKey(key: string): RepoKey {
  if (key !== "click" && key !== "zod" && key !== "jsoncpp") {
    throw new Error(`Unsupported repository key "${key}". Allowed repositories: click, zod, jsoncpp.`);
  }
  return key;
}

export function assertApprovedRepoUrl(url: string): string {
  const normalized = url.trim().replace(/\.git$/, "").replace(/\/+$/, "");
  const allowed = Object.values(APPROVED_REPOS).map((r) => r.githubUrl);
  if (!allowed.includes(normalized)) {
    throw new Error(`Repository URL "${url}" is not in the approved allowlist.`);
  }
  return normalized;
}

export function assertSafeGitRef(ref: string): string {
  const trimmed = ref.trim();
  if (!/^[a-zA-Z0-9._/-]{1,100}$/.test(trimmed) || trimmed.includes("..") || trimmed.startsWith("-")) {
    throw new Error(`Invalid git reference format: "${ref}"`);
  }
  return trimmed;
}

export function assertFullCommitSha(sha: string): string {
  const trimmed = sha.trim().toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(trimmed)) {
    throw new Error(`Expected full 40-character hexadecimal commit SHA, received "${sha}"`);
  }
  return trimmed;
}

export function resolveConfinedPath(baseDir: string, ...segments: string[]): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, ...segments);
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error(`Path traversal blocked: "${segments.join("/")}" escapes "${resolvedBase}"`);
  }
  return resolvedTarget;
}

export interface SubprocessResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
}

export async function runSubprocess(
  command: string,
  args: string[],
  options: {
    cwd?: string;
    timeoutMs?: number;
    maxBufferBytes?: number;
    env?: Record<string, string | undefined>;
    stripSecrets?: boolean;
  } = {}
): Promise<SubprocessResult> {
  const startedAt = Date.now();
  const timeoutMs = options.timeoutMs ?? 60_000;
  const maxBufferBytes = options.maxBufferBytes ?? 4 * 1024 * 1024;

  const baseEnv: Record<string, string | undefined> = { ...process.env };
  if (options.stripSecrets) {
    delete baseEnv.GEMINI_API_KEY;
    delete baseEnv.OPENAI_API_KEY;
    delete baseEnv.ANTHROPIC_API_KEY;
  }
  const mergedEnv = { ...baseEnv, ...(options.env ?? {}) };

  return new Promise((resolve) => {
    execFile(
      command,
      args,
      {
        cwd: options.cwd ?? WORKSPACE_ROOT,
        timeout: timeoutMs,
        maxBuffer: maxBufferBytes,
        shell: false,
        env: mergedEnv as NodeJS.ProcessEnv,
      },
      (error, stdout, stderr) => {
        const durationMs = Date.now() - startedAt;
        if (!error) {
          resolve({
            exitCode: 0,
            stdout: String(stdout ?? ""),
            stderr: String(stderr ?? ""),
            timedOut: false,
            durationMs,
          });
          return;
        }
        const errAny = error as NodeJS.ErrnoException & { killed?: boolean; signal?: string; code?: number | string };
        const timedOut = Boolean(errAny.killed || errAny.signal === "SIGTERM");
        const exitCode = typeof errAny.code === "number" ? errAny.code : 1;
        resolve({
          exitCode,
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? errAny.message ?? ""),
          timedOut,
          durationMs,
        });
      }
    );
  });
}
