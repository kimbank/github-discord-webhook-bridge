interface Env {
  GITHUB_WEBHOOK_SECRET: string;
  DISCORD_WEBHOOK_URL: string;
  DELIVERIES: DurableObjectNamespace;
}
const supported = new Set(['push', 'watch', 'check_suite', 'check_run', 'commit_comment', 'create', 'delete', 'fork', 'issue_comment', 'issues', 'pull_request', 'pull_request_review', 'pull_request_review_comment', 'release', 'member', 'public', 'discussion', 'discussion_comment']);
const reply = (status: number, message: string) => new Response(message, {status});

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method !== 'POST') return reply(405, 'Method not allowed');
    if (!env.GITHUB_WEBHOOK_SECRET || !env.DISCORD_WEBHOOK_URL) return reply(500, 'Missing configuration');
    const signature = request.headers.get('x-hub-signature-256') || '';
    if (!/^sha256=[a-f0-9]{64}$/.test(signature)) return reply(401, 'Invalid signature');
    const body = await request.arrayBuffer();
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.GITHUB_WEBHOOK_SECRET), {name:'HMAC', hash:'SHA-256'}, false, ['verify']);
    const mac = new Uint8Array(signature.slice(7).match(/../g)!.map(x => parseInt(x, 16)));
    if (!await crypto.subtle.verify('HMAC', key, mac, body)) return reply(401, 'Invalid signature');
    const event = request.headers.get('x-github-event');
    const delivery = request.headers.get('x-github-delivery');
    if (!event || !delivery || !/^[a-zA-Z0-9-]{1,128}$/.test(delivery)) return reply(400, 'Missing or invalid event or delivery');
    if (event === 'ping') return reply(200, 'pong');
    let payload: {action?: unknown; repository?: {full_name?: unknown}};
    try { payload = JSON.parse(new TextDecoder('utf-8', {fatal:true, ignoreBOM:false}).decode(body)); } catch { return reply(400, 'Invalid JSON'); }
    if (!payload || typeof payload !== 'object') return reply(400, 'Invalid JSON');
    if (event === 'repository' && payload.action === 'privatized') {
      if (typeof payload.repository?.full_name !== 'string' || payload.repository.full_name.length > 200) return reply(400, 'Invalid repository');
    } else if (!supported.has(event)) return reply(200, 'Ignored');
    const stub = env.DELIVERIES.get(env.DELIVERIES.idFromName(delivery));
    const headers = new Headers({'x-github-event':event, 'x-github-delivery':delivery, 'content-type':'application/json'});
    return stub.fetch(new Request('https://internal/', {method:'POST', headers, body}));
  }
};

export class Delivery {
  private state: DurableObjectState;
  private env: Env;
  private queue: Promise<void> = Promise.resolve();
  constructor(state: DurableObjectState, env: Env) { this.state = state; this.env = env; }
  async fetch(request: Request): Promise<Response> {
    const previous = this.queue;
    let release!: () => void;
    this.queue = new Promise<void>(resolve => { release = resolve; });
    await previous;
    try { return await this.deliver(request); } finally { release(); }
  }
  private async deliver(request: Request): Promise<Response> {
    if (await this.state.storage.get('sent')) return reply(200, 'Duplicate');
    const event = request.headers.get('x-github-event')!;
    const body = await request.arrayBuffer();
    let url: URL;
    try {
      url = new URL(this.env.DISCORD_WEBHOOK_URL);
      if (url.protocol !== 'https:' || url.hostname !== 'discord.com' || !/^\/api\/webhooks\/\d+\/[\w.-]+$/.test(url.pathname) || url.search || url.hash || url.username || url.password || url.port) throw Error();
    } catch { return reply(500, 'Invalid Discord URL'); }
    let content: BodyInit = body;
    const headers = new Headers({'content-type':'application/json'});
    if (event === 'repository') {
      const payload = JSON.parse(new TextDecoder().decode(body));
      const name = payload.repository.full_name.replace(/[\\`*_~|>\[\]()]/g, '\\$&').replace(/[\r\n]/g, ' ');
      content = JSON.stringify({content:`Repository \`${name.replace(/`/g, '')}\` was made private.`, allowed_mentions:{parse:[]}});
    } else {
      url.pathname += '/github';
      headers.set('x-github-event', event);
      headers.set('x-github-delivery', request.headers.get('x-github-delivery')!);
    }
    url.searchParams.set('wait', 'true');
    try {
      const response = await fetch(url.toString(), {method:'POST', headers, body:content, redirect:'error', signal:AbortSignal.timeout(8000)});
      if (!response.ok) return reply(502, `Discord rejected delivery (${response.status})`);
      await this.state.storage.setAlarm(Date.now() + 7 * 24 * 60 * 60 * 1000);
      await this.state.storage.put('sent', true);
      return reply(200, 'Delivered');
    } catch { return reply(502, 'Discord delivery failed'); }
  }
  async alarm(): Promise<void> { await this.state.storage.deleteAll(); }
}
