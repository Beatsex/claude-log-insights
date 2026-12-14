---
name: skill-usage
description: Build a local HTML dashboard of which skills, slash commands and subagents the user actually uses, per day and project, with session tokens, and list installed plugins and skills that were never called. Use when the user asks which skills, plugins or subagents they use or never use, wants a skill or plugin usage dashboard or statistics, or wants to know which plugins to uninstall.
---

# Skill usage

1. Run the script that ships with this skill (it sits next to this file, in this skill's base directory):

   ```
   node "<this skill's base directory>/skill-usage.mjs"
   ```

   It reads only the local logs in `~/.claude/projects` (or `$CLAUDE_CONFIG_DIR/projects`), sends nothing anywhere, and writes `~/.claude/insights/skill-usage.html`. Pass a path as the first argument to write it elsewhere.

2. Give the user the path, and summarize in a few lines: the most used skills, and the installed plugins or skills that were never called (candidates to uninstall, since their descriptions take up context in every session).

"Session tokens" are all tokens of the sessions a skill ran in, not the tokens the skill itself caused. Plugins that only act through hooks show up as never called.
