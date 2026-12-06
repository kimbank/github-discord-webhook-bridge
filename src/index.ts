import { discordCard, isObject, repositoryName } from './discord-card.ts';
import { cardEvents, isMuted, nativeEvents } from './events.ts';

interface Env {
  GITHUB_WEBHOOK_SECRET: string;
  DISCORD_WEBHOOK_URL?: string;
  PREVIEW_SINK?: string;
  DISABLED_EVENTS?: string;
  DELIVERIES: DurableObjectNamespace;
}

type GitHubPayload = Record<string, unknown>;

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
    return isObject(payload) ? payload : null;
  } catch {
    return null;
  }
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

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method !== 'POST') return respond(405, 'Method not allowed');
    const isPreview = env.PREVIEW_SINK === 'true';
    const validDestination = isPreview ? !env.DISCORD_WEBHOOK_URL : Boolean(env.DISCORD_WEBHOOK_URL);
    if (!env.GITHUB_WEBHOOK_SECRET || !validDestination) {
      return respond(500, 'Invalid delivery configuration');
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
    const payload = parsePayload(body);
    if (!payload) return respond(400, 'Invalid JSON');
    if (!nativeEvents.has(event) && !cardEvents.has(event)) return respond(200, 'Ignored');
    if (isMuted(env.DISABLED_EVENTS, event, payload.action)) {
      return respond(200, event === 'ping' ? 'pong' : 'Disabled');
    }
    if (
      event === 'repository' &&
      payload.action === 'privatized' &&
      !repositoryName(payload.repository)
    ) {
      return respond(400, 'Invalid repository');
    }

    const objectId = env.DELIVERIES.idFromName(deliveryId);
    const delivery = env.DELIVERIES.get(objectId);
    const headers = new Headers({
      'x-github-event': event,
      'x-github-delivery': deliveryId,
      'content-type': 'application/json',
    });
    const outbound = nativeEvents.has(event) ? body : JSON.stringify(discordCard(event, payload));
    const result = await delivery.fetch(
      new Request('https://internal/', { method: 'POST', headers, body: outbound }),
    );
    return event === 'ping' && result.ok ? respond(200, 'pong') : result;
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

    // Exercise real deduplication in Preview without giving it a Discord credential.
    if (this.env.PREVIEW_SINK === 'true') {
      await this.rememberDelivery();
      return respond(200, 'Simulated');
    }

    const event = request.headers.get('x-github-event')!;
    const body = await request.arrayBuffer();
    const url = discordWebhookUrl(this.env.DISCORD_WEBHOOK_URL ?? '');
    if (!url) return respond(500, 'Invalid Discord URL');

    const headers = new Headers({ 'content-type': 'application/json' });
    if (nativeEvents.has(event)) {
      url.pathname += '/github';
      headers.set('x-github-event', event);
      headers.set('x-github-delivery', request.headers.get('x-github-delivery')!);
    }
    url.searchParams.set('wait', 'true');

    try {
      const response = await fetch(url.toString(), {
        method: 'POST',
        headers,
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(DISCORD_TIMEOUT_MS),
      });
      if (!response.ok) {
        return respond(502, `Discord rejected delivery (${response.status})`);
      }

      await this.rememberDelivery();
      return respond(200, 'Delivered');
    } catch {
      return respond(502, 'Discord delivery failed');
    }
  }

  private async rememberDelivery(): Promise<void> {
    await this.state.storage.setAlarm(Date.now() + DELIVERY_RETENTION_MS);
    await this.state.storage.put('sent', true);
  }

  async alarm(): Promise<void> {
    await this.state.storage.deleteAll();
  }
}
