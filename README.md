# log-insights

A Claude Code plugin that turns your local Claude Code logs into two HTML reports:

- **Skill usage**: which skills, slash commands and subagents you actually use, per day and project, and which installed plugins and skills you never call.
- **Error sources**: every failed tool call and API error across all your past chats, grouped by cause (missing files, shell syntax, blocked actions, disk full, browser failures...), with a separate section for Claude in Chrome (errors per tool and per website), a ranked list of top fixes, and Claude's suggestions for your setup.

Everything runs locally with Node. Nothing is uploaded anywhere.

## Install

In Claude Code:

```
/plugin marketplace add Beatsex/claude-log-insights
/plugin install log-insights@log-insights
```

Then ask Claude, for example: "show my skill usage" or "why do my tool calls fail?".

## Run without Claude

Needs Node 18 or later.

```
node skills/skill-usage/skill-usage.mjs
node skills/error-sources/error-sources.mjs
```

Reports go to `~/.claude/insights/`; pass a file path as the first argument to write elsewhere. If you set `CLAUDE_CONFIG_DIR`, the scripts read the logs from there.

## Good to know

- Claude Code deletes old logs after a while (`cleanupPeriodDays`, 30 days by default), so the reports only cover what is still on disk.
- "Session tokens" in the skill report are all tokens of the sessions a skill ran in, not only those the skill caused.
- Errors are classified by message text. Unmatched ones land under "Other"; add a rule to `CAUSES` in `error-sources.mjs` to classify them.
- The error report quotes messages from your logs, which can contain paths, commands and page text. Check it before you share it.

## License

MIT
