// Reads and writes the factory's state in its Unity Catalog volume. The factory agent writes
// the same files from inside its Databricks Sandbox, where the volume is mounted locally.
import { ReadableStream, WorkspaceClient } from '@databricks/sdk-experimental';
import type { RuleProposal, RunRecord } from '../../shared/factory';

export interface FactoryConfig {
  repo: string;
  base_branch: string;
  check_command: string | null;
  max_review_rounds: number;
}

const CACHE_TTL_MS = 15_000;

export class FactoryStore {
  private readonly client = new WorkspaceClient({});
  private readonly cache = new Map<string, { at: number; value: unknown }>();

  constructor(readonly home: string) {}

  private path(...parts: string[]) {
    return [this.home, ...parts].join('/');
  }

  private async cached<T>(key: string, load: () => Promise<T>): Promise<T> {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value as T;
    const value = await load();
    this.cache.set(key, { at: Date.now(), value });
    return value;
  }

  private invalidate() {
    this.cache.clear();
  }

  async readText(...parts: string[]): Promise<string | null> {
    try {
      const response = await this.client.files.download({ file_path: this.path(...parts) });
      return response.contents ? await new Response(response.contents).text() : '';
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  async writeText(text: string, ...parts: string[]): Promise<void> {
    await this.client.files.upload({
      file_path: this.path(...parts),
      contents: ReadableStream.from([new TextEncoder().encode(text)]) as ReadableStream,
      overwrite: true,
    });
    this.invalidate();
  }

  private async readJsonDirectory<T>(...parts: string[]): Promise<T[]> {
    const names: string[] = [];
    try {
      for await (const entry of this.client.files.listDirectoryContents({ directory_path: this.path(...parts) })) {
        if (!entry.is_directory && entry.name?.endsWith('.json')) names.push(entry.name);
      }
    } catch (error) {
      if (isNotFound(error)) return [];
      throw error;
    }
    const texts = await Promise.all(names.map((name) => this.readText(...parts, name)));
    return texts.filter((text): text is string => Boolean(text)).map((text) => JSON.parse(text) as T);
  }

  config(): Promise<FactoryConfig> {
    return this.cached('config', async () => {
      const text = await this.readText('config.json');
      if (!text) throw new Error(`No config.json in ${this.home}. Run setup/setup_factory.py first.`);
      return JSON.parse(text) as FactoryConfig;
    });
  }

  runs(): Promise<RunRecord[]> {
    return this.cached('runs', () => this.readJsonDirectory<RunRecord>('runs'));
  }

  async run(runId: string): Promise<RunRecord | null> {
    const text = await this.readText('runs', `${runId}.json`);
    return text ? (JSON.parse(text) as RunRecord) : null;
  }

  async artifacts(runId: string): Promise<Record<string, string>> {
    const names = ['plan', 'checks', 'review', 'pr-body'];
    const texts = await Promise.all(names.map((name) => this.readText('runs', runId, `${name}.md`)));
    return Object.fromEntries(names.map((name, index) => [name, texts[index] ?? '']));
  }

  proposals(): Promise<RuleProposal[]> {
    return this.cached('proposals', () => this.readJsonDirectory<RuleProposal>('learning', 'proposals'));
  }

  async learned(): Promise<string> {
    return (await this.readText('learning', 'learned.md')) ?? '';
  }

  async saveProposal(proposal: RuleProposal): Promise<void> {
    await this.writeText(`${JSON.stringify(proposal, null, 2)}\n`, 'learning', 'proposals', `${proposal.id}.json`);
  }
}

function isNotFound(error: unknown): boolean {
  const text = String((error as { statusCode?: number; message?: string })?.statusCode ?? '') + String(error);
  return text.includes('404') || text.includes('NOT_FOUND') || text.includes('does not exist');
}
