// Types shared by the Factory Console server and client. The factory agent writes RunRecord and
// RuleProposal JSON files to the volume (see factory-agent/scripts/factory.py).

export type RunStatus = 'working' | 'pr_open' | 'needs_human' | 'merged' | 'closed' | 'failed';

export interface RunEvent {
  at: string;
  status: string;
  note: string;
}

export interface RunRecord {
  run_id: string;
  repo: string;
  issue_number: number;
  issue_title: string;
  issue_url: string;
  requested_by: string | null;
  branch: string;
  status: RunStatus;
  session_id: string | null;
  session_url: string | null;
  pr_number: number | null;
  pr_url: string | null;
  review_rounds: number;
  review_verdict: 'approve' | 'changes' | null;
  checks_passed: boolean | null;
  cost_usd: number | null;
  learned_rules_applied: number;
  started_at: string;
  updated_at: string;
  finished_at: string | null;
  events: RunEvent[];
}

export interface IssueSummary {
  number: number;
  title: string;
  url: string;
  state: 'open' | 'closed';
  labels: string[];
  created_at: string;
  author: string | null;
}

export const COLUMNS = ['queued', 'working', 'in_review', 'needs_human', 'done'] as const;
export type Column = (typeof COLUMNS)[number];

export interface BoardCard {
  issue_number: number;
  title: string;
  issue_url: string;
  created_at: string;
  author: string | null;
  run: RunRecord | null;
}

export type Board = Record<Column, BoardCard[]>;

export interface FactoryStats {
  runs: number;
  pull_requests: number;
  merged: number;
  merge_rate: number | null;
  first_pass_approval_rate: number | null;
  median_hours_to_merge: number | null;
  total_cost_usd: number;
  cost_per_merged_pr_usd: number | null;
}

export interface RuleProposal {
  id: string;
  rule: string;
  rationale: string;
  evidence: string[];
  status: 'pending' | 'approved' | 'rejected';
  proposed_at: string;
  decided_by: string | null;
  decided_at: string | null;
}
