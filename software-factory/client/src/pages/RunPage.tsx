import {
  Alert,
  AlertDescription,
  Badge,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Skeleton,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@databricks/appkit-ui/react';
import { ArrowLeft, Bot, ExternalLink, GitPullRequest } from 'lucide-react';
import { Link, useParams } from 'react-router';
import type { RunRecord } from '../../../shared/factory';
import { RunBadges } from '../components/RunBadges';
import { timeAgo, useApi } from '../lib/api';

interface RunResponse {
  run: RunRecord;
  artifacts: Record<'plan' | 'checks' | 'review' | 'pr-body', string>;
}

const ARTIFACT_TABS = [
  { key: 'plan', label: 'Plan' },
  { key: 'checks', label: 'Checks' },
  { key: 'review', label: 'Codex review' },
  { key: 'pr-body', label: 'Pull request' },
] as const;

function ExternalButton({ href, icon, label }: { href: string; icon: React.ReactNode; label: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm hover:border-primary hover:text-primary"
    >
      {icon}
      {label}
      <ExternalLink className="size-3" />
    </a>
  );
}

function Timeline({ run }: { run: RunRecord }) {
  return (
    <ol className="space-y-3">
      {run.events.map((event) => (
        <li key={`${event.at}-${event.status}-${event.note}`} className="flex gap-3 text-sm">
          <span className="mt-1.5 size-2 shrink-0 rounded-full bg-primary" />
          <div>
            <div>{event.note || event.status}</div>
            <div className="text-xs text-muted-foreground">
              {event.status} · {timeAgo(event.at)}
            </div>
          </div>
        </li>
      ))}
    </ol>
  );
}

export function RunPage() {
  const { runId = '' } = useParams();
  const { data, error } = useApi<RunResponse>(`/api/runs/${encodeURIComponent(runId)}`, 30_000);

  if (error) {
    return (
      <Alert variant="destructive">
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    );
  }
  if (!data) return <Skeleton className="h-96 w-full" />;
  const { run, artifacts } = data;

  return (
    <div className="space-y-6">
      <Link to="/" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" /> Board
      </Link>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-2">
          <h1 className="text-xl font-semibold">
            <span className="text-muted-foreground">#{run.issue_number}</span> {run.issue_title}
          </h1>
          <div className="flex flex-wrap items-center gap-2">
            <Badge>{run.status.replace('_', ' ')}</Badge>
            <RunBadges run={run} />
          </div>
          <p className="font-mono text-xs text-muted-foreground">
            {run.run_id} · {run.branch}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {run.pr_url && (
            <ExternalButton
              href={run.pr_url}
              icon={<GitPullRequest className="size-4" />}
              label={`PR #${run.pr_number}`}
            />
          )}
          {run.session_url && (
            <ExternalButton href={run.session_url} icon={<Bot className="size-4" />} label="Omnigent session" />
          )}
          <ExternalButton href={run.issue_url} icon={null} label="Issue" />
        </div>
      </div>
      <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <Tabs defaultValue="plan">
          <TabsList>
            {ARTIFACT_TABS.map((tab) => (
              <TabsTrigger key={tab.key} value={tab.key}>
                {tab.label}
              </TabsTrigger>
            ))}
          </TabsList>
          {ARTIFACT_TABS.map((tab) => (
            <TabsContent key={tab.key} value={tab.key}>
              <Card>
                <CardContent>
                  <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed">
                    {artifacts[tab.key] || 'Not written yet.'}
                  </pre>
                </CardContent>
              </Card>
            </TabsContent>
          ))}
        </Tabs>
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Timeline</CardTitle>
          </CardHeader>
          <CardContent>
            <Timeline run={run} />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
