import type { Application, Request, Response } from 'express';
import { z } from 'zod';
import { GitHubClient } from '../factory/github';
import { appendRule, buildBoard, decideProposal, issueBody, parseRules, summarize } from '../factory/model';
import { FactoryStore } from '../factory/store';

interface AppKitServer {
  server: { extend(fn: (app: Application) => void): void };
}

const RunId = z.string().regex(/^[A-Za-z0-9._-]+$/);
const ProposalId = z.string().regex(/^rule-[A-Za-z0-9._-]+$/);
const NewRequest = z.object({
  title: z.string().trim().min(5).max(200),
  feature: z.string().trim().min(10).max(5000),
  acceptance: z.string().trim().min(5).max(5000),
  notes: z.string().trim().max(5000).optional(),
});
const Decision = z.object({ decision: z.enum(['approve', 'reject']) });

function handle(fn: (req: Request, res: Response) => Promise<void>) {
  return (req: Request, res: Response) => {
    fn(req, res).catch((error: unknown) => {
      console.error(error);
      res.status(500).json({ error: error instanceof Error ? error.message : 'Unexpected error' });
    });
  };
}

function currentUser(req: Request): string {
  return req.header('x-forwarded-email') ?? req.header('x-forwarded-preferred-username') ?? 'local-developer';
}

// An app resource binding yields the volume's full name (catalog.schema.volume); local runs may pass a path.
export function volumePath(value: string | undefined): string | null {
  if (!value) return null;
  return value.startsWith('/Volumes/') ? value.replace(/\/$/, '') : `/Volumes/${value.split('.').join('/')}`;
}

export function setupFactoryRoutes(appkit: AppKitServer) {
  const home = volumePath(process.env.FACTORY_HOME);
  if (!home) throw new Error('FACTORY_HOME is not set. Bind the factory volume to the app (see databricks.yml).');
  const store = new FactoryStore(home);
  const github = new GitHubClient(process.env.GITHUB_TOKEN || undefined);
  const workspaceHost = process.env.DATABRICKS_HOST?.replace(/^https?:\/\//, '').replace(/\/$/, '');

  appkit.server.extend((app) => {
    app.get(
      '/api/board',
      handle(async (_req, res) => {
        const config = await store.config();
        const [issues, runs, proposals] = await Promise.all([
          github.factoryIssues(config.repo),
          store.runs(),
          store.proposals(),
        ]);
        res.json({
          repo: config.repo,
          columns: buildBoard(issues, runs),
          stats: summarize(runs),
          pending_proposals: proposals.filter((p) => p.status === 'pending').length,
          automations_url: workspaceHost ? `https://${workspaceHost}/omnigent/tasks` : null,
        });
      })
    );

    app.get(
      '/api/runs/:runId',
      handle(async (req, res) => {
        const runId = RunId.safeParse(req.params.runId);
        if (!runId.success) {
          res.status(400).json({ error: 'Invalid run id' });
          return;
        }
        const run = await store.run(runId.data);
        if (!run) {
          res.status(404).json({ error: 'Run not found' });
          return;
        }
        res.json({ run, artifacts: await store.artifacts(run.run_id) });
      })
    );

    app.post(
      '/api/requests',
      handle(async (req, res) => {
        const body = NewRequest.safeParse(req.body);
        if (!body.success) {
          res.status(400).json({ error: body.error.issues.map((issue) => issue.message).join('; ') });
          return;
        }
        const config = await store.config();
        const issue = await github.createIssue(
          config.repo,
          body.data.title,
          issueBody(body.data.feature, body.data.acceptance, body.data.notes)
        );
        res.status(201).json({ issue_number: issue.number, issue_url: issue.html_url });
      })
    );

    app.get(
      '/api/learning',
      handle(async (_req, res) => {
        const [learned, proposals] = await Promise.all([store.learned(), store.proposals()]);
        res.json({
          rules: parseRules(learned),
          proposals: [...proposals].sort((a, b) => b.proposed_at.localeCompare(a.proposed_at)),
        });
      })
    );

    app.post(
      '/api/learning/:proposalId',
      handle(async (req, res) => {
        const proposalId = ProposalId.safeParse(req.params.proposalId);
        const body = Decision.safeParse(req.body);
        if (!proposalId.success || !body.success) {
          res.status(400).json({ error: 'Invalid proposal id or decision' });
          return;
        }
        const proposal = (await store.proposals()).find((p) => p.id === proposalId.data);
        if (!proposal) {
          res.status(404).json({ error: 'Proposal not found' });
          return;
        }
        if (proposal.status !== 'pending') {
          res.status(409).json({ error: `Proposal is already ${proposal.status}` });
          return;
        }
        const decided = decideProposal(proposal, body.data.decision, currentUser(req), new Date().toISOString());
        if (decided.status === 'approved') {
          await store.writeText(appendRule(await store.learned(), decided.rule), 'learning', 'learned.md');
        }
        await store.saveProposal(decided);
        res.json({ proposal: decided });
      })
    );
  });
}
