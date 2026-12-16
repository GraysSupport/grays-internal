// scripts/ops-stacked-pr-guard-smoke.mjs — offline smoke for P52 (owner approved 16 Dec 2026): the GitHub
// Action .github/workflows/stacked-pr-guard.yml that fails a PR whose base is a feature branch already
// merged into main ("retarget to main first"). Reads the workflow text only — no network, no app code.
//
//   node scripts/ops-stacked-pr-guard-smoke.mjs

import { readFileSync } from 'node:fs';

let passed = 0;
function check(name, cond, detail) {
  if (!cond) throw new Error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
}

const wf = readFileSync(new URL('../.github/workflows/stacked-pr-guard.yml', import.meta.url), 'utf8');
const runBlocks = [...wf.matchAll(/run: \|\n([\s\S]*?)(?=\n\s{0,6}-\s|\n\s{0,2}\w[\w-]*:\n|$)/g)].map((m) => m[1]);

console.log('triggers and permissions');
check('runs on pull_request open / reopen / push / edit (base change) / close', /pull_request:\s*\n\s*types: \[opened, reopened, synchronize, edited, closed\]/.test(wf));
check('least privilege: contents read, pull-requests + checks write only', /permissions:\s*\n\s*contents: read\s*(#.*)?\n\s*pull-requests: write\s*(#.*)?\n\s*checks: write/.test(wf) && !/\bactions: write|contents: write/.test(wf));
check('never pull_request_target (no untrusted-code privilege)', !/pull_request_target/.test(wf));

console.log('\nguard job');
check('skipped only for the close event', /guard:\s*\n\s*if: github\.event\.action != 'closed'/.test(wf));
check('PRs into the default branch pass at once', /if \[ "\$BASE" = "\$DEFAULT" \]; then[\s\S]{0,80}exit 0/.test(wf));
check('looks for a MERGED PR from the base branch into main', /gh pr list --repo "\$REPO" --state merged --base "\$DEFAULT" --head "\$BASE"/.test(wf));
check('fails with "Retarget to main first"', /::error title=Retarget to main first::[\s\S]{0,400}exit 1/.test(wf));

console.log('\nflag job (when the base PR merges)');
check('only for a PR merged into the default branch', /flag-stacked-prs:\s*\n\s*if: github\.event\.action == 'closed' && github\.event\.pull_request\.merged == true && github\.event\.pull_request\.base\.ref == github\.event\.repository\.default_branch/.test(wf));
check('finds open PRs whose base is the merged branch', /gh pr list --repo "\$REPO" --state open --base "\$HEAD_REF"/.test(wf));
check('marks each red with a check run named like the guard job', /check-runs"[\s\S]{0,40}-f name='guard'[\s\S]{0,80}conclusion='failure'/.test(wf));
check('…and comments "Retarget to main first"', /gh pr comment "\$n"[\s\S]{0,80}Retarget to main first/.test(wf));

console.log('\nsafety');
check('branch names reach the shell only through env vars (no ${{ }} inside run scripts — injection-safe)', runBlocks.length === 2 && runBlocks.every((b) => !/\$\{\{/.test(b)), `${runBlocks.length} run blocks`);
check('strict shell in both steps', runBlocks.every((b) => /set -euo pipefail/.test(b)));
check('no app code touched by this workflow (no checkout, no npm)', !/actions\/checkout|npm /.test(wf));

console.log(`\nops-stacked-pr-guard smoke: ${passed} checks passed`);
