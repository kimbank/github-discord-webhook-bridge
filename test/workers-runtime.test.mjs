import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';

test('Workers runtime sends a privatized notification and deduplicates delivery', async () => {
  const config = JSON.parse(await readFile('wrangler.jsonc', 'utf8'));
  const bundle = await build({
    entryPoints: ['src/index.ts'],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    write: false,
  });
  const requests = [];
  let discordStatus = 200;
  const worker = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: bundle.outputFiles[0].text,
      compatibilityDate: config.compatibility_date,
      compatibilityFlags: config.compatibility_flags ?? [],
      durableObjects: {
        DELIVERIES: { className: 'Delivery', useSQLite: true },
      },
      bindings: {
        DISABLED_EVENTS: config.vars.DISABLED_EVENTS,
        GITHUB_WEBHOOK_SECRET: 'test-secret',
        DISCORD_WEBHOOK_URL: 'https://discord.com/api/webhooks/123/test-token',
      },
      outboundService: async (request) => {
        requests.push({
          url: request.url,
          body: await request.text(),
          event: request.headers.get('x-github-event'),
        });
        return new Response('{}', {
          status: discordStatus,
          headers: discordStatus === 302 ? { location: 'https://other.example/' } : {},
        });
      },
    }),
  );

  try {
    const body = JSON.stringify({
      action: 'privatized',
      repository: { full_name: 'example/repo' },
    });
    const send = (
      eventBody = body,
      event = 'repository',
      delivery = 'runtime-test-1',
    ) => {
      const signature = createHmac('sha256', 'test-secret')
        .update(eventBody)
        .digest('hex');
      return worker.dispatchFetch('https://bridge.test/', {
        method: 'POST',
        headers: {
          'x-github-event': event,
          'x-github-delivery': delivery,
          'x-hub-signature-256': `sha256=${signature}`,
        },
        body: eventBody,
      });
    };

    const first = await send();
    assert.equal(first.status, 200, await first.text());
    assert.equal(requests.length, 1);
    const privateMessage = JSON.parse(requests[0].body);
    assert.equal(
      privateMessage.embeds[0].title,
      '[repo] Repository made private',
    );
    assert.deepEqual(privateMessage.allowed_mentions, { parse: [] });
    const duplicate = await send();
    assert.equal(await duplicate.text(), 'Duplicate');
    assert.equal(requests.length, 1);

    const rawPush = '{ "sender": "test" }\n';
    const push = await send(rawPush, 'push', 'runtime-push-1');
    assert.equal(push.status, 200);
    assert.match(requests[1].url, /\/github\?wait=true$/);
    assert.equal(requests[1].body, rawPush);
    assert.equal(requests[1].event, 'push');

    discordStatus = 429;
    const failed = await send(rawPush, 'push', 'runtime-push-2');
    assert.equal(failed.status, 502);
    assert.match(await failed.text(), /Discord rejected delivery \(429\)/);
    discordStatus = 200;
    const retry = await send(rawPush, 'push', 'runtime-push-2');
    assert.equal(retry.status, 200);

    discordStatus = 302;
    const beforeRedirect = requests.length;
    const redirected = await send(rawPush, 'push', 'runtime-redirect-1');
    assert.equal(redirected.status, 502);
    assert.equal(requests.length, beforeRedirect + 1);

    discordStatus = 200;
    const beforeAdvisories = requests.length;
    const published = await send('{"action":"published"}', 'security_advisory', 'global-published');
    assert.equal(published.status, 200);
    assert.equal(await published.text(), 'Disabled');
    assert.equal(requests.length, beforeAdvisories);
    for (const [event, action] of [
      ['security_advisory', 'updated'],
      ['repository_advisory', 'published'],
      ['dependabot_alert', 'created'],
    ]) {
      const response = await send(JSON.stringify({ action }), event, randomUUID());
      assert.equal(await response.text(), 'Delivered', `${event}/${action}`);
    }
    assert.equal(requests.length, beforeAdvisories + 3);
  } finally {
    await worker.dispose();
  }
});
