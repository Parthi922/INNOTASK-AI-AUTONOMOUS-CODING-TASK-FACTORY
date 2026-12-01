#!/usr/bin/env npx tsx
import { syncAndAnalyzeRepository } from "../server/services/pipeline.ts";
import { generateAllReports } from "../server/services/reporting.ts";

async function main() {
  const repos = ["click", "zod", "jsoncpp"] as const;
  for (const repo of repos) {
    console.log(`\n=== Syncing & Analyzing ${repo.toUpperCase()} ===`);
    const res = await syncAndAnalyzeRepository({ repoKeyRaw: repo });
    console.log(`Commit SHA: ${res.acquisition.commitSha}`);
    console.log(`Existing Tests: ${res.existingTests.summary}`);
    console.log(
      `Analysis: ${res.analysis.summary.module_count} modules, ${res.analysis.summary.public_api_count} public APIs, ${res.analysis.summary.total_test_cases} test cases`
    );
  }
  const reports = generateAllReports();
  console.log("\n=== Generated Reports Summary ===");
  console.log(JSON.stringify(reports.project_summary, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
