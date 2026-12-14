// Error-source report from the Claude Code logs: where tool calls and API requests failed, and why.
// Usage: node error-sources.mjs [output.html]   (default: ~/.claude/insights/error-sources.html)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

const CLAUDE = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const OUT = path.resolve(process.argv[2] || path.join(CLAUDE, 'insights', 'error-sources.html'));

// First match wins, so specific rules come before generic ones. `own: false` = not a fault: a refusal or interruption.
const CAUSES = [
  { id: 'Rejected by you', own: false, re: /doesn't want to (take|proceed)|permission request aborted|user rejected|rejected by the user/i,
    fix: 'Not a fault: you declined the action.' },
  { id: 'Auto mode check', own: false, re: /auto mode classifier/i,
    fix: 'Add recurring, harmless actions as allow rules in settings.json.' },
  { id: 'Interrupted', own: false, re: /interrupted/i, fix: 'Usually you stopped it, or the app restarted.' },
  { id: 'Browser: chrome:// page', re: /chrome:\/\/ pages/i, fix: 'Scripts cannot run on internal Chrome pages: open a regular page first.' },
  { id: 'Blocked by Claude Code', re: /<tool_use_error>Blocked|is blocked|protected from removal|not allowed|only files this session is allowed/i,
    fix: 'A harness safety rule: take another route instead of working around it.' },
  { id: 'Disk full', re: /Disk full|disk is full|ENOSPC|No space left|nicht genügend Speicher/i, fix: 'Free up disk space (Claude Code writes temp files).' },
  { id: 'Blocked by a hook', re: /hook error|blocked by hook|PreToolUse|PostToolUse/i,
    fix: 'One of your own hooks stopped the call: adjust the hook or the way of working.' },
  { id: 'Unknown subagent', re: /Agent type .* not found/i, fix: 'The subagent does not exist in that project: check the name or define it globally.' },
  { id: 'File too large', re: /exceeds maximum allowed tokens|too large/i, fix: 'Read large files with offset/limit or search them.' },
  { id: 'File not read first', re: /has not been read yet|modified since read/i,
    fix: 'Claude must read a file before editing it; often happens after a script changed it.' },
  { id: 'Edit text not found', re: /String to replace not found|Found \d+ matches of the string/i,
    fix: 'The text to replace did not match exactly (indentation, CRLF/LF line endings).' },
  { id: 'Missing file or path', re: /does not exist|No such file|cannot find (the )?path|can't open file|ENOENT|Der Pfad .* nicht|not found in file system/i,
    fix: 'Wrong working directory or a guessed path; absolute paths help.' },
  { id: 'Missing program', re: /not installed|command not found|is not recognized|wurde nicht gefunden|nicht als Name eines Cmdlet|Cannot find module|ModuleNotFoundError/i,
    fix: 'Install the program, or note in CLAUDE.md which tools are available.' },
  { id: 'Shell syntax', re: /ParserError|Invoke-Expression|Pipeelement|unexpected token|syntax error|Unexpected EOF|is not a valid statement separator/i,
    fix: 'Bash and PowerShell syntax mixed up (&&, heredocs, quoting).' },
  { id: 'Timeout', re: /timed out|timeout/i, fix: 'Run slow commands in the background or raise the timeout.' },
  { id: 'Browser: page changed', re: /navigated to a different domain/i,
    fix: 'The page redirected during the call (login, redirect): re-read the tab state, then continue.' },
  { id: 'Browser: element not found', re: /accessibility tree|Failed to find element|no (file input|elements?)\b|not contain/i,
    fix: 'The element was not (or no longer) on the page: search more precisely or take a screenshot first.' },
  { id: 'Browser: dialog', re: /Leave site\?|blocked by a .* dialog/i, fix: 'A page dialog was in the way: close it yourself.' },
  { id: 'Browser: tab or page', re: /tab group|local file, not a web page|coordinate frame|Security check failed|No text content found|Element is not|No tab|Cannot access|detached/i,
    fix: 'Wrong tab, page still loading or wrong coordinates: read the page or take a screenshot before clicking.' },
  { id: 'Network/HTTP', re: /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|fetch failed|status code (4|5)\d\d|\b(403|404|429|500|502|503)\b|Unable to connect/i,
    fix: 'Server not reachable, or the site blocks automated access.' },
  { id: 'Wrong tool input', re: /InputValidationError|bad_input|invalid_type|Invalid arguments|must be|required property/i,
    fix: 'Wrong tool parameters: load the tool schema before calling it.' },
  { id: 'Git', re: /^Exit code 128|fatal: /m, fix: 'Git error: conflicts, missing remotes or credentials.' },
  { id: 'Command exit code', re: /^Exit code \d+/, fix: 'The command itself failed; the examples show which.' },
];
const OTHER = { id: 'Other', fix: 'Not classified: check the examples and add a rule to CAUSES in error-sources.mjs.' };

const causes = new Map(); // id -> { n, tools, projects, examples }
const toolCalls = new Map();
const toolErrors = new Map();
const patterns = new Map(); // cause|normalized message -> { n, tool, cause, text }
const api = new Map(); // API error kind -> n
const months = new Map(); // yyyy-mm -> errors
let total = 0;
const CHROME = 'mcp__claude-in-chrome__';
const chrome = { causes: new Map(), hosts: new Map(), patterns: new Map() };

const inc = (m, k, by = 1) => m.set(k, (m.get(k) ?? 0) + by);
const projectOf = (cwd = '') => path.basename(cwd.split(/[\\/]\.claude[\\/]worktrees[\\/]/)[0]) || '?';
// The same error with other paths, numbers or ids counts as one pattern.
const normalize = (t) => t.slice(0, 300)
  .replace(/[A-Za-z]:[\\/][^\s'"`)]*|\/[\w.-]+(\/[\w.@-]+)+/g, '<path>')
  .replace(/"[^"]{0,120}"|'[^']{0,120}'/g, '"…"')
  .replace(/\b[0-9a-f]{8,}\b|\d+/gi, '#').replace(/\s+/g, ' ').trim().slice(0, 140);

function jsonlFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? jsonlFiles(p) : e.name.endsWith('.jsonl') ? [p] : [];
  });
}

function addPattern(map, key, c, tool, text, host) {
  const p = map.get(key) ?? { n: 0, tool, cause: c.id, text: text.slice(0, 240), hosts: new Set() };
  p.n++;
  if (host !== undefined) p.hosts.add(host || '–');
  map.set(key, p);
}

function addError(text, tool, l, host) {
  total++;
  const c = CAUSES.find((x) => x.re.test(text)) ?? OTHER;
  const key = c.id + '|' + normalize(text);
  if (tool.startsWith(CHROME)) {
    inc(chrome.causes, c.id);
    inc(chrome.hosts, host || '(no page opened)');
    addPattern(chrome.patterns, key, c, tool, text, host);
  }
  const e = causes.get(c.id) ?? { n: 0, tools: new Map(), projects: new Map(), examples: new Map() };
  e.n++;
  inc(e.tools, tool);
  inc(e.projects, projectOf(l.cwd));
  addPattern(e.examples, key, c, tool, text);
  causes.set(c.id, e);
  addPattern(patterns, key, c, tool, text);
  inc(toolErrors, tool);
  if (l.timestamp) inc(months, l.timestamp.slice(0, 7));
}

const hostOf = (url) => { try { return new URL(/^\w+:/.test(url) ? url : 'https://' + url).host; } catch { return ''; } };

async function readFile(file) {
  const names = new Map(); // tool_use id -> tool name
  let host = ''; // last site Chrome navigated to in this log
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.includes('"tool_use"') && !line.includes('"is_error":true') && !line.includes('api_error')) continue;
    let l;
    try { l = JSON.parse(line); } catch { continue; }
    if (l.type === 'system' && l.subtype === 'api_error') {
      const err = l.error;
      inc(api, typeof err === 'string' ? err : err?.type ?? err?.error?.type ?? 'unknown');
      continue;
    }
    const c = l.message?.content;
    if (!Array.isArray(c)) continue;
    for (const b of c) {
      if (b.type === 'tool_use') {
        names.set(b.id, b.name);
        inc(toolCalls, b.name);
        if (b.name.startsWith(CHROME)) {
          let actions = b.input?.actions ?? [];
          if (typeof actions === 'string') try { actions = JSON.parse(actions); } catch { actions = []; } // sometimes sent as a JSON string
          const navs = [b.input, ...(Array.isArray(actions) ? actions : []).map((a) => a?.input)]
            .filter((i) => typeof i?.url === 'string' && /\./.test(i.url));
          if (navs.length) host = hostOf(navs[0].url) || host;
        }
      }
      if (b.type === 'tool_result' && b.is_error) {
        const text = typeof b.content === 'string' ? b.content : (b.content ?? []).map((x) => x.text ?? '').join(' ');
        addError(text.replace(/<\/?tool_use_error>/g, '').trim() || '(empty)', names.get(b.tool_use_id) ?? '?', l, host);
      }
    }
  }
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const fmt = (n) => n.toLocaleString();
const pct = (a, b) => (b ? ((a / b) * 100).toFixed(1) + ' %' : '–');
const top = (m, k = 3) => [...m].sort((a, b) => b[1] - a[1]).slice(0, k).map(([n, v]) => `${esc(n)} (${v})`).join(', ');
const bar = (v, max, label) => `<td class="barcell"><div class="bar" style="width:${Math.max(2, (v / max) * 100)}%" title="${esc(label)}: ${fmt(v)}"></div></td>`;

function render() {
  const info = new Map([...CAUSES, OTHER].map((c) => [c.id, c]));
  const muted = (id) => (info.get(id).own === false ? 'muted' : '');
  const rows = [...causes].sort((a, b) => b[1].n - a[1].n);
  const real = rows.filter(([id]) => info.get(id).own !== false).reduce((a, [, e]) => a + e.n, 0);
  const max = rows[0]?.[1].n || 1;
  const tools = [...toolErrors].filter(([t]) => (toolCalls.get(t) ?? 0) >= 10)
    .map(([t, n]) => ({ t, n, calls: toolCalls.get(t) })).sort((a, b) => b.n - a.n).slice(0, 20);
  const tmax = tools[0]?.n || 1;
  const pats = [...patterns.values()].filter((p) => info.get(p.cause).own !== false).sort((a, b) => b.n - a.n).slice(0, 30);
  const apiRows = [...api].sort((a, b) => b[1] - a[1]);
  const allCalls = [...toolCalls.values()].reduce((a, b) => a + b, 0);
  const monthRows = [...months].sort();

  const short = (t) => t.replace(CHROME, '');
  const cTools = [...toolCalls].filter(([t]) => t.startsWith(CHROME))
    .map(([t, calls]) => ({ t, calls, n: toolErrors.get(t) ?? 0 })).sort((a, b) => b.n - a.n || b.calls - a.calls);
  const cCalls = cTools.reduce((a, x) => a + x.calls, 0);
  const cErr = cTools.reduce((a, x) => a + x.n, 0);
  const cCauses = [...chrome.causes].sort((a, b) => b[1] - a[1]);
  const cHosts = [...chrome.hosts].sort((a, b) => b[1] - a[1]).slice(0, 15);
  const cPats = [...chrome.patterns.values()].sort((a, b) => b.n - a.n).slice(0, 20);
  const chromeHtml = !cCalls ? '' : `
<h2>Claude in Chrome</h2>
<p class="note">${fmt(cErr)} of ${fmt(cCalls)} calls to the Chrome extension failed (${pct(cErr, cCalls)}).</p>
<table><thead><tr><th>Cause</th><th>Count</th><th class="num"></th><th>What helps</th></tr></thead><tbody>
${cCauses.map(([id, n]) => `<tr class="${muted(id)}"><th scope="row">${esc(id)}</th>${bar(n, cCauses[0][1], id)}<td class="num">${fmt(n)} · ${pct(n, cErr)}</td><td><small>${esc(info.get(id).fix)}</small></td></tr>`).join('')}
</tbody></table>
<h2>Chrome: errors per tool</h2>
<table><thead><tr><th>Tool</th><th>Errors</th><th class="num">Calls</th><th class="num">Rate</th></tr></thead><tbody>
${cTools.map((x) => `<tr><th scope="row">${esc(short(x.t))}</th>${bar(x.n, Math.max(1, cTools[0].n), short(x.t))}<td class="num">${fmt(x.calls)}</td><td class="num">${pct(x.n, x.calls)}</td></tr>`).join('')}
</tbody></table>
<h2>Chrome: errors per website</h2>
<p class="note">The site Claude had last opened before the error.</p>
<table><thead><tr><th>Website</th><th>Errors</th><th class="num"></th></tr></thead><tbody>
${cHosts.map(([h, n]) => `<tr><th scope="row">${esc(h)}</th>${bar(n, cHosts[0][1], h)}<td class="num">${fmt(n)}</td></tr>`).join('')}
</tbody></table>
<h2>Chrome: most frequent messages</h2>
<table><thead><tr><th class="num">Count</th><th>Tool</th><th>Websites</th><th>Message (example)</th></tr></thead><tbody>
${cPats.map((p) => `<tr><td class="num">${p.n}</td><td><small>${esc(short(p.tool))}</small></td><td><small>${esc([...p.hosts].slice(0, 3).join(', '))}</small></td><td><code>${esc(p.text)}</code></td></tr>`).join('')}
</tbody></table>`;

  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Error sources</title>
<meta name="viewport" content="width=device-width, initial-scale=1"><style>
:root{--surface:#fff;--text:#191919;--text2:#666;--grid:#e7e7e7;--series:#257de0;color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--surface:#191919;--text:#efefef;--text2:#9c9c9c;--grid:#303030;--series:#338ced}}
body{background:var(--surface);color:var(--text);font:14px/1.45 system-ui,sans-serif;margin:0 auto;max-width:1150px;padding:24px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:32px 0 8px}p.note{color:var(--text2);margin:4px 0 12px}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin-top:16px}
.tile{border:1px solid var(--grid);border-radius:8px;padding:12px}.tile b{display:block;font-size:26px;font-variant-numeric:tabular-nums}.tile span{color:var(--text2)}
table{border-collapse:collapse;width:100%}th,td{padding:5px 8px;border-bottom:1px solid var(--grid);text-align:left;vertical-align:top}
thead th{color:var(--text2);font-weight:500}th[scope=row]{font-weight:500;white-space:nowrap}
td.num{text-align:right;font-variant-numeric:tabular-nums;color:var(--text2);white-space:nowrap}.barcell{width:22%;vertical-align:middle}
.bar{height:10px;background:var(--series);border-radius:0 4px 4px 0}
tbody tr:hover{background:color-mix(in srgb,var(--series) 8%,transparent)}
.muted th,.muted td{color:var(--text2)}small,.ex{color:var(--text2)}
code{font:12px ui-monospace,monospace;word-break:break-word}details summary{cursor:pointer;color:var(--text2)}
</style></head><body>
<h1>Error sources</h1>
<p class="note">Failed tool calls and API errors from your Claude Code logs · generated ${new Date().toLocaleString()}</p>
<div class="tiles">
<div class="tile"><b>${fmt(total)}</b><span>failed tool calls</span></div>
<div class="tile"><b>${pct(total, allCalls)}</b><span>of ${fmt(allCalls)} tool calls</span></div>
<div class="tile"><b>${fmt(real)}</b><span>real errors (without refusals)</span></div>
<div class="tile"><b>${fmt(apiRows.reduce((a, [, n]) => a + n, 0))}</b><span>API errors</span></div>
</div>
<h2>Top fixes</h2>
<p class="note">The causes that cost the most failed calls, with what would remove them. Ask Claude to run the error-sources skill for fixes tailored to your setup.</p>
<ol>${rows.filter(([id]) => info.get(id).own !== false && id !== OTHER.id && id !== 'Command exit code').slice(0, 5)
    .map(([id, e]) => `<li><b>${esc(id)}</b> (${fmt(e.n)} failed calls, mostly ${top(e.tools, 2)}): ${esc(info.get(id).fix)}</li>`).join('')}</ol>
<h2>Causes</h2>
<p class="note">Grey rows are not Claude's faults: your refusals, auto mode checks and interruptions.</p>
<table><thead><tr><th>Cause</th><th>Count</th><th class="num">Share</th><th>Top tools</th><th>What helps</th></tr></thead><tbody>
${rows.map(([id, e]) => `<tr class="${muted(id)}"><th scope="row">${esc(id)}</th>${bar(e.n, max, id)}
<td class="num">${fmt(e.n)} · ${pct(e.n, total)}</td><td><small>${top(e.tools)}</small></td><td><small>${esc(info.get(id).fix)}</small>
<details><summary>Examples</summary>${[...e.examples.values()].sort((a, b) => b.n - a.n).slice(0, 4)
    .map((x) => `<div class="ex"><code>${esc(x.text)}</code> <small>${x.n}× · ${esc(x.tool)}</small></div>`).join('')}
<div class="ex"><small>Projects: ${top(e.projects, 4)}</small></div></details></td></tr>`).join('')}
</tbody></table>
<h2>Most frequent error messages</h2>
<p class="note">The same message with other paths or numbers counts as one. Without refusals and interruptions.</p>
<table><thead><tr><th class="num">Count</th><th>Tool</th><th>Cause</th><th>Message (example)</th></tr></thead><tbody>
${pats.map((p) => `<tr><td class="num">${p.n}</td><td><small>${esc(p.tool)}</small></td><td><small>${esc(p.cause)}</small></td><td><code>${esc(p.text)}</code></td></tr>`).join('')}
</tbody></table>
<h2>Error rate per tool</h2>
<p class="note">Tools with at least 10 calls, by number of errors.</p>
<table><thead><tr><th>Tool</th><th>Errors</th><th class="num">Calls</th><th class="num">Rate</th></tr></thead><tbody>
${tools.map((x) => `<tr><th scope="row">${esc(x.t)}</th>${bar(x.n, tmax, x.t)}<td class="num">${fmt(x.calls)}</td><td class="num">${pct(x.n, x.calls)}</td></tr>`).join('')}
</tbody></table>
${chromeHtml}
<h2>API errors</h2>
<table><thead><tr><th>Kind</th><th class="num">Count</th></tr></thead><tbody>
${apiRows.map(([k, n]) => `<tr><th scope="row">${esc(k)}</th><td class="num">${fmt(n)}</td></tr>`).join('') || '<tr><td>none</td></tr>'}
</tbody></table>
<h2>Errors per month</h2>
<table><thead><tr><th>Month</th><th>Errors</th><th class="num"></th></tr></thead><tbody>
${monthRows.map(([m, n]) => `<tr><th scope="row">${m}</th>${bar(n, Math.max(...months.values()), m)}<td class="num">${fmt(n)}</td></tr>`).join('')}
</tbody></table>
</body></html>`;
}

const files = jsonlFiles(path.join(CLAUDE, 'projects'));
for (const f of files) await readFile(f);
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, render());
// Compact summary for Claude to base fix suggestions on.
const summary = {
  failedToolCalls: total,
  toolCalls: [...toolCalls.values()].reduce((a, b) => a + b, 0),
  apiErrors: Object.fromEntries(api),
  causes: [...causes].sort((a, b) => b[1].n - a[1].n).map(([id, e]) => ({
    cause: id, count: e.n, notAFault: CAUSES.find((c) => c.id === id)?.own === false,
    topTools: Object.fromEntries([...e.tools].sort((a, b) => b[1] - a[1]).slice(0, 3)),
    topProjects: Object.fromEntries([...e.projects].sort((a, b) => b[1] - a[1]).slice(0, 3)),
    examples: [...e.examples.values()].sort((a, b) => b.n - a.n).slice(0, 3).map((x) => ({ count: x.n, tool: x.tool, message: x.text })),
  })),
};
const JSON_OUT = OUT.replace(/\.html?$/i, '') + '.json';
fs.writeFileSync(JSON_OUT, JSON.stringify(summary, null, 1));
console.log(`Read ${files.length} logs: ${total} failed tool calls, ${causes.get(OTHER.id)?.n ?? 0} not classified -> ${OUT} (summary: ${JSON_OUT})`);
