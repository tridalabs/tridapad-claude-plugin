# TridaPad plugin for Claude Code

Build TridaPad dashboards, charts and alerts, and answer questions about your data, by asking Claude Code in plain language.

The plugin connects Claude Code to your TridaPad MCP server and adds five skills:

| Skill | Use it to |
|---|---|
| `build-dashboard` | Build a dashboard, chart, counter or table |
| `answer-data-question` | Get an answer from your data, or write, fix and save a SQL query |
| `explore-data` | See what data you have and find trends or anomalies |
| `change-dashboard` | Change, fix, rearrange, share or copy something already built |
| `set-up-alert` | Get notified when a value crosses a threshold |

Claude picks the right skill from your request. You can also run one directly, e.g. `/tridapad:build-dashboard sales by region for the last quarter`.

**Everything Claude creates shows up on a dashboard.** You don't need to ask for one: every query Claude saves gets a chart or table on a published dashboard (the one it already made for that topic, or a new one), and Claude gives you the link. TridaPad saves new queries and dashboards as drafts, which don't appear in its lists, so Claude also publishes them.

## What you need

- Claude Code, signed in with your Claude account
- The address of your TridaPad MCP server (ends in `/mcp`)
- Your TridaPad API key (TridaPad: your profile page)

Claude acts in TridaPad with your API key, so it can see and change only what you can.

## Install

In Claude Code:

```text
/plugin marketplace add tridalabs/tridapad-claude-plugin
/plugin install tridapad@tridalabs
```

When asked, enter the MCP server address and your API key. The key is stored in your system's credential store. To change them later: `/plugin configure tridapad`.

If you installed from the terminal with `claude plugin install`, Claude Code doesn't ask for these: run `/plugin configure tridapad` in a session.

If you previously added TridaPad with `claude mcp add`, remove that entry (`claude mcp remove tridapad`) so Claude doesn't see the same tools twice.

## Check it works

1. Run `/mcp` and check that the TridaPad server is connected.
2. Ask: "What data sources do I have in TridaPad?"

## Usage and cost

Claude's work is billed to the Claude account Claude Code is signed in with: on a Pro, Max or Team plan it counts toward the plan's usage limits; run `/usage` to see what's left. If `ANTHROPIC_API_KEY` is set in your terminal, Claude Code uses that key instead and bills it.

The skills keep usage down: they search the schema instead of reading all of it, keep query results small, and build a whole dashboard in one call.
