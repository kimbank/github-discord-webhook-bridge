# Which GitHub events become Discord cards?

**Decision proposal, not deployed behavior.** Leave Discord in charge of its existing GitHub cards. Add a bridge-authored rich embed only for a named event **and action** with a useful, safe summary. Start with `repository/privatized`; do not invent a native-looking card for every unknown payload. The current bridge sends a plain-text privatization notice.

## What a native card looks like

Discord's published **push example** shows a narrow blue-violet accent bar, an author row with an avatar, a linked `[repository:branch] 1 new commit` title, and a short detail line (linked short SHA, commit subject, author). The label above the card belongs to the webhook, not the person who performed the action. This is one published example, not a specification for every event, client theme, or current accent color.[4]

**Local comparison with synthetic data:** posting a `push` sample to `/github?wait=true` returned **204 with no message ID**. That confirms an HTTP acknowledgement, not the current contents of the channel. The custom preview used the ordinary webhook with `wait=true`; it returned **200** and its ID could be read back. The stored message had one `rich` embed, a linked actor, a linked title, a color, an empty top-level `content`, and no mentions. No GitHub repository was changed. This was a Discord formatting test, **not** an end-to-end test of GitHub App delivery.

## Event inventory

Snapshot: 2026-12-05. Take the **event names** on GitHub's webhook reference page (not Actions-only triggers or individual `action` values), and compare them with the explicit list for Discord's **Execute GitHub-Compatible Webhook**. Result: **76 reference entries = 18 native + 58 not listed**. GitHub's catalog spans multiple webhook scopes; inclusion here does not mean a personal GitHub App can subscribe to every event. Check the event's *Availability* and permissions before enabling it. Native support below is at the event-name level, not a promise that every action produces a visible message.[1][2]

### Native — forward original bytes to `/github`

| Topic | Event names |
|---|---|
| Git and releases | `push`, `create`, `delete`, `commit_comment`, `release` |
| Issues and discussions | `issues`, `issue_comment`, `discussion`, `discussion_comment` |
| Pull requests | `pull_request`, `pull_request_review`, `pull_request_review_comment` |
| Checks | `check_run`, `check_suite` |
| Repository activity | `fork`, `member`, `public`, `watch` |

### Not on Discord's list — proposed policy, not automatic subscriptions

| Topic | Event names | Treatment |
|---|---|---|
| Repository lifecycle | `repository`, `repository_import` | Render **only** `repository/privatized` initially. Consider `archived`, `unarchived`, `renamed` separately. Leave `repository/publicized` alone when `public` already covers it. |
| Related or control signals | `ping`, `star`, `meta` | Signed `ping`: answer `pong`, no card. `watch/started` already covers a star being added; do not duplicate it with `star/created`. Do not publish hook configuration details. |
| Automation and deployments | `workflow_run`, `workflow_job`, `workflow_dispatch`, `status`, `merge_group`, `page_build`, `deployment`, `deployment_status`, `deployment_review`, `deployment_protection_rule` | Optional later: a terminal deployment outcome or failed workflow, with a run link. Choose either that workflow notification or the related native check notification; the two have different delivery IDs. Do not post every job transition. |
| Issues, reviews and wiki | `issue_dependencies`, `issue_relates_to`, `sub_issues`, `label`, `milestone`, `pull_request_review_thread`, `gollum` | Opt in by action. A useful review card, for example, says which PR thread was resolved and links to it; it need not repeat the comment text. |
| Project planning | `project`, `project_card`, `project_column`, `projects_v2`, `projects_v2_item`, `projects_v2_status_update` | Ignore by default; project contents may be private. |
| Packages | `package`, `registry_package` | Opt in to published releases only if they add information beyond a native `release` card. |
| Policies and metadata | `branch_protection_configuration`, `branch_protection_rule`, `repository_ruleset`, `custom_property`, `custom_property_values` | Ignore by default. If explicitly enabled, summarize the kind of policy change, not its full configuration. |
| Security signals | `code_scanning_alert`, `dependabot_alert`, `repository_advisory`, `repository_vulnerability_alert`, `secret_scanning_alert`, `secret_scanning_alert_location`, `secret_scanning_scan`, `security_advisory`, `security_and_analysis` | No general-channel fallback. Separate restricted destination and explicit opt-in before considering even a count or link; never send secret values, findings, or locations. |
| Accounts, installation and access | `deploy_key`, `github_app_authorization`, `installation`, `installation_repositories`, `installation_target`, `marketplace_purchase`, `membership`, `org_block`, `organization`, `personal_access_token_request`, `sponsorship`, `team`, `team_add` | Ignore by default. These are administrative, potentially sensitive or outside the App's installation scope. |
| Caller-defined events | `repository_dispatch` | Ignore unless a specific event type and safe schema have been agreed. Never echo `client_payload`. |

## Proposed first card: repository made private

Use the **regular** Discord webhook, **without** `/github`. Send one embed with `allowed_mentions: { parse: [] }`. Discord accepts embeds, author rows, title links and color values on this endpoint; the bridge supplies the meaning and layout.[1][3]

| Card element | Value and reason |
|---|---|
| Webhook identity | Keep the configured bridge name and avatar. Do not impersonate GitHub or the actor. |
| Author row | `sender.login`; link to the corresponding GitHub profile, or omit the row if absent. A GitHub avatar can be added when its origin is validated. |
| Title | `[repo] Repository made private`, linked to the repository on GitHub. This mirrors the short native title; it does **not** fabricate a branch or a commit. |
| Detail | `Visibility changed to **private**.` State the result; do not assert a previous visibility the payload does not establish. |
| Accent | Start with blue-violet `#7188E0`, sampled from Discord's published example. It is a design choice, not an official color token.[4] |
| Privacy and failure | Use only a validated owner/repo and actor, build canonical HTTPS GitHub links, omit untrusted optional fields, and bound text. Never paste raw payloads. The repo name is still disclosed: use a restricted channel or a redacted title with no link for broader audiences. Keep existing signature, deduplication and failure handling. |

Acceptance for an implementation: input `repository/privatized` produces one card, native events still use `/github` unchanged, unknown actions produce no card, and an identical successful delivery ID does not generate a second message. Include missing actor, unsafe link/text, and size-limit cases in tests. A new renderer is a deliberate opt-in; this inventory alone is not a reason to broaden GitHub App permissions.

## Sources

[1] https://docs.discord.com/developers/resources/webhook — Discord — Webhook Resource
[2] https://docs.github.com/en/webhooks/webhook-events-and-payloads — GitHub — Webhook events and payloads
[3] https://docs.discord.com/developers/resources/message — Discord — Message Resource
[4] https://support.discord.com/hc/en-us/articles/228383668-Intro-to-Webhooks — Discord — native GitHub push example
