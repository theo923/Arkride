import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { MissionHost } from './missionHost.ts';
import type { Item } from '../shared/types.ts';

const run = promisify(execFile);
async function github(args: string[]) {
  try {
    const { stdout } = await run('gh', args, {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000,
      maxBuffer: 2_000_000,
      env: { ...process.env, GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1', GH_PAGER: 'cat' },
    });
    return stdout.trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('Install GitHub CLI on the Arkride host, then run gh auth login.');
    throw new Error('GitHub request failed. Check gh auth status, repository access and branch names. Before retrying creation, check GitHub for an existing PR.');
  }
}

function repository(repo: string) {
  if (typeof repo !== 'string' || !/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i.test(repo) || /\/\.{1,2}$/.test(repo)) throw new Error('Enter a GitHub repository as owner/name.');
  return repo;
}

function branch(name: string) {
  if (typeof name !== 'string' || !/^[\w][\w./-]{0,199}$/.test(name) || /\.\.|\/\.|\/\/|\.lock(?:\/|$)|[./]$/.test(name)) throw new Error('Enter a valid remote branch name.');
  return name;
}

export interface SearchResults {
  hits: { id: string; source: string; excerpt: string }[];
  unavailable: string[];
}
export interface GithubItem {
  title: string;
  body: string;
  state: string;
  url: string;
  details: string[];
}

export interface Handoff {
  format: 'arkride-task-v1';
  task: string;
  context: string;
  unfinished: string[];
  diff: string;
}

/** A handoff is text only. Never accept project paths, settings, command arguments or a destination from the file. */
export function parseHandoff(json: string): Handoff {
  if (typeof json !== 'string' || Buffer.byteLength(json) > 256_000) throw new Error('Choose a handoff under 256 KB.');
  let value;
  try {
    value = JSON.parse(json);
  } catch {
    throw new Error('The handoff is not valid JSON.');
  }
  const valid = (text: unknown): text is string => typeof text === 'string' && !text.includes('\0');
  if (
    !value ||
    value.format !== 'arkride-task-v1' ||
    Object.keys(value).length !== 5 ||
    !valid(value.task) ||
    !value.task.trim() ||
    !valid(value.context) ||
    !valid(value.diff) ||
    !Array.isArray(value.unfinished) ||
    !value.unfinished.every(valid)
  )
    throw new Error('Expected an Arkride v1 task, context, unfinished list and text diff.');
  for (const text of [value.task, value.context, ...value.unfinished, value.diff]) {
    if (
      /(?:-----BEGIN [^\n]*PRIVATE KEY|\b(?:gh[pousr]_|github_pat_|sk-[\w-]{12}|AKIA[A-Z0-9]{16}|Bearer\s+\S+)|(?:password|secret|token|api[-_]?key|authorization|cookie)["']?\s*[:=]\s*\S|:\/\/[^/\s]+:[^/\s]+@)/i.test(
        text,
      )
    )
      throw new Error('Possible credential found. Remove sensitive text before sharing a handoff.');
  }
  return value;
}

function itemText(item: Item) {
  if (item.kind === 'tool') return [item.name, item.intent, item.output, item.diff];
  if (item.kind === 'skill') return [item.name, item.prompt];
  return [item.text];
}

export function boardTools(host: Pick<MissionHost, 'app' | 'history'>, gh = github) {
  return {
    async boardSearch(query: string): Promise<SearchResults> {
      if (typeof query !== 'string' || !query.trim() || query.length > 256) throw new Error('Search with 1 to 256 characters.');
      const needle = query.trim().toLowerCase();
      const { projects, sessions } = host.app();
      const hits: SearchResults['hits'] = [];
      const unavailable: string[] = [];
      for (const session of sessions) {
        const match = (source: string, text?: string) => {
          if (!text) return false;
          const pos = text.toLowerCase().indexOf(needle);
          if (pos < 0) return false;
          hits.push({ id: session.id, source, excerpt: text.slice(Math.max(0, pos - 40), pos + needle.length + 80) });
          return true;
        };
        if (
          match('Title', session.title) ||
          match('Summary', session.summary) ||
          session.openItems?.some(item => match(item.kind, item.text)) ||
          match('Project', projects.find(p => p.id === session.projectId)?.name)
        )
          continue;
        // Load cold histories in turn, not every session's attachments at once.
        try {
          const agents = await host.history(session.id);
          agents.some(
            ({ meta, items, reports }) =>
              match('Task', meta.task) ||
              reports?.some(report => match('Report', report.text)) ||
              items.some(item => itemText(item).some(text => match(meta.kind === 'main' ? 'Transcript' : meta.role || 'Worker', text))),
          );
        } catch {
          unavailable.push(session.id);
        }
      }
      return { hits, unavailable };
    },
    async boardHandoff(json: string) {
      return parseHandoff(json);
    },
    async boardGithub(repo: string, number: number, kind: 'issue' | 'pr'): Promise<GithubItem> {
      if (!Number.isSafeInteger(number) || number < 1 || (kind !== 'issue' && kind !== 'pr')) throw new Error('Enter a positive issue or pull request number.');
      const fields = kind === 'issue' ? 'title,body,state,url' : 'title,body,state,url,reviewDecision,reviews,statusCheckRollup';
      const data = JSON.parse(await gh([kind, 'view', String(number), '--repo', repository(repo), '--json', fields]));
      if (typeof data.title !== 'string' || typeof data.url !== 'string' || !data.url.endsWith(`/${kind === 'issue' ? 'issues' : 'pull'}/${number}`))
        throw new Error('Check the GitHub item type and number.');
      const details: string[] = [];
      if (kind === 'pr') {
        details.push(`Review: ${data.reviewDecision || 'No decision'}`);
        for (const review of data.reviews ?? []) details.push(`${review.author?.login ?? 'Reviewer'} · ${review.state}\n${review.body || ''}`);
        for (const check of data.statusCheckRollup ?? []) details.push(`${check.name || check.context} · ${check.conclusion || check.status || check.state}`);
        if (!data.statusCheckRollup?.length) details.push('No checks reported.');
      }
      return { title: String(data.title), body: String(data.body ?? ''), state: String(data.state), url: String(data.url), details };
    },
    async boardCreatePr(repo: string, base: string, head: string, title: string, body: string, confirmed: boolean) {
      if (confirmed !== true) throw new Error('Confirm pull request creation first.');
      if (typeof title !== 'string' || !title.trim() || title.length > 256 || typeof body !== 'string' || body.length > 16000 || title.includes('\0') || body.includes('\0') || base === head)
        throw new Error('Choose different branches and provide a title (256 characters) and description (16,000 characters maximum).');
      // POST only. Unlike gh pr create this cannot push the local branch or fork a repository.
      return gh([
        'api',
        '--hostname',
        'github.com',
        '--method',
        'POST',
        `repos/${repository(repo)}/pulls`,
        '--raw-field',
        `head=${branch(head)}`,
        '--raw-field',
        `base=${branch(base)}`,
        '--raw-field',
        `title=${title.trim()}`,
        '--raw-field',
        `body=${body}`,
        '--jq',
        '.html_url',
      ]);
    },
  };
}
