// Minimal GitHub REST client: list the factory's issues and file new requests.
import type { IssueSummary } from '../../shared/factory';

interface GitHubIssue {
  number: number;
  title: string;
  html_url: string;
  state: 'open' | 'closed';
  labels: { name: string }[];
  created_at: string;
  user: { login: string } | null;
  pull_request?: unknown;
}

export class GitHubClient {
  constructor(private readonly token: string | undefined) {}

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await fetch(`https://api.github.com${path}`, {
      ...init,
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      },
    });
    if (!response.ok)
      throw new Error(`GitHub ${init.method ?? 'GET'} ${path} failed: ${response.status} ${await response.text()}`);
    return (await response.json()) as T;
  }

  async factoryIssues(repo: string): Promise<IssueSummary[]> {
    const issues = await this.request<GitHubIssue[]>(
      `/repos/${repo}/issues?labels=factory&state=all&sort=created&direction=desc&per_page=100`
    );
    return issues
      .filter((issue) => !issue.pull_request)
      .map((issue) => ({
        number: issue.number,
        title: issue.title,
        url: issue.html_url,
        state: issue.state,
        labels: issue.labels.map((label) => label.name),
        created_at: issue.created_at,
        author: issue.user?.login ?? null,
      }));
  }

  async createIssue(repo: string, title: string, body: string): Promise<{ number: number; html_url: string }> {
    if (!this.token) throw new Error('GITHUB_TOKEN is not set, so the console cannot file issues.');
    return this.request(`/repos/${repo}/issues`, {
      method: 'POST',
      body: JSON.stringify({ title, body, labels: ['factory'] }),
    });
  }
}
