// Skill-usage report from the Claude Code logs.
// Usage: node skill-usage.mjs [output.html]   (default: ~/.claude/insights/skill-usage.html)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

const CLAUDE = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const OUT = path.resolve(process.argv[2] || path.join(CLAUDE, 'insights', 'skill-usage.html'));
const DAYS = 60;
// Built-in slash commands are not skills.
const BUILTIN = new Set(('add-dir agents bug btw clear compact config context cost doctor effort exit export fast help hooks ide init ' +
  'login logout mcp memory model output-style permissions plugin plugins release-notes resume rewind status statusline ' +
  'terminal-setup theme todos upgrade usage vim').split(' '));

function jsonlFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? jsonlFiles(p) : e.name.endsWith('.jsonl') ? [p] : [];
  });
}

const skills = new Map(); // name -> { claude, user, sessions, projects, last }
const agents = new Map(); // subagent type -> { calls, sessions, last }
const sessionTokens = new Map(); // sessionId -> tokens
const daily = new Map(); // date -> skill calls
const allSessions = new Set();

const projectOf = (cwd = '') => path.basename(cwd.split(/[\\/]\.claude[\\/]worktrees[\\/]/)[0]) || '?';

function addSkill(name, who, l) {
  const s = skills.get(name) ?? { claude: 0, user: 0, sessions: new Set(), projects: new Set(), last: '' };
  s[who]++;
  s.sessions.add(l.sessionId);
  s.projects.add(projectOf(l.cwd));
  if (l.timestamp > s.last) s.last = l.timestamp;
  skills.set(name, s);
  const d = l.timestamp?.slice(0, 10);
  if (d) daily.set(d, (daily.get(d) ?? 0) + 1);
}

async function readFile(file) {
  const seen = new Set(); // one assistant message is split over several lines that repeat its usage
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.includes('"usage"') && !line.includes('"tool_use"') && !line.includes('command-name')) continue;
    let l;
    try { l = JSON.parse(line); } catch { continue; }
    const m = l.message;
    if (!m || !l.sessionId) continue;
    allSessions.add(l.sessionId);
    if (m.usage && m.id && !seen.has(m.id)) {
      seen.add(m.id);
      const u = m.usage;
      const t = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.output_tokens ?? 0);
      sessionTokens.set(l.sessionId, (sessionTokens.get(l.sessionId) ?? 0) + t);
    }
    if (Array.isArray(m.content)) {
      for (const b of m.content) {
        if (b.type !== 'tool_use') continue;
        if (b.name === 'Skill' && b.input?.skill) addSkill(String(b.input.skill).replace(/^\//, ''), 'claude', l);
        if (b.name === 'Agent' || b.name === 'Task') {
          const type = b.input?.subagent_type || 'general-purpose';
          const a = agents.get(type) ?? { calls: 0, sessions: new Set(), last: '' };
          a.calls++;
          a.sessions.add(l.sessionId);
          if (l.timestamp > a.last) a.last = l.timestamp;
          agents.set(type, a);
        }
      }
    }
    const text = typeof m.content === 'string' ? m.content : '';
    const cmd = m.role === 'user' && text.match(/<command-name>\/?([^<\s]+)<\/command-name>/);
    if (cmd && !BUILTIN.has(cmd[1])) addSkill(cmd[1], 'user', l);
  }
}

// What is installed, to find what is never used.
function installed() {
  const names = [];
  try {
    const p = JSON.parse(fs.readFileSync(path.join(CLAUDE, 'plugins', 'installed_plugins.json'), 'utf8'));
    for (const key of Object.keys(p.plugins ?? p)) names.push({ name: key.split('@')[0], kind: 'plugin' });
  } catch { /* no plugins */ }
  try {
    for (const e of fs.readdirSync(path.join(CLAUDE, 'skills'), { withFileTypes: true }))
      if (e.isDirectory()) names.push({ name: e.name, kind: 'skill' });
  } catch { /* no user skills */ }
  return names;
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const fmt = (n) => n.toLocaleString();
const tok = (n) => (n >= 1e9 ? (n / 1e9).toFixed(1) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : fmt(n));
const day = (ts) => (ts ? ts.slice(0, 10) : '–');

function barRows(rows, max) {
  return rows.map((r) => `<tr><th scope="row">${esc(r.name)}</th>
    <td class="barcell"><div class="bar" style="width:${Math.max(2, (r.value / max) * 100)}%" title="${esc(r.name)}: ${fmt(r.value)}"></div></td>
    ${r.cells.map((c) => `<td class="num">${c}</td>`).join('')}</tr>`).join('');
}

function render() {
  const sk = [...skills].map(([name, s]) => ({ name, ...s, total: s.claude + s.user,
    tokens: [...s.sessions].reduce((a, id) => a + (sessionTokens.get(id) ?? 0), 0) })).sort((a, b) => b.total - a.total);
  const ag = [...agents].map(([name, a]) => ({ name, ...a,
    tokens: [...a.sessions].reduce((x, id) => x + (sessionTokens.get(id) ?? 0), 0) })).sort((a, b) => b.calls - a.calls);
  const used = (n) => sk.some((s) => s.name === n || s.name.startsWith(n + ':') || s.name.endsWith(':' + n));
  const unused = installed().filter((i) => !used(i.name));
  const totalCalls = sk.reduce((a, s) => a + s.total, 0);

  const days = [];
  for (let i = DAYS - 1; i >= 0; i--) days.push(new Date(Date.now() - i * 864e5).toISOString().slice(0, 10));
  const dmax = Math.max(1, ...days.map((d) => daily.get(d) ?? 0));
  const columns = days.map((d) => { const v = daily.get(d) ?? 0;
    return `<div class="col" title="${d}: ${v} calls"><div class="colbar" style="height:${v ? Math.max(2, (v / dmax) * 100) : 0}%"></div></div>`; }).join('');

  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Skill usage</title>
<meta name="viewport" content="width=device-width, initial-scale=1"><style>
:root{--surface:#fff;--text:#191919;--text2:#666;--grid:#e7e7e7;--series:#257de0;color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--surface:#191919;--text:#efefef;--text2:#9c9c9c;--grid:#303030;--series:#338ced}}
body{background:var(--surface);color:var(--text);font:14px/1.45 system-ui,sans-serif;margin:0 auto;max-width:1100px;padding:24px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:32px 0 8px}p.note{color:var(--text2);margin:4px 0 12px}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin-top:16px}
.tile{border:1px solid var(--grid);border-radius:8px;padding:12px}.tile b{display:block;font-size:26px;font-variant-numeric:tabular-nums}.tile span{color:var(--text2)}
table{border-collapse:collapse;width:100%}th,td{padding:4px 8px;border-bottom:1px solid var(--grid);text-align:left;white-space:nowrap}
thead th{color:var(--text2);font-weight:500}th[scope=row]{font-weight:500;max-width:260px;overflow:hidden;text-overflow:ellipsis}
td.num{text-align:right;font-variant-numeric:tabular-nums;color:var(--text2)}.barcell{width:40%}
.bar{height:10px;background:var(--series);border-radius:0 4px 4px 0}
tbody tr:hover{background:color-mix(in srgb,var(--series) 8%,transparent)}
.cols{display:flex;align-items:flex-end;gap:2px;height:120px;border-bottom:1px solid var(--grid)}
.col{flex:1;height:100%;display:flex;align-items:flex-end}.col:hover .colbar{opacity:.7}
.colbar{width:100%;background:var(--series);border-radius:4px 4px 0 0}
.axis{display:flex;justify-content:space-between;color:var(--text2);font-size:12px;margin-top:4px}
ul.unused{columns:3;color:var(--text2)}
</style></head><body>
<h1>Skill usage</h1>
<p class="note">From ${fmt(allSessions.size)} sessions in your Claude Code logs · generated ${new Date().toLocaleString()}</p>
<div class="tiles">
<div class="tile"><b>${fmt(totalCalls)}</b><span>skill calls</span></div>
<div class="tile"><b>${fmt(sk.length)}</b><span>distinct skills</span></div>
<div class="tile"><b>${fmt(ag.reduce((a, x) => a + x.calls, 0))}</b><span>subagent runs</span></div>
<div class="tile"><b>${fmt(unused.length)}</b><span>installed, never used</span></div>
</div>
<h2>Skill calls per day, last ${DAYS} days</h2>
<div class="cols" role="img" aria-label="Skill calls per day">${columns}</div>
<div class="axis"><span>${days[0]}</span><span>${days[days.length - 1]}</span></div>
<h2>Skills</h2>
<p class="note">"by Claude" = Skill tool call, "by you" = slash command. Session tokens = all tokens of the sessions the skill ran in, not only those the skill caused.</p>
<table><thead><tr><th>Skill</th><th>Calls</th><th class="num">by Claude</th><th class="num">by you</th><th class="num">Sessions</th><th class="num">Projects</th><th class="num">Session tokens</th><th class="num">Last used</th></tr></thead>
<tbody>${barRows(sk.map((s) => ({ name: s.name, value: s.total, cells: [fmt(s.claude), fmt(s.user), fmt(s.sessions.size), fmt(s.projects.size), tok(s.tokens), day(s.last)] })), sk[0]?.total || 1)}</tbody></table>
<h2>Subagents</h2>
<table><thead><tr><th>Subagent</th><th>Runs</th><th class="num">Sessions</th><th class="num">Session tokens</th><th class="num">Last used</th></tr></thead>
<tbody>${barRows(ag.map((a) => ({ name: a.name, value: a.calls, cells: [fmt(a.sessions.size), tok(a.tokens), day(a.last)] })), ag[0]?.calls || 1)}</tbody></table>
<h2>Installed but never called</h2>
<p class="note">Candidates to uninstall: their descriptions take up context in every session. Plugins that only work through hooks show up here too.</p>
<ul class="unused">${unused.map((u) => `<li>${esc(u.name)} <small>(${u.kind})</small></li>`).join('')}</ul>
</body></html>`;
}

const files = jsonlFiles(path.join(CLAUDE, 'projects'));
for (const f of files) await readFile(f);
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, render());
console.log(`Read ${files.length} logs: ${skills.size} skills, ${agents.size} subagent types -> ${OUT}`);
