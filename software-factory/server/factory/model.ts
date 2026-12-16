// Pure board, stats, and learning logic. No I/O, so it is unit-tested directly.
import {
  COLUMNS,
  type Board,
  type Column,
  type FactoryStats,
  type IssueSummary,
  type RuleProposal,
  type RunRecord,
  type RunStatus,
} from '../../shared/factory';

export type { Board, FactoryStats, IssueSummary, RuleProposal, RunRecord };

const COLUMN_BY_STATUS: Record<RunStatus, Column> = {
  working: 'working',
  pr_open: 'in_review',
  needs_human: 'needs_human',
  failed: 'needs_human',
  merged: 'done',
  closed: 'done',
};

export function latestRunByIssue(runs: RunRecord[]): Map<number, RunRecord> {
  const latest = new Map<number, RunRecord>();
  for (const run of runs) {
    const current = latest.get(run.issue_number);
    if (!current || run.started_at > current.started_at) latest.set(run.issue_number, run);
  }
  return latest;
}

export function buildBoard(issues: IssueSummary[], runs: RunRecord[]): Board {
  const board: Board = { queued: [], working: [], in_review: [], needs_human: [], done: [] };
  const latest = latestRunByIssue(runs);
  const seen = new Set<number>();

  for (const issue of issues) {
    const run = latest.get(issue.number) ?? null;
    if (!run && (issue.state !== 'open' || !issue.labels.includes('factory'))) continue;
    seen.add(issue.number);
    const column = run ? COLUMN_BY_STATUS[run.status] : 'queued';
    board[column].push({
      issue_number: issue.number,
      title: issue.title,
      issue_url: issue.url,
      created_at: issue.created_at,
      author: issue.author,
      run,
    });
  }
  // Runs whose issue fell outside the GitHub page still belong on the board.
  for (const run of latest.values()) {
    if (seen.has(run.issue_number)) continue;
    board[COLUMN_BY_STATUS[run.status]].push({
      issue_number: run.issue_number,
      title: run.issue_title,
      issue_url: run.issue_url,
      created_at: run.started_at,
      author: run.requested_by,
      run,
    });
  }
  board.queued.sort((a, b) => a.created_at.localeCompare(b.created_at));
  for (const column of COLUMNS.filter((c) => c !== 'queued')) {
    board[column].sort((a, b) => (b.run?.updated_at ?? '').localeCompare(a.run?.updated_at ?? ''));
  }
  return board;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

const ratio = (part: number, whole: number) => (whole === 0 ? null : part / whole);

export function summarize(runs: RunRecord[]): FactoryStats {
  const merged = runs.filter((run) => run.status === 'merged');
  const decided = runs.filter((run) => run.status === 'merged' || run.status === 'closed');
  const reviewed = runs.filter((run) => run.review_verdict !== null);
  const totalCost = runs.reduce((sum, run) => sum + (run.cost_usd ?? 0), 0);
  const hoursToMerge = merged
    .filter((run) => run.finished_at)
    .map((run) => (Date.parse(run.finished_at as string) - Date.parse(run.started_at)) / 3_600_000);

  return {
    runs: runs.length,
    pull_requests: runs.filter((run) => run.pr_number !== null).length,
    merged: merged.length,
    merge_rate: ratio(merged.length, decided.length),
    first_pass_approval_rate: ratio(
      reviewed.filter((run) => run.review_rounds === 1 && run.review_verdict === 'approve').length,
      reviewed.length
    ),
    median_hours_to_merge: median(hoursToMerge),
    total_cost_usd: totalCost,
    cost_per_merged_pr_usd: merged.length ? totalCost / merged.length : null,
  };
}

export function decideProposal(
  proposal: RuleProposal,
  decision: 'approve' | 'reject',
  decidedBy: string,
  now: string
): RuleProposal {
  if (proposal.status !== 'pending') throw new Error(`proposal ${proposal.id} is already ${proposal.status}`);
  return {
    ...proposal,
    status: decision === 'approve' ? 'approved' : 'rejected',
    decided_by: decidedBy,
    decided_at: now,
  };
}

export function parseRules(learnedMarkdown: string): string[] {
  return learnedMarkdown
    .split('\n')
    .filter((line) => line.startsWith('- '))
    .map((line) => line.slice(2).trim());
}

export function appendRule(learnedMarkdown: string, rule: string): string {
  const oneLine = rule.replace(/\s+/g, ' ').trim();
  if (parseRules(learnedMarkdown).includes(oneLine)) return learnedMarkdown;
  const base = learnedMarkdown.endsWith('\n') || learnedMarkdown === '' ? learnedMarkdown : `${learnedMarkdown}\n`;
  return `${base}- ${oneLine}\n`;
}

// Matches target-repo/.github/ISSUE_TEMPLATE/feature-request.yml, so issues read the same from either entry point.
export function issueBody(feature: string, acceptance: string, notes = ''): string {
  const sections = [
    `### What should the feature do?\n\n${feature.trim()}`,
    `### How will we know it works?\n\n${acceptance.trim()}`,
    ...(notes.trim() ? [`### Notes for the implementer\n\n${notes.trim()}`] : []),
    '_Filed from the Factory Console._',
  ];
  return `${sections.join('\n\n')}\n`;
}
