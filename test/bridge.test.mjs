import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import worker, { Delivery } from '../src/index.ts';

function harness() {
  const objects = new Map(),
    calls = [];
  let status = 200,
    failure = false;
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), ...options });
    if (failure) throw Error('network');
    return new Response('', { status });
  };
  const env = {
    GITHUB_WEBHOOK_SECRET: 'secret',
    DISCORD_WEBHOOK_URL: 'https://discord.com/api/webhooks/123/token',
    DELIVERIES: {
      idFromName: (name) => name,
      get(id) {
        if (!objects.has(id)) {
          const data = new Map();
          const storage = {
            get: async (k) => data.get(k),
            put: async (k, v) => data.set(k, v),
            setAlarm: async () => {},
            deleteAll: async () => data.clear(),
          };
          objects.set(id, new Delivery({ storage }, env));
        }
        return objects.get(id);
      },
    },
  };
  const send = (event, body, id = 'delivery-1', signature) =>
    worker.fetch(
      new Request('https://worker.test/', {
        method: 'POST',
        headers: {
          'x-github-event': event,
          'x-github-delivery': id,
          'x-hub-signature-256':
            signature ?? 'sha256=' + createHmac('sha256', 'secret').update(body).digest('hex'),
        },
        body,
      }),
      env,
    );
  return {
    send,
    calls,
    env,
    setStatus: (n) => (status = n),
    fail: (b) => (failure = b),
    restore: () => (globalThis.fetch = original),
  };
}
test('rejects bad signatures without forwarding', async () => {
  const h = harness();
  try {
    assert.equal((await h.send('push', '{}', 'one', 'sha256=' + '0'.repeat(64))).status, 401);
    assert.equal(h.calls.length, 0);
  } finally {
    h.restore();
  }
});
test('forwards exact raw body and GitHub event for supported events', async () => {
  const h = harness();
  try {
    const body = '{ "test": "한글" }\n';
    assert.equal((await h.send('push', body)).status, 200);
    assert.match(h.calls[0].url, /\/github\?wait=true$/);
    assert.equal(new TextDecoder().decode(h.calls[0].body), body);
    assert.equal(h.calls[0].headers.get('x-github-event'), 'push');
  } finally {
    h.restore();
  }
});
test('forwards every Discord documented event', async () => {
  const h = harness();
  try {
    for (const event of [
      'member',
      'public',
      'discussion',
      'discussion_comment',
      'watch',
      'check_suite',
    ])
      assert.equal(
        await (await h.send(event, '{}', event.replaceAll('_', '-'))).text(),
        'Delivered',
        event,
      );
  } finally {
    h.restore();
  }
});
test('privatization card has a webhook avatar and an icon beside the actor', async () => {
  const h = harness();
  try {
    assert.equal(
      (
        await h.send(
          'repository',
          JSON.stringify({
            action: 'privatized',
            repository: { full_name: 'owner/repo' },
            sender: { login: 'local-preview', avatar_url: 'https://example.invalid/avatar' },
          }),
        )
      ).status,
      200,
    );
    assert.doesNotMatch(h.calls[0].url, /\/github/);
    const message = JSON.parse(new TextDecoder().decode(h.calls[0].body));
    const [card] = message.embeds;
    assert.equal(message.username, 'GitHub');
    assert.equal(
      message.avatar_url,
      'https://github.githubassets.com/images/modules/logos_page/GitHub-Mark.png',
    );
    assert.deepEqual(card.author, {
      name: 'local-preview',
      url: 'https://github.com/local-preview',
      icon_url: message.avatar_url,
    });
    assert.equal(card.title, '[repo] Repository made private');
    assert.equal(card.url, 'https://github.com/owner/repo');
    assert.match(card.footer.text, /bridge/i);
    assert.deepEqual(message.allowed_mentions, { parse: [] });
  } finally {
    h.restore();
  }
});
test('duplicate and concurrent deliveries send only once', async () => {
  const h = harness();
  try {
    const results = await Promise.all([h.send('push', '{}'), h.send('push', '{}')]);
    const outcomes = await Promise.all(results.map((r) => r.text()));
    assert.deepEqual(outcomes.sort(), ['Delivered', 'Duplicate']);
    assert.equal(h.calls.length, 1);
  } finally {
    h.restore();
  }
});
test('Discord failures return failure and allow redelivery', async () => {
  const h = harness();
  try {
    h.setStatus(429);
    assert.equal((await h.send('push', '{}')).status, 502);
    h.setStatus(500);
    assert.equal((await h.send('push', '{}')).status, 502);
    h.fail(true);
    assert.equal((await h.send('push', '{}')).status, 502);
    h.fail(false);
    h.setStatus(200);
    assert.equal((await h.send('push', '{}')).status, 200);
    assert.equal(h.calls.length, 4);
  } finally {
    h.restore();
  }
});
test('preview sink verifies signatures and deduplicates without any Discord destination', async () => {
  const h = harness();
  try {
    h.env.PREVIEW_SINK = 'true';
    delete h.env.DISCORD_WEBHOOK_URL;
    assert.equal((await h.send('push', '{}', 'preview', 'bad')).status, 401);
    assert.equal(await (await h.send('push', '{}', 'preview')).text(), 'Simulated');
    assert.equal(await (await h.send('push', '{}', 'preview')).text(), 'Duplicate');
    h.env.DISCORD_WEBHOOK_URL = 'https://discord.com/api/webhooks/123/token';
    assert.equal((await h.send('push', '{}', 'misconfigured')).status, 500);
    assert.equal(h.calls.length, 0);
  } finally {
    h.restore();
  }
});
test('every documented event is enabled and uses its documented endpoint', async () => {
  const inventory = readFileSync(new URL('../docs/discord-events.md', import.meta.url), 'utf8');
  function catalogSection(heading) {
    const table = inventory.split(heading)[1].split('\n#')[0];
    return table
      .split('\n')
      .filter((line) => line.startsWith('|'))
      .flatMap((line) => [...line.split('|')[2].matchAll(/`(\w+)`/g)].map((match) => match[1]));
  }
  const native = new Set(catalogSection('### Native —'));
  const cards = catalogSection('### Bridge cards —');
  assert.equal(native.size, 18);
  assert.equal(cards.length, 58);
  const events = [...native, ...cards];
  assert.equal(new Set(events).size, 76);
  const h = harness();
  try {
    for (const [i, event] of events.entries()) {
      const body = JSON.stringify({ action: 'created', unexpected: 'DO-NOT-SEND' });
      const response = await h.send(event, body, `sample-${i}`);
      assert.equal(await response.text(), event === 'ping' ? 'pong' : 'Delivered', event);
      assert.equal(h.calls.length, i + 1, event);
      const outbound = h.calls[i];
      if (native.has(event)) {
        assert.match(outbound.url, /\/github\?wait=true$/);
        assert.equal(new TextDecoder().decode(outbound.body), body);
      } else {
        assert.doesNotMatch(outbound.url, /\/github\?/);
        const encoded = new TextDecoder().decode(outbound.body);
        const card = JSON.parse(encoded).embeds[0];
        assert.ok(card.title, event);
        assert.ok(card.footer.text.includes(event), event);
        assert.ok(!encoded.includes('DO-NOT-SEND'), event);
      }
    }
    assert.equal(await (await h.send('unrecognized', '{}')).text(), 'Ignored');
    assert.equal(h.calls.length, 76);
    for (const event of events) {
      h.env.DISABLED_EVENTS = event;
      assert.equal(
        await (await h.send(event, '{}')).text(),
        event === 'ping' ? 'pong' : 'Disabled',
        event,
      );
    }
    assert.equal(h.calls.length, 76);
  } finally {
    h.restore();
  }
});
test('rejects malformed JSON and malformed privatized payloads', async () => {
  const h = harness();
  try {
    assert.equal((await h.send('push', '{')).status, 400);
    assert.equal((await h.send('repository', '{"action":"privatized"}')).status, 400);
    assert.equal(h.calls.length, 0);
  } finally {
    h.restore();
  }
});
test('mute and re-enable whole events or individual actions before delivery', async () => {
  const h = harness();
  try {
    h.env.DISABLED_EVENTS = ' workflow_job, push, repository/archived, issues/edited, ping ';
    const send = async (event, action, id) =>
      (await h.send(event, JSON.stringify({ action }), id)).text();
    for (const [event, action] of [
      ['workflow_job', 'queued'],
      ['push'],
      ['repository', 'archived'],
      ['issues', 'edited'],
    ]) {
      assert.equal(await send(event, action), 'Disabled', event);
    }
    assert.equal(await send('ping'), 'pong');
    assert.equal(h.calls.length, 0);
    assert.equal(await send('repository', 'unarchived', 'kept'), 'Delivered');
    h.env.DISABLED_EVENTS = '';
    assert.equal(await send('push', undefined, 'delivery-1'), 'Delivered');
    assert.equal(h.calls.length, 2);
  } finally {
    h.restore();
  }
});
test('security and dispatch cards do not forward secrets, arbitrary actions or external links', async () => {
  const h = harness();
  try {
    const payload = {
      action: 'DO-NOT-SEND',
      sender: { login: '@everyone', avatar_url: 'https://example.invalid/track' },
      repository: { full_name: 'owner/..', html_url: 'https://example.invalid/redirect' },
      client_payload: { text: 'DO-NOT-SEND' },
      alert: { secret: 'DO-NOT-SEND', location: 'private/file' },
    };
    for (const event of ['secret_scanning_alert', 'repository_dispatch']) {
      await h.send(event, JSON.stringify(payload), event.replaceAll('_', '-'));
      const text = new TextDecoder().decode(h.calls.at(-1).body);
      assert.doesNotMatch(text, /DO-NOT-SEND|example\.invalid|private\/file|@everyone/);
      const [card] = JSON.parse(text).embeds;
      assert.equal(card.url, undefined);
      assert.equal(card.author, undefined);
    }
  } finally {
    h.restore();
  }
});
test('workflow and deployment cards distinguish outcomes without copying arbitrary descriptions', async () => {
  const h = harness();
  try {
    for (const [event, payload, expected] of [
      ['workflow_run', { action: 'completed', workflow_run: { conclusion: 'failure' } }, 'failure'],
      [
        'workflow_job',
        { action: 'in_progress', workflow_job: { status: 'in_progress' } },
        'in progress',
      ],
      [
        'deployment_status',
        { deployment_status: { state: 'success', description: 'hidden' } },
        'success',
      ],
      ['status', { state: 'pending', description: 'hidden' }, 'pending'],
    ]) {
      await h.send(event, JSON.stringify(payload), event.replaceAll('_', '-'));
      const body = new TextDecoder().decode(h.calls.at(-1).body);
      assert.equal(JSON.parse(body).embeds[0].description, `Status: **${expected}**`);
      assert.ok(!body.includes('hidden'));
    }
  } finally {
    h.restore();
  }
});
test('invalid Discord destination does not send a request', async () => {
  const h = harness();
  try {
    h.env.DISCORD_WEBHOOK_URL = 'https://evil.example/api/webhooks/123/token';
    assert.equal((await h.send('push', '{}')).status, 500);
    assert.equal(h.calls.length, 0);
  } finally {
    h.restore();
  }
});
