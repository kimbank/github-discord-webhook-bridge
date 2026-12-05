interface Env {
  GITHUB_WEBHOOK_SECRET: string;
  DISCORD_WEBHOOK_URL: string;
  DELIVERIES: DurableObjectNamespace;
}

interface GitHubPayload {
  action?: unknown;
  repository?: { full_name?: unknown };
}

const SUPPORTED_GITHUB_EVENTS = new Set([
  'check_run',
  'check_suite',
  'commit_comment',
  'create',
  'delete',
  'discussion',
  'discussion_comment',
  'fork',
  'issue_comment',
  'issues',
  'member',
  'public',
  'pull_request',
  'pull_request_review',
  'pull_request_review_comment',
  'push',
  'release',
  'watch',
]);

const DELIVERY_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const DISCORD_TIMEOUT_MS = 8_000;
const SIGNATURE_PATTERN = /^sha256=[a-f0-9]{64}$/;
const DELIVERY_ID_PATTERN = /^[a-zA-Z0-9-]{1,128}$/;
const DISCORD_WEBHOOK_PATH = /^\/api\/webhooks\/\d+\/[\w.-]+$/;

function respond(status: number, message: string): Response {
  return new Response(message, { status });
}

async function hasValidSignature(
  body: ArrayBuffer,
  signature: string,
  secret: string,
): Promise<boolean> {
  if (!SIGNATURE_PATTERN.test(signature)) return false;

  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  // The pattern above guarantees 32 complete hexadecimal byte pairs.
  const hexBytes = signature.slice('sha256='.length).match(/../g)!;
  const receivedMac = new Uint8Array(hexBytes.map((byte) => parseInt(byte, 16)));
  return crypto.subtle.verify('HMAC', key, receivedMac, body);
}

function parsePayload(body: ArrayBuffer): GitHubPayload | null {
  try {
    const json = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(body);
    const payload: unknown = JSON.parse(json);
    if (!payload || typeof payload !== 'object') return null;
    return payload as GitHubPayload;
  } catch {
    return null;
  }
}

function isValidRepositoryName(payload: GitHubPayload): boolean {
  const name = payload.repository?.full_name;
  return typeof name === 'string' && name.length <= 200;
}

function discordWebhookUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    const isAllowed =
      url.protocol === 'https:' &&
      url.hostname === 'discord.com' &&
      DISCORD_WEBHOOK_PATH.test(url.pathname) &&
      !url.search &&
      !url.hash &&
      !url.username &&
      !url.password &&
      !url.port;
    return isAllowed ? url : null;
  } catch {
    return null;
  }
}

function privatizedMessage(body: ArrayBuffer): string {
  // The Worker already validated this payload before calling the Durable Object.
  const payload = JSON.parse(new TextDecoder().decode(body));
  const name: string = payload.repository.full_name
    .replace(/[\\`*_~|>\[\]()]/g, '\\$&')
    .replace(/[\r\n]/g, ' ');

  return JSON.stringify({
    content: `Repository \`${name.replace(/`/g, '')}\` was made private.`,
    allowed_mentions: { parse: [] },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method !== 'POST') return respond(405, 'Method not allowed');
    if (!env.GITHUB_WEBHOOK_SECRET || !env.DISCORD_WEBHOOK_URL) {
      return respond(500, 'Missing configuration');
    }

    const signature = request.headers.get('x-hub-signature-256') || '';
    // Reject malformed signatures before reading the potentially large body.
    if (!SIGNATURE_PATTERN.test(signature)) return respond(401, 'Invalid signature');

    const body = await request.arrayBuffer();
    if (!(await hasValidSignature(body, signature, env.GITHUB_WEBHOOK_SECRET))) {
      return respond(401, 'Invalid signature');
    }

    const event = request.headers.get('x-github-event');
    const deliveryId = request.headers.get('x-github-delivery');
    if (!event || !deliveryId || !DELIVERY_ID_PATTERN.test(deliveryId)) {
      return respond(400, 'Missing or invalid event or delivery');
    }
    if (event === 'ping') return respond(200, 'pong');

    const payload = parsePayload(body);
    if (!payload) return respond(400, 'Invalid JSON');

    if (event === 'repository' && payload.action === 'privatized') {
      if (!isValidRepositoryName(payload)) return respond(400, 'Invalid repository');
    } else if (!SUPPORTED_GITHUB_EVENTS.has(event)) {
      return respond(200, 'Ignored');
    }

    const objectId = env.DELIVERIES.idFromName(deliveryId);
    const delivery = env.DELIVERIES.get(objectId);
    const headers = new Headers({
      'x-github-event': event,
      'x-github-delivery': deliveryId,
      'content-type': 'application/json',
    });
    return delivery.fetch(new Request('https://internal/', { method: 'POST', headers, body }));
  },
};

export class Delivery {
  private state: DurableObjectState;
  private env: Env;
  private queue: Promise<void> = Promise.resolve();

  constructor(state: DurableObjectState, env: Env) {
    this.state = state;
    this.env = env;
  }

  async fetch(request: Request): Promise<Response> {
    // Storage gates alone do not serialize requests across the outbound fetch.
    const previous = this.queue;
    let release!: () => void;
    this.queue = new Promise<void>((resolve) => {
      release = resolve;
    });

    await previous;
    try {
      return await this.deliver(request);
    } finally {
      release();
    }
  }

  private async deliver(request: Request): Promise<Response> {
    if (await this.state.storage.get('sent')) return respond(200, 'Duplicate');

    const event = request.headers.get('x-github-event')!;
    const body = await request.arrayBuffer();
    const url = discordWebhookUrl(this.env.DISCORD_WEBHOOK_URL);
    if (!url) return respond(500, 'Invalid Discord URL');

    const headers = new Headers({ 'content-type': 'application/json' });
    let content: BodyInit = body;
    if (event === 'repository') {
      content = privatizedMessage(body);
    } else {
      url.pathname += '/github';
      headers.set('x-github-event', event);
      headers.set('x-github-delivery', request.headers.get('x-github-delivery')!);
    }
    url.searchParams.set('wait', 'true');

    try {
      const response = await fetch(url.toString(), {
        method: 'POST',
        headers,
        body: content,
        redirect: 'error',
        signal: AbortSignal.timeout(DISCORD_TIMEOUT_MS),
      });
      if (!response.ok) {
        return respond(502, `Discord rejected delivery (${response.status})`);
      }

      await this.state.storage.setAlarm(Date.now() + DELIVERY_RETENTION_MS);
      await this.state.storage.put('sent', true);
      return respond(200, 'Delivered');
    } catch {
      return respond(502, 'Discord delivery failed');
    }
  }

  async alarm(): Promise<void> {
    await this.state.storage.deleteAll();
  }
}
