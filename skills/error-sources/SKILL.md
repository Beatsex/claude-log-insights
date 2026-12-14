---
name: error-sources
description: Analyze all past Claude Code chats for failed tool calls and API errors, group them by cause (missing files, shell syntax, blocked actions, browser and Claude in Chrome failures...), write a local HTML report and suggest concrete fixes. Use when the user asks why their tool calls fail, why Claude keeps failing or making the same mistakes, what goes wrong across their sessions, wants an error report, error sources or "Fehlerquellen", or asks how to reduce failed tool calls, even when no error is in the current conversation.
---

# Error sources

1. Run the script that ships with this skill (it sits next to this file, in this skill's base directory):

   ```
   node "<this skill's base directory>/error-sources.mjs"
   ```

   It reads only the local logs in `~/.claude/projects` (or `$CLAUDE_CONFIG_DIR/projects`), sends nothing anywhere, and writes:
   - `~/.claude/insights/error-sources.html`: the report for the user.
   - `~/.claude/insights/error-sources.json`: a compact summary for you.

   Pass a path as the first argument to write the report elsewhere.

2. Give the user the path to the HTML report.

3. Read the JSON summary and propose fixes for the 3 to 5 causes with the most failed calls. Skip causes marked `notAFault` (the user's own refusals and interruptions), except when auto mode checks are frequent: then suggest allow rules for the harmless actions behind them. Make every fix concrete, tied to the examples in the summary:
   - a line for the user's `CLAUDE.md` (for example "This machine has no `python` on PATH; use `py`"),
   - an allow rule for `settings.json`,
   - a program to install, or disk space to free,
   - a change in how Claude should use a tool (for example reading a GitHub page with `gh` instead of the browser).

   Say how many failed calls each fix would likely remove. Do not apply any fix without the user's yes.

The report quotes error messages from the logs, which can contain paths, commands and page text. Tell the user to check it before sharing it.
