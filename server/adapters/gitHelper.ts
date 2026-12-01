import fs from "node:fs";
import path from "node:path";
import {
  APPROVED_REPOS,
  CACHE_REPOS_DIR,
  assertApprovedRepoKey,
  assertApprovedRepoUrl,
  assertFullCommitSha,
  assertSafeGitRef,
  resolveConfinedPath,
  runSubprocess,
  type RepoKey,
} from "../security.ts";

export interface GitAcquireResult {
  repoKey: RepoKey;
  localPath: string;
  commitSha: string;
  refName: string;
  commitMessage: string;
  authorName: string;
  committedAt: string;
  isClean: boolean;
  availableTags: string[];
}

export async function acquireAndCheckoutRepo(repoKeyRaw: string, targetRef?: string): Promise<GitAcquireResult> {
  const repoKey = assertApprovedRepoKey(repoKeyRaw);
  const spec = APPROVED_REPOS[repoKey];
  const safeUrl = assertApprovedRepoUrl(spec.githubUrl);

  fs.mkdirSync(CACHE_REPOS_DIR, { recursive: true });
  const localPath = resolveConfinedPath(CACHE_REPOS_DIR, repoKey);

  if (!fs.existsSync(path.join(localPath, ".git"))) {
    // Full shallow-or-tag clone for reliable checkout & git apply
    const cloneRes = await runSubprocess(
      "git",
      ["clone", "--no-single-branch", "--depth", "80", safeUrl, localPath],
      { timeoutMs: 180_000 }
    );
    if (cloneRes.exitCode !== 0) {
      throw new Error(`git clone failed for ${spec.name}: ${cloneRes.stderr || cloneRes.stdout}`);
    }
  } else {
    // Clean any leftover state and fetch tags
    await runSubprocess("git", ["reset", "--hard", "HEAD"], { cwd: localPath });
    await runSubprocess("git", ["clean", "-fd"], { cwd: localPath });
    await runSubprocess("git", ["fetch", "--tags", "--depth", "80", "origin"], {
      cwd: localPath,
      timeoutMs: 120_000,
    });
  }

  const refToCheckout = assertSafeGitRef(targetRef || spec.defaultTag);

  // Try direct checkout; if tag wasn't in shallow depth, fetch it explicitly
  let coRes = await runSubprocess("git", ["checkout", "--force", refToCheckout], { cwd: localPath });
  if (coRes.exitCode !== 0) {
    await runSubprocess("git", ["fetch", "--depth", "1", "origin", "tag", refToCheckout], {
      cwd: localPath,
      timeoutMs: 90_000,
    });
    coRes = await runSubprocess("git", ["checkout", "--force", refToCheckout], { cwd: localPath });
    if (coRes.exitCode !== 0) {
      // Fallback to fetching branch/commit
      await runSubprocess("git", ["fetch", "--depth", "1", "origin", refToCheckout], {
        cwd: localPath,
        timeoutMs: 90_000,
      });
      coRes = await runSubprocess("git", ["checkout", "--force", "FETCH_HEAD"], { cwd: localPath });
      if (coRes.exitCode !== 0) {
        throw new Error(`Failed to checkout ref "${refToCheckout}" in ${spec.name}: ${coRes.stderr}`);
      }
    }
  }

  await runSubprocess("git", ["clean", "-fd"], { cwd: localPath });

  const shaRes = await runSubprocess("git", ["rev-parse", "HEAD"], { cwd: localPath });
  if (shaRes.exitCode !== 0) {
    throw new Error(`Failed to read HEAD SHA for ${spec.name}: ${shaRes.stderr}`);
  }
  const commitSha = assertFullCommitSha(shaRes.stdout);

  const statusRes = await runSubprocess("git", ["status", "--porcelain"], { cwd: localPath });
  const isClean = statusRes.exitCode === 0 && statusRes.stdout.trim() === "";
  if (!isClean) {
    throw new Error(`Repository ${spec.name} working tree is not clean after checkout.`);
  }

  const metaRes = await runSubprocess(
    "git",
    ["show", "-s", "--format=%s%n%an%n%cI", commitSha],
    { cwd: localPath }
  );
  const [commitMessage = "", authorName = "", committedAt = ""] = metaRes.stdout.trim().split("\n");

  const tagsRes = await runSubprocess("git", ["tag", "--sort=-v:refname"], { cwd: localPath });
  const availableTags = tagsRes.stdout
    .split("\n")
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 15);

  return {
    repoKey,
    localPath,
    commitSha,
    refName: refToCheckout,
    commitMessage,
    authorName,
    committedAt,
    isClean,
    availableTags,
  };
}
