# GitHub Discord webhook bridge

A TypeScript Cloudflare Worker for GitHub webhooks. After verifying the GitHub signature, it forwards Discord-native events unchanged and renders the other documented events as GitHub-style cards. Only global `security_advisory/published` notifications are muted by default. No GitHub API token is needed.

## Security and privacy

**The destination channel will see repository names and potentially other private repository data.** The `privatized` notification intentionally contains the full repository name; forwarded events may expose much more. Use a restricted Discord channel and only install the GitHub App where this disclosure is acceptable. The custom message disables mentions with `allowed_mentions.parse: []`. Discord's own `/github` rendering is outside this bridge's control; restrict Discord webhook/channel permissions and notification settings accordingly.

The Discord webhook URL is a bearer credential: anyone who knows it can post to the channel. Never commit, log, or share it. Keep it and the GitHub webhook secret in Cloudflare Worker secrets, and rotate them if exposed. Payloads are not intentionally logged; keep observability and logs appropriately restricted. GitHub signs the **body**, not the event and delivery headers. A captured valid request can therefore be replayed with changed headers; protect requests and secrets, and do not regard delivery-ID deduplication as replay protection. This service does not authenticate clients by IP.

## Setup

Prerequisites: Node.js 24+, a Cloudflare account with Workers and Durable Objects, a Discord incoming webhook, and a GitHub App with webhook enabled. Durable Objects incur Cloudflare usage/costs; consult current Cloudflare pricing. Use a separate test channel and test GitHub App first.

1. Clone, run `npm ci`, then `npm test`, `npm run typecheck`, and `npm run build`.
2. Authenticate Wrangler with Cloudflare (`npx wrangler login`). Review `wrangler.jsonc`, then deploy with `npx wrangler deploy`. Until secrets are set, requests fail closed.
3. Set secrets interactively, without putting values in shell history or files:
   - `npx wrangler secret put GITHUB_WEBHOOK_SECRET`: a long random secret also configured on the GitHub App.
   - `npx wrangler secret put DISCORD_WEBHOOK_URL`: the **base** URL `https://discord.com/api/webhooks/<id>/<token>` (no `/github`, query or trailing slash).
4. In the GitHub App, set the webhook URL to the Worker HTTPS URL, content type JSON, and the same webhook secret. Subscribe to Repository events for `privatized` and to the supported events you need (e.g. Push and Check suite), granting only the repository permissions GitHub requires. Install the App only on approved repositories. Do not run a second integration against the same Discord channel unless duplicate notifications are desired.
5. Check the signed ping and a controlled event in GitHub App recent deliveries and the intended Discord channel. Successful HTTP delivery does not guarantee Discord displayed an event it filters. Do not switch an existing production App until these checks pass.

## Production and branch previews

Use `main` for production (`npm run verify` then `npx wrangler deploy`). For the trusted `develop` branch, use `npx wrangler preview --name develop`, not a production version URL. Configure a separate `GITHUB_WEBHOOK_SECRET` on that Preview only. Do **not** give it `DISCORD_WEBHOOK_URL`. Its sink returns `Simulated` for a signed, supported event, then `Duplicate` for a repeat; it never posts to Discord. The Preview owns a separate `Delivery` namespace. A GitHub App delivering real events must point to production, not to a Preview. CI builds for pull requests need no deployment token.

## Behavior

See the [Discord event inventory](docs/discord-events.md) for the 18 native and 58 bridge-rendered event types. The bridge only receives events GitHub actually delivers; it does not change the App's permissions or subscriptions.

**Mute noisy notifications:** edit `vars.DISABLED_EVENTS` in `wrangler.jsonc`, then redeploy. The shipped filter `security_advisory/published` skips global publication notices, not `dependabot_alert` or `repository_advisory`. Append comma-separated entries such as `workflow_job` or `star/created` to mute more. Remove an entry to turn it back on; an empty string enables all events. Match names and actions exactly. Preview has its own `previews.vars.DISABLED_EVENTS` setting.

- Only POST is accepted. Missing configuration fails closed, and missing/invalid signatures return 401. The signature covers the exact incoming bytes.
- A signed `ping` sends a card by default and returns 200 `pong` on success. Muting `ping` preserves `pong` without contacting Discord. Other muted events return 200 `Disabled`; unknown event types return 200 `Ignored`. Malformed JSON or missing required event/delivery headers return 400. `repository/privatized` needs a valid `repository.full_name`.
- The following event types are forwarded as received to `/github`: `commit_comment`, `create`, `delete`, `fork`, `issue_comment`, `issues`, `member`, `public`, `pull_request`, `pull_request_review`, `pull_request_review_comment`, `push`, `release`, `watch`, `check_run`, `check_suite`, `discussion`, `discussion_comment`. Both `X-GitHub-Event` and `X-GitHub-Delivery` are forwarded; no signature or secret is sent to Discord. Discord controls supported actions and rendering.
- An individual Durable Object serializes each delivery ID and remembers a successful send for seven days. Repeating that ID during the window returns 200 without another send. Different IDs are independent. Failed Discord calls (including 429, non-2xx, network errors and timeout) return 502 and are not marked sent. GitHub does **not** automatically redeliver failed webhooks; inspect delivery history and manually redeliver or implement GitHub's documented redelivery automation. This bridge does not schedule retries or honor `Retry-After` itself.
- Exactly-once delivery is impossible across Discord and storage: if Discord accepts a request but the response is lost, the worker times out, or the state write fails, redelivery can produce duplicates. An accepted send may also fail to generate an observable notification. Seven-day deduplication is best effort, not a permanent audit trail. Discord and GitHub timeouts, platform limits, and Cloudflare availability apply.

## Development and sources

`npm test` runs Node unit tests with mocked storage, plus an integration test using the local Workers runtime and Durable Object storage with a mocked Discord HTTP boundary. It does not test live Cloudflare, GitHub, or Discord. `npm run build` is a Wrangler dry run and does not deploy.

Design informed by [krabiworld/gohook](https://github.com/krabiworld/gohook), MIT licensed, Copyright (c) 2026 Krabi. This project is independently implemented and does not copy its source code. See [Discord's webhook documentation](https://docs.discord.com/developers/resources/webhook), [GitHub signature validation](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries), [GitHub failed delivery handling](https://docs.github.com/en/webhooks/using-webhooks/handling-failed-webhook-deliveries), and [Cloudflare Durable Objects](https://developers.cloudflare.com/durable-objects/).

MIT licensed; see [LICENSE](LICENSE).
