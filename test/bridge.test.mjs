import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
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
            signature ??
            'sha256=' +
              createHmac('sha256', 'secret').update(body).digest('hex'),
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
    assert.equal(
      (await h.send('push', '{}', 'one', 'sha256=' + '0'.repeat(64))).status,
      401,
    );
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
test('privatized event sends ordinary message without mentions', async () => {
  const h = harness();
  try {
    assert.equal(
      (
        await h.send(
          'repository',
          JSON.stringify({
            action: 'privatized',
            repository: { full_name: 'owner/repo' },
          }),
        )
      ).status,
      200,
    );
    assert.doesNotMatch(h.calls[0].url, /\/github/);
    const message = JSON.parse(h.calls[0].body);
    assert.match(message.content, /owner\/repo/);
    assert.deepEqual(message.allowed_mentions, { parse: [] });
  } finally {
    h.restore();
  }
});
test('duplicate and concurrent deliveries send only once', async () => {
  const h = harness();
  try {
    const results = await Promise.all([
      h.send('push', '{}'),
      h.send('push', '{}'),
    ]);
    assert.deepEqual(await Promise.all(results.map((r) => r.text())), [
      'Delivered',
      'Duplicate',
    ]);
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
test('ping and unsupported events are ignored after verification', async () => {
  const h = harness();
  try {
    assert.equal(await (await h.send('ping', '{}')).text(), 'pong');
    assert.equal(
      await (await h.send('repository', '{"action":"created"}')).text(),
      'Ignored',
    );
    assert.equal(h.calls.length, 0);
  } finally {
    h.restore();
  }
});
test('rejects malformed JSON and malformed privatized payloads', async () => {
  const h = harness();
  try {
    assert.equal((await h.send('push', '{')).status, 400);
    assert.equal(
      (await h.send('repository', '{"action":"privatized"}')).status,
      400,
    );
    assert.equal(h.calls.length, 0);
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
