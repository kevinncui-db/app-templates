import { Badge } from '@databricks/appkit-ui/react';
import type { RunRecord } from '../../../shared/factory';
import { formatUsd } from '../lib/api';

export function VerdictBadge({ run }: { run: RunRecord }) {
  if (!run.review_verdict) return null;
  const approved = run.review_verdict === 'approve';
  return (
    <Badge variant={approved ? 'secondary' : 'destructive'} title="Codex cross-vendor review">
      {approved ? 'Review approved' : 'Changes requested'}
      {run.review_rounds > 1 ? ` · ${run.review_rounds} rounds` : ''}
    </Badge>
  );
}

export function ChecksBadge({ run }: { run: RunRecord }) {
  if (run.checks_passed === null) return null;
  return (
    <Badge variant={run.checks_passed ? 'outline' : 'destructive'}>
      {run.checks_passed ? 'Checks passed' : 'Checks failed'}
    </Badge>
  );
}

export function RunBadges({ run }: { run: RunRecord }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <ChecksBadge run={run} />
      <VerdictBadge run={run} />
      {run.cost_usd != null && <Badge variant="outline">{formatUsd(run.cost_usd)}</Badge>}
      {run.learned_rules_applied > 0 && (
        <Badge variant="outline" title="Learned rules included in the plan">
          {run.learned_rules_applied} rules
        </Badge>
      )}
    </div>
  );
}
