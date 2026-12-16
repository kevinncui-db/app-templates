import { describe, expect, test } from 'vitest';
import {
  appendRule,
  buildBoard,
  decideProposal,
  issueBody,
  parseRules,
  summarize,
  type IssueSummary,
  type RuleProposal,
  type RunRecord,
} from './model';

function issue(number: number, overrides: Partial<IssueSummary> = {}): IssueSummary {
  return {
    number,
    title: `Issue ${number}`,
    url: `https://github.com/o/r/issues/${number}`,
    state: 'open',
    labels: ['factory'],
    created_at: `2026-12-0${number}T00:00:00Z`,
    author: 'alice',
    ...overrides,
  };
}

function run(issueNumber: number, overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    run_id: `r-${issueNumber}`,
    repo: 'o/r',
    issue_number: issueNumber,
    issue_title: `Issue ${issueNumber}`,
    issue_url: `https://github.com/o/r/issues/${issueNumber}`,
    requested_by: 'alice',
    branch: `factory/issue-${issueNumber}`,
    status: 'working',
    session_id: 's',
    session_url: 'https://w/omnigent/c/s',
    pr_number: null,
    pr_url: null,
    review_rounds: 0,
    review_verdict: null,
    checks_passed: null,
    cost_usd: null,
    learned_rules_applied: 0,
    started_at: '2026-12-10T00:00:00Z',
    updated_at: '2026-12-10T00:00:00Z',
    finished_at: null,
    events: [],
    ...overrides,
  };
}

describe('buildBoard', () => {
  test('places issues by their latest run', () => {
    const board = buildBoard(
      [issue(1), issue(2), issue(3), issue(4), issue(5, { labels: ['bug'] })],
      [
        run(2, { status: 'needs_human', started_at: '2026-12-10T00:00:00Z' }),
        run(2, { run_id: 'r-2b', status: 'pr_open', started_at: '2026-12-11T00:00:00Z' }),
        run(3, { status: 'merged' }),
        run(4, { status: 'working' }),
      ]
    );
    expect(board.queued.map((c) => c.issue_number)).toEqual([1]);
    expect(board.in_review.map((c) => c.run?.run_id)).toEqual(['r-2b']);
    expect(board.done.map((c) => c.issue_number)).toEqual([3]);
    expect(board.working.map((c) => c.issue_number)).toEqual([4]);
    expect(board.needs_human).toEqual([]);
  });

  test('keeps runs whose issue is not in the GitHub page', () => {
    const board = buildBoard([], [run(9, { status: 'closed' })]);
    expect(board.done.map((c) => c.issue_number)).toEqual([9]);
  });

  test('ignores closed issues the factory never ran', () => {
    expect(buildBoard([issue(1, { state: 'closed' })], []).queued).toEqual([]);
  });
});

describe('summarize', () => {
  test('computes merge rate, first-pass approval, cycle time, and cost', () => {
    const stats = summarize([
      run(1, {
        status: 'merged',
        pr_number: 11,
        review_rounds: 1,
        review_verdict: 'approve',
        cost_usd: 2,
        finished_at: '2026-12-10T02:00:00Z',
      }),
      run(2, {
        status: 'merged',
        pr_number: 12,
        review_rounds: 2,
        review_verdict: 'approve',
        cost_usd: 4,
        finished_at: '2026-12-10T04:00:00Z',
      }),
      run(3, { status: 'closed', pr_number: 13, review_rounds: 1, review_verdict: 'changes', cost_usd: 3 }),
      run(4, { status: 'working' }),
    ]);
    expect(stats).toEqual({
      runs: 4,
      pull_requests: 3,
      merged: 2,
      merge_rate: 2 / 3,
      first_pass_approval_rate: 1 / 3,
      median_hours_to_merge: 3,
      total_cost_usd: 9,
      cost_per_merged_pr_usd: 4.5,
    });
  });

  test('returns nulls instead of dividing by zero', () => {
    expect(summarize([])).toMatchObject({
      merge_rate: null,
      median_hours_to_merge: null,
      cost_per_merged_pr_usd: null,
    });
  });
});

describe('learning', () => {
  const proposal: RuleProposal = {
    id: 'rule-1',
    rule: 'Use Decimal for money, never float.',
    rationale: 'Two reviews flagged floats.',
    evidence: [],
    status: 'pending',
    proposed_at: '2026-12-10T00:00:00Z',
    decided_by: null,
    decided_at: null,
  };

  test('decides a pending proposal once', () => {
    const approved = decideProposal(proposal, 'approve', 'bob@example.com', '2026-12-11T00:00:00Z');
    expect(approved).toMatchObject({ status: 'approved', decided_by: 'bob@example.com' });
    expect(() => decideProposal(approved, 'reject', 'bob@example.com', 'later')).toThrow(/already approved/);
  });

  test('appends rules without duplicates', () => {
    const once = appendRule('# Learned rules\n', 'Use Decimal for  money, never float.');
    expect(parseRules(once)).toEqual(['Use Decimal for money, never float.']);
    expect(appendRule(once, 'Use Decimal for money, never float.')).toBe(once);
  });

  test('formats a request like the GitHub issue form', () => {
    const body = issueBody(' Export the report as CSV ', 'Download has one row per record');
    expect(body).toContain('### What should the feature do?\n\nExport the report as CSV');
    expect(body).toContain('### How will we know it works?\n\nDownload has one row per record');
    expect(body).not.toContain('Notes for the implementer');
    expect(issueBody('a', 'b', 'Only touch reports/')).toContain(
      '### Notes for the implementer\n\nOnly touch reports/'
    );
  });
});
