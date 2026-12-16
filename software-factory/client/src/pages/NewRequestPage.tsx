import {
  Alert,
  AlertDescription,
  Button,
  Card,
  CardContent,
  Input,
  Label,
  Textarea,
} from '@databricks/appkit-ui/react';
import { useState } from 'react';
import { apiRequest } from '../lib/api';

interface Created {
  issue_number: number;
  issue_url: string;
}

export function NewRequestPage() {
  const [title, setTitle] = useState('');
  const [goal, setGoal] = useState('');
  const [acceptance, setAcceptance] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [created, setCreated] = useState<Created | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      setCreated(
        await apiRequest<Created>('/api/requests', {
          method: 'POST',
          body: JSON.stringify({ title, goal, acceptance }),
        })
      );
      setTitle('');
      setGoal('');
      setAcceptance('');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <h1 className="text-xl font-semibold">New request</h1>
        <p className="text-sm text-muted-foreground">
          Files a GitHub issue with the <code className="rounded bg-muted px-1">factory</code> label. The next build run
          plans it, implements it in a Databricks Sandbox, has a second model review it, and opens a pull request.
        </p>
      </div>
      {created && (
        <Alert>
          <AlertDescription>
            Filed{' '}
            <a href={created.issue_url} target="_blank" rel="noreferrer" className="underline">
              issue #{created.issue_number}
            </a>
            . It shows up on the board as Queued.
          </AlertDescription>
        </Alert>
      )}
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <Card>
        <CardContent>
          <form onSubmit={(event) => void submit(event)} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="title">Title</Label>
              <Input
                id="title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Add --format json to the invoice command"
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="goal">What should change?</Label>
              <Textarea
                id="goal"
                rows={4}
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                placeholder="Describe the outcome, not the implementation."
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="acceptance">How will we know it works?</Label>
              <Textarea
                id="acceptance"
                rows={4}
                value={acceptance}
                onChange={(e) => setAcceptance(e.target.value)}
                placeholder="Acceptance criteria the factory turns into tests."
                required
              />
            </div>
            <Button type="submit" disabled={submitting}>
              {submitting ? 'Filing…' : 'File request'}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
