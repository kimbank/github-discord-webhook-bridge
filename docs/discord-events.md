# Which GitHub events become Discord cards?

The bridge enables every event in the inventory by default. The first group goes to Discord's GitHub renderer unchanged; the second gets a bridge-authored card. Set `DISABLED_EVENTS` to opt out of either kind, by event name or `event/action`. This controls notifications, **not** GitHub App subscriptions.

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

### Bridge cards — all enabled, including ping

| Topic | Event names |
|---|---|
| Repository lifecycle | `repository`, `repository_import` |
| Related or control signals | `ping`, `star`, `meta` |
| Automation and deployments | `workflow_run`, `workflow_job`, `workflow_dispatch`, `status`, `merge_group`, `page_build`, `deployment`, `deployment_status`, `deployment_review`, `deployment_protection_rule` |
| Issues, reviews and wiki | `issue_dependencies`, `issue_relates_to`, `sub_issues`, `label`, `milestone`, `pull_request_review_thread`, `gollum` |
| Project planning | `project`, `project_card`, `project_column`, `projects_v2`, `projects_v2_item`, `projects_v2_status_update` |
| Packages | `package`, `registry_package` |
| Policies and metadata | `branch_protection_configuration`, `branch_protection_rule`, `repository_ruleset`, `custom_property`, `custom_property_values` |
| Security signals | `code_scanning_alert`, `dependabot_alert`, `repository_advisory`, `repository_vulnerability_alert`, `secret_scanning_alert`, `secret_scanning_alert_location`, `secret_scanning_scan`, `security_advisory`, `security_and_analysis` |
| Accounts, installation and access | `deploy_key`, `github_app_authorization`, `installation`, `installation_repositories`, `installation_target`, `marketplace_purchase`, `membership`, `org_block`, `organization`, `personal_access_token_request`, `sponsorship`, `team`, `team_add` |
| Caller-defined events | `repository_dispatch` |

## Card contents and filtering

Use the **regular** Discord webhook, **without** `/github`. Send one embed with `allowed_mentions: { parse: [] }`. Discord accepts embeds, author rows, title links and color values on this endpoint; the bridge supplies the meaning and layout.[1][3]

| Card element | Value and reason |
|---|---|
| Webhook identity | Per-message display name `GitHub` and a fixed GitHub Mark, with `Webhook bridge · <event>` in the footer. This does not modify the channel webhook or register an official GitHub application. |
| Author row | A separate GitHub Mark beside a valid `sender.login`, linked to the corresponding GitHub profile. Omit the row if the actor is missing or invalid. Never load an image from an event-supplied URL. |
| Title | `[repo] Repository made private`, linked to the repository on GitHub. This mirrors the short native title; it does **not** fabricate a branch or a commit. |
| Detail | `Visibility changed to **private**.` State the result; do not assert a previous visibility the payload does not establish. |
| Accent | Start with blue-violet `#7188E0`, sampled from Discord's published example. It is a design choice, not an official color token.[4] |
| Privacy | For ordinary bridge cards, show the event label and a recognized action when present, with optional repository and actor. No arbitrary actions, hook URLs, keys, alert details, or dispatch payloads are copied. The event occurrence, repo and actor may still be sensitive: restrict channel access. Native payloads are not redacted. |

To reduce overlap without losing all activity, mute `star/created` while keeping native `watch`, `repository/publicized` while keeping native `public`, or `workflow_job` while keeping `check_suite`. These are examples, **not defaults**. Unknown event names stay silent; unknown actions of a known custom event still produce an event-only summary. Identical successful delivery IDs are deduplicated; related events with different IDs are not.

## Sources

[1] https://docs.discord.com/developers/resources/webhook — Discord — Webhook Resource
[2] https://docs.github.com/en/webhooks/webhook-events-and-payloads — GitHub — Webhook events and payloads
[3] https://docs.discord.com/developers/resources/message — Discord — Message Resource
[4] https://support.discord.com/hc/en-us/articles/228383668-Intro-to-Webhooks — Discord — native GitHub push example
