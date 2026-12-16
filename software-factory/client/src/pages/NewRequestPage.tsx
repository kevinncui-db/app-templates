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

const EMPTY_FORM = { title: '', feature: '', acceptance: '', notes: '' };

export function NewRequestPage() {
  const [form, setForm] = useState(EMPTY_FORM);
  const [submitting, setSubmitting] = useState(false);
  const [created, setCreated] = useState<Created | null>(null);
  const [error, setError] = useState<string | null>(null);

  const update =
    (field: keyof typeof EMPTY_FORM) => (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setForm({ ...form, [field]: event.target.value });

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      setCreated(await apiRequest<Created>('/api/requests', { method: 'POST', body: JSON.stringify(form) }));
      setForm(EMPTY_FORM);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <h1 className="text-xl font-semibold">New feature request</h1>
        <p className="text-sm text-muted-foreground">
          Files a GitHub issue with the <code className="rounded bg-muted px-1">factory</code> label. The next build run
          plans the feature, implements it in a Databricks Sandbox, has a second model review it, and opens a pull
          request for your team to review.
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
                value={form.title}
                onChange={update('title')}
                placeholder="Export the usage report as CSV"
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="feature">What should the feature do?</Label>
              <Textarea
                id="feature"
                rows={4}
                value={form.feature}
                onChange={update('feature')}
                placeholder="Describe the outcome for users and why it matters, not the implementation."
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="acceptance">How will we know it works?</Label>
              <Textarea
                id="acceptance"
                rows={4}
                value={form.acceptance}
                onChange={update('acceptance')}
                placeholder="Acceptance criteria, one per line. The factory turns each one into a test."
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="notes">Notes for the implementer (optional)</Label>
              <Textarea
                id="notes"
                rows={3}
                value={form.notes}
                onChange={update('notes')}
                placeholder="Files or modules involved, constraints, and anything out of scope."
              />
            </div>
            <Button type="submit" disabled={submitting}>
              {submitting ? 'Filing…' : 'File feature request'}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
