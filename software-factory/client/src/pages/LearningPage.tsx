import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Skeleton,
} from '@databricks/appkit-ui/react';
import { useState } from 'react';
import type { RuleProposal } from '../../../shared/factory';
import { apiRequest, timeAgo, useApi } from '../lib/api';

interface LearningResponse {
  rules: string[];
  proposals: RuleProposal[];
}

function ProposalCard({ proposal, onDecided }: { proposal: RuleProposal; onDecided: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function decide(decision: 'approve' | 'reject') {
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/api/learning/${proposal.id}`, { method: 'POST', body: JSON.stringify({ decision }) });
      onDecided();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="gap-3">
      <CardHeader>
        <CardTitle className="text-sm font-medium leading-snug">{proposal.rule}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">{proposal.rationale}</p>
        {proposal.evidence.length > 0 && (
          <div className="flex flex-wrap gap-2 text-xs">
            {proposal.evidence.map((url, index) => (
              <a key={url} href={url} target="_blank" rel="noreferrer" className="underline-offset-2 hover:underline">
                Review comment {index + 1}
              </a>
            ))}
          </div>
        )}
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <div className="flex items-center justify-between">
          <span className="text-xs text-muted-foreground">Proposed {timeAgo(proposal.proposed_at)}</span>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void decide('reject')}>
              Reject
            </Button>
            <Button size="sm" disabled={busy} onClick={() => void decide('approve')}>
              Approve rule
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

export function LearningPage() {
  const { data, error, reload } = useApi<LearningResponse>('/api/learning');

  if (error) {
    return (
      <Alert variant="destructive">
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    );
  }
  if (!data) return <Skeleton className="h-96 w-full" />;
  const pending = data.proposals.filter((p) => p.status === 'pending');
  const decided = data.proposals.filter((p) => p.status !== 'pending');

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Learning</h1>
        <p className="text-sm text-muted-foreground">
          Each day the factory reads human review comments on its pull requests and proposes rules. Approved rules go
          into every future plan, so the same comment does not come up twice.
        </p>
      </div>
      <div className="grid gap-6 lg:grid-cols-[1fr_380px]">
        <section className="space-y-3">
          <h2 className="text-sm font-semibold">
            Waiting for you <span className="font-normal text-muted-foreground">{pending.length}</span>
          </h2>
          {pending.map((proposal) => (
            <ProposalCard key={proposal.id} proposal={proposal} onDecided={reload} />
          ))}
          {pending.length === 0 && <p className="text-sm text-muted-foreground">No proposals waiting.</p>}
          {decided.length > 0 && (
            <div className="space-y-2 pt-4">
              <h2 className="text-sm font-semibold">Decided</h2>
              {decided.map((proposal) => (
                <div key={proposal.id} className="flex items-start justify-between gap-3 text-sm">
                  <span className="text-muted-foreground">{proposal.rule}</span>
                  <Badge variant={proposal.status === 'approved' ? 'secondary' : 'outline'}>{proposal.status}</Badge>
                </div>
              ))}
            </div>
          )}
        </section>
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Active rules ({data.rules.length})</CardTitle>
          </CardHeader>
          <CardContent>
            {data.rules.length === 0 ? (
              <p className="text-sm text-muted-foreground">No rules yet. Approve a proposal to add one.</p>
            ) : (
              <ol className="list-decimal space-y-2 pl-5 text-sm">
                {data.rules.map((rule) => (
                  <li key={rule}>{rule}</li>
                ))}
              </ol>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
