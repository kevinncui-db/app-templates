import { Alert, AlertDescription, Card, CardContent, Skeleton } from '@databricks/appkit-ui/react';
import { ExternalLink, GitPullRequest } from 'lucide-react';
import { Link } from 'react-router';
import { COLUMNS, type Board, type BoardCard, type Column, type FactoryStats } from '../../../shared/factory';
import { RunBadges } from '../components/RunBadges';
import { formatHours, formatPercent, formatUsd, timeAgo, useApi } from '../lib/api';

interface BoardResponse {
  repo: string;
  columns: Board;
  stats: FactoryStats;
  pending_proposals: number;
  automations_url: string | null;
}

const COLUMN_TITLES: Record<Column, { title: string; hint: string }> = {
  queued: { title: 'Queued', hint: 'Labeled factory, not started' },
  working: { title: 'Building', hint: 'Planning, implementing, reviewing' },
  in_review: { title: 'In review', hint: 'Pull request waiting on a person' },
  needs_human: { title: 'Needs a person', hint: 'Blocked or draft pull request' },
  done: { title: 'Done', hint: 'Merged or closed' },
};

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <Card className="py-4">
      <CardContent className="px-4">
        <div className="text-xs text-muted-foreground">{label}</div>
        <div className="text-2xl font-semibold tabular-nums">{value}</div>
      </CardContent>
    </Card>
  );
}

function StatsStrip({ stats }: { stats: FactoryStats }) {
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
      <Stat label="Pull requests opened" value={String(stats.pull_requests)} />
      <Stat label="Merged" value={String(stats.merged)} />
      <Stat label="Merge rate" value={formatPercent(stats.merge_rate)} />
      <Stat label="Approved on first review" value={formatPercent(stats.first_pass_approval_rate)} />
      <Stat label="Median time to merge" value={formatHours(stats.median_hours_to_merge)} />
      <Stat label="Cost per merged PR" value={formatUsd(stats.cost_per_merged_pr_usd)} />
    </div>
  );
}

function WorkCard({ card }: { card: BoardCard }) {
  const run = card.run;
  const title = (
    <div className="text-sm font-medium leading-snug">
      <span className="text-muted-foreground">#{card.issue_number}</span> {card.title}
    </div>
  );
  return (
    <Card className="gap-2 py-3 transition-colors hover:border-primary/60">
      <CardContent className="space-y-2 px-3">
        {run ? (
          <Link to={`/runs/${run.run_id}`} className="block">
            {title}
          </Link>
        ) : (
          <a href={card.issue_url} target="_blank" rel="noreferrer" className="block">
            {title}
          </a>
        )}
        {run && <RunBadges run={run} />}
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span>
            {run
              ? `Updated ${timeAgo(run.updated_at)}`
              : `Filed ${timeAgo(card.created_at)} by ${card.author ?? 'unknown'}`}
          </span>
          {run?.pr_url && (
            <a
              href={run.pr_url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 hover:text-foreground"
            >
              <GitPullRequest className="size-3.5" />#{run.pr_number}
            </a>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function BoardColumn({ column, cards }: { column: Column; cards: BoardCard[] }) {
  const { title, hint } = COLUMN_TITLES[column];
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <header className="flex items-baseline justify-between px-1">
        <h2 className="text-sm font-semibold">
          {title} <span className="font-normal text-muted-foreground">{cards.length}</span>
        </h2>
        <span className="hidden text-xs text-muted-foreground 2xl:inline">{hint}</span>
      </header>
      <div className="flex flex-col gap-2 rounded-lg bg-muted/50 p-2 min-h-32">
        {cards.map((card) => (
          <WorkCard key={card.issue_number} card={card} />
        ))}
        {cards.length === 0 && <p className="px-2 py-6 text-center text-xs text-muted-foreground">Nothing here</p>}
      </div>
    </section>
  );
}

export function BoardPage() {
  const { data, error } = useApi<BoardResponse>('/api/board', 30_000);

  if (error) {
    return (
      <Alert variant="destructive">
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    );
  }
  if (!data) return <Skeleton className="h-96 w-full" />;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold">Factory board</h1>
          <p className="text-sm text-muted-foreground">
            Feature requests labeled <code className="rounded bg-muted px-1">factory</code> in{' '}
            <a
              href={`https://github.com/${data.repo}`}
              target="_blank"
              rel="noreferrer"
              className="underline-offset-2 hover:underline"
            >
              {data.repo}
            </a>{' '}
            become reviewed pull requests. A person merges.
          </p>
        </div>
        {data.automations_url && (
          <a
            href={data.automations_url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
          >
            Omnigent automations <ExternalLink className="size-3.5" />
          </a>
        )}
      </div>
      <StatsStrip stats={data.stats} />
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3 xl:grid-cols-5">
        {COLUMNS.map((column) => (
          <BoardColumn key={column} column={column} cards={data.columns[column]} />
        ))}
      </div>
    </div>
  );
}
