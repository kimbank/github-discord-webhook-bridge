// Use a fixed image rather than a payload-supplied URL for both identities.
const GITHUB_MARK = 'https://github.githubassets.com/images/modules/logos_page/GitHub-Mark.png';
const EMBED_COLOR = 0x7188e0;

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function repositoryName(repository: unknown): string | undefined {
  const name = isObject(repository) && repository.full_name;
  if (typeof name !== 'string' || name.length > 200) return;
  if (!/^[\w-]+\/[\w.-]+$/u.test(name) || /\s/u.test(name)) return;
  const [, slug] = name.split('/');
  return slug !== '.' && slug !== '..' ? name : undefined;
}

function actorRow(sender: unknown) {
  const login = isObject(sender) && sender.login;
  if (typeof login !== 'string' || !/^[\w-]{1,100}(?:\[bot\])?$/u.test(login) || /\s/u.test(login))
    return;
  return {
    name: login,
    url: `https://github.com/${encodeURIComponent(login)}`,
    icon_url: GITHUB_MARK,
  };
}

// Only display known verbs; repository_dispatch.action, for example, is caller-defined.
const displayActions = new Set([
  'created',
  'deleted',
  'opened',
  'closed',
  'edited',
  'updated',
  'requested',
  'queued',
  'in_progress',
  'completed',
  'published',
  'resolved',
  'reopened',
  'added',
  'removed',
  'archived',
  'unarchived',
  'renamed',
  'publicized',
  'privatized',
  'approved',
  'rejected',
  'dismissed',
  'submitted',
  'suspended',
  'unsuspended',
  'revoked',
]);

const statuses = new Set([
  'requested',
  'waiting',
  'queued',
  'pending',
  'in_progress',
  'completed',
  'success',
  'failure',
  'error',
  'cancelled',
  'timed_out',
  'skipped',
  'neutral',
  'inactive',
  'action_required',
  'stale',
  'startup_failure',
]);

function eventStatus(event: string, payload: Record<string, unknown>): string | undefined {
  let state: unknown;
  if (event === 'status') state = payload.state;
  if (event === 'deployment_status' && isObject(payload.deployment_status))
    state = payload.deployment_status.state;
  if (event === 'workflow_run' || event === 'workflow_job') {
    const run = payload[event];
    if (isObject(run)) state = run.conclusion ?? run.status;
  }
  if (typeof state === 'string' && statuses.has(state))
    return `Status: **${state.replaceAll('_', ' ')}**`;
}

function summarize(event: string, payload: Record<string, unknown>) {
  const action = payload.action;
  if (event === 'repository' && action === 'privatized') {
    return { headline: 'Repository made private', detail: 'Visibility changed to **private**.' };
  }
  if (event === 'ping')
    return { headline: 'Webhook ping', detail: 'GitHub is checking this webhook connection.' };
  const label = (event[0].toUpperCase() + event.slice(1)).replaceAll('_', ' ');
  const verb =
    typeof action === 'string' && displayActions.has(action)
      ? action.replaceAll('_', ' ')
      : undefined;
  return { headline: verb ? `${label}: ${verb}` : label, detail: eventStatus(event, payload) };
}

export function discordCard(event: string, payload: Record<string, unknown>) {
  const { headline, detail } = summarize(event, payload);
  const repo = repositoryName(payload.repository);
  const slug = repo?.split('/')[1];
  return {
    username: 'GitHub',
    avatar_url: GITHUB_MARK,
    allowed_mentions: { parse: [] },
    embeds: [
      {
        author: actorRow(payload.sender),
        title: slug ? `[${slug}] ${headline}` : headline,
        url: repo ? `https://github.com/${repo}` : undefined,
        color: EMBED_COLOR,
        description: detail,
        footer: { text: `Webhook bridge · ${event}` },
      },
    ],
  };
}
