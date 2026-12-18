// Tests template 4 ("Get alerted when your target accounts add or drop a competitor's tool") on a fresh n8n with
// n8n-nodes-realdata installed (GitHub Actions only, see template-test.yml). Creates a Real Data API credential
// from RD_KEY (never logged), imports the clean template, then runs a test copy several times from the Schedule
// trigger through n8n's manual run, feeding each run the account state the previous run saved.
// Google Sheets, Slack and Gmail need accounts, so in the test copy only those nodes are swapped: the sheet read
// becomes a Code node returning test rows, the writes and messages become No Op nodes with the same names. Every
// step is checked against the raw Real Data answers in the same execution. Contact names and emails are masked
// in the log (the Actions log of this repo is public). Exits non zero on any failure.
import { request } from 'playwright';
import { parse as parseFlatted } from 'flatted';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.N8N_URL || 'http://localhost:5678';
const OUT = process.env.OUT_DIR || 'out';
const KEY = process.env.RD_KEY || '';
const EMAIL = process.env.OWNER_EMAIL;
const PASSWORD = process.env.OWNER_PASSWORD;
const TEMPLATE = process.env.TEMPLATE;

const SCHEDULE = 'Every Monday at 8';
const SETTINGS = 'Settings';
const READ = 'Read target accounts';
const PREPARE = 'Prepare accounts';
const LOOP = 'Loop over accounts in batches';
const LOOKUP = 'Look up current tech stack';
const FAILED = 'Note failed lookup';
const COMPARE = 'Compare with last run';
const HISTORY = 'Get dated change history';
const APPLY = 'Confirm changes and new state';
const SAVE = 'Save state to Accounts tab';
const EVENTS = 'One item per change';
const TOOLS = 'One list per changed tool';
const LIST = 'Get company list with contacts';
const EXTRACT = 'Read list rows';
const ADD = 'Add decision makers';
const SLACK = 'Post digest to Slack';
const GMAIL = 'Email the digest';
const LOG = 'Log changes to Changes tab';
const ERR_SLACK = 'Alert Slack about the failure';
const RD_NODES = [LOOKUP, HISTORY, LIST];
const SWAP_NOOP = [SAVE, SLACK, GMAIL, LOG, ERR_SLACK];
const LOG_FIELDS = ['date', 'domain', 'company', 'account_owner', 'tool', 'change', 'evidence', 'decision_maker', 'role', 'email', 'email_type', 'contact_source'];
const STATE_COLS = ['domain', 'tools_seen', 'tools_missing_once', 'last_checked', 'last_change', 'status'];
const TOOL = 'Front'; // small list (72 rows), already bought on the demo key in this data release
const BAD_DOMAIN = 'nonexistentdomain481516.com';

fs.mkdirSync(OUT, { recursive: true });
const t0 = Date.now();
const log = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);
const failures = [];
const results = { cases: {}, charged: 0 };
const check = (ok, what) => {
	log(`${ok ? 'PASS' : 'FAIL'} ${what}`);
	if (!ok) failures.push(what);
	return ok;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const low = (v) => String(v || '').toLowerCase();
const today = new Date().toISOString().slice(0, 10);
const secrets = new Set(); // contact names and emails seen, masked in every log line
const mask = (s) => {
	let t = String(s);
	for (const x of [...secrets].sort((a, b) => b.length - a.length)) if (x) t = t.split(x).join(x.includes('@') ? '[email]' : '[name]');
	return t;
};

// Independent reading of a lookup answer: which tracked tools it reports anywhere.
function toolsIn(a, tracked) {
	const names = new Set([
		...(a.technologies || []).map((t) => low(t.name)),
		...(a.saasAccounts || []).map((t) => low(t.name)),
		...(a.email?.sendingServices || []).map(low),
		low(a.email?.provider),
		low(a.dnsProvider),
	]);
	return tracked.filter((t) => names.has(low(t)));
}

async function main() {
	if (!KEY) throw new Error('RD_KEY is empty');
	const raw = fs.readFileSync(TEMPLATE, 'utf8');
	const template = JSON.parse(raw);

	// Clean template checks (what gets pasted into the portal).
	check(template.nodes.every((n) => !n.credentials), 'template has no credential references');
	check(!/rd_[a-z0-9]{10,}/i.test(raw), 'template has no API key');
	check(Object.keys(template.pinData || {}).length === 0, 'template has no pinned data');
	check(!/@(gmail|outlook|yahoo|realdatahq)\.[a-z]+"/i.test(raw), 'template has no personal email address');
	check(!/spreadsheets\/d\/(?!YOUR_SHEET_ID)[A-Za-z0-9_-]{20,}/.test(raw), 'template has no real spreadsheet id');
	check(!/https?:\/\/[^"\s]*\/webhook(-test)?\//i.test(raw), 'template has no webhook URLs');
	check(!/hooks\.slack\.com|xox[abp]-/i.test(raw), 'template has no Slack webhook or token');
	const rd = template.nodes.filter((n) => n.type === 'n8n-nodes-realdata.realData');
	check(JSON.stringify(rd.map((n) => `${n.parameters.resource}:${n.parameters.operation}`).sort()) === JSON.stringify(['companyList:get', 'techStack:getChanges', 'techStack:lookup']),
		`template uses the Real Data operations lookup, getChanges and companyList get (${rd.map((n) => n.parameters.operation).join(', ')})`);
	check(template.nodes.some((n) => n.type === 'n8n-nodes-base.scheduleTrigger'), 'template starts from a Schedule trigger');
	check(template.nodes.some((n) => n.type === 'n8n-nodes-base.splitInBatches'), 'template batches the lookups');
	check(template.nodes.some((n) => n.type === 'n8n-nodes-base.errorTrigger'), 'template has an Error Trigger branch');
	check(template.nodes.find((n) => n.name === LOOKUP)?.onError === 'continueErrorOutput', 'lookup failures go to an error output');
	const stickies = template.nodes.filter((n) => n.type === 'n8n-nodes-base.stickyNote');
	const yellow = stickies.filter((n) => (n.parameters.color ?? 1) === 1);
	check(yellow.length === 1, 'exactly one yellow overview sticky');
	const words = (s) => s.replace(/[#*`]/g, '').split(/\s+/).filter(Boolean).length;
	results.overviewWords = words(yellow[0].parameters.content);
	check(results.overviewWords >= 100 && results.overviewWords <= 300, `overview sticky has ${results.overviewWords} words (100 to 300)`);
	for (const h of ['### How it works', '### Setup', '### Customization']) check(yellow[0].parameters.content.includes(h), `overview has "${h}"`);
	for (const s of stickies.filter((n) => n.parameters.color === 7)) check(words(s.parameters.content) < 50, `section sticky "${s.name}" has ${words(s.parameters.content)} words (under 50)`);
	const save = template.nodes.find((n) => n.name === SAVE);
	check(save.parameters.operation === 'update' && JSON.stringify(save.parameters.columns.matchingColumns) === '["domain"]'
		&& JSON.stringify(Object.keys(save.parameters.columns.value)) === JSON.stringify(STATE_COLS), 'state is written with Update, matched on domain, columns ' + STATE_COLS.join(', '));

	const api = await request.newContext({ baseURL: BASE, timeout: Number(process.env.REST_TIMEOUT_MS) || 30000 });
	async function rest(method, url, data) {
		const res = await api.fetch(url, { method, data, headers: data ? { 'content-type': 'application/json' } : {} });
		const text = await res.text();
		let json;
		try {
			json = JSON.parse(text);
		} catch {
			throw new Error(`${method} ${url} -> ${res.status()} answered non JSON: ${text.slice(0, 120)}`);
		}
		if (!res.ok()) throw new Error(`${method} ${url} -> ${res.status()} ${text.slice(0, 300)}`);
		return json.data ?? json;
	}
	await rest('POST', '/rest/login', { emailOrLdapLoginId: EMAIL, password: PASSWORD });
	log('signed in to the REST API');
	const types = await rest('GET', '/types/nodes.json').catch(() => null);
	if (types) check(JSON.stringify(types).includes('n8n-nodes-realdata.realData'), 'n8n loaded the Real Data node');

	const cred = await rest('POST', '/rest/credentials', { name: 'Real Data key', type: 'realDataApi', data: { apiKey: KEY } });
	const badCred = await rest('POST', '/rest/credentials', { name: 'Wrong key', type: 'realDataApi', data: { apiKey: 'rd_wrong_key_for_template_test_000' } });
	log(`credentials created (${cred.id}, wrong key ${badCred.id})`);

	const fixtureCode = (rows) => `// Test rows instead of Google Sheets\nreturn ${JSON.stringify(rows)}.map((json) => ({ json }));`;
	function setSettings(wf, values) {
		const s = wf.nodes.find((n) => n.name === SETTINGS);
		for (const a of s.parameters.assignments.assignments) if (a.name in values) a.value = values[a.name];
	}
	function testCopy(name, credential, rows, settings) {
		const wf = structuredClone(template);
		wf.name = name;
		for (const n of wf.nodes) {
			if (RD_NODES.includes(n.name)) n.credentials = { realDataApi: { id: credential.id, name: credential.name } };
			if (n.name === READ) Object.assign(n, { type: 'n8n-nodes-base.code', typeVersion: 2, parameters: { jsCode: fixtureCode(rows) } });
			if (SWAP_NOOP.includes(n.name)) {
				Object.assign(n, { type: 'n8n-nodes-base.noOp', typeVersion: 1, parameters: {} });
				delete n.webhookId;
			}
		}
		setSettings(wf, settings);
		return wf;
	}
	async function importWf(wf) {
		const saved = await rest('POST', '/rest/workflows', { name: wf.name, nodes: wf.nodes, connections: wf.connections, settings: wf.settings, pinData: wf.pinData, meta: wf.meta });
		log(`imported "${wf.name}" as ${saved.id}`);
		return saved.id;
	}
	async function setRows(id, rows) {
		const cur = await rest('GET', `/rest/workflows/${id}`);
		cur.nodes.find((n) => n.name === READ).parameters.jsCode = fixtureCode(rows);
		await rest('PATCH', `/rest/workflows/${id}`, { name: cur.name, nodes: cur.nodes, connections: cur.connections, settings: cur.settings, versionId: cur.versionId });
		log(`test rows set: ${rows.map((r) => `${r.domain || '(blank)'}[seen=${r.tools_seen ?? ''}|missing=${r.tools_missing_once ?? ''}|checked=${r.last_checked ?? ''}]`).join(', ')}`);
	}

	const cleanId = await importWf(structuredClone(template));
	{
		const back = await rest('GET', `/rest/workflows/${cleanId}`);
		check(back.nodes.length === template.nodes.length, `clean import keeps all ${template.nodes.length} nodes`);
		check(back.nodes.filter((n) => n.type === 'n8n-nodes-realdata.realData').length === 3, 'clean import keeps the 3 Real Data nodes');
	}

	const items = (runData, node, output = null) =>
		(runData[node] || []).flatMap((run) => (output === null ? (run?.data?.main || []).flat() : run?.data?.main?.[output] || []).filter(Boolean).map((i) => i.json));
	async function readExecution(id) {
		for (let i = 0; i < 300; i++) {
			const full = await rest('GET', `/rest/executions/${id}`).catch(() => null);
			if (full && !['new', 'running', 'waiting'].includes(full.status) && full.data) {
				const data = typeof full.data === 'string' ? parseFlatted(full.data) : full.data;
				return { id: String(id), status: full.status, runData: data?.resultData?.runData || {}, error: data?.resultData?.error?.message };
			}
			await sleep(1000);
		}
		throw new Error(`execution ${id} did not finish`);
	}
	async function runFromSchedule(id) {
		const wf = await rest('GET', `/rest/workflows/${id}`);
		const answer = await rest('POST', `/rest/workflows/${id}/run`, { workflowData: wf, triggerToStartFrom: { name: SCHEDULE } });
		if (!answer?.executionId) throw new Error(`run answered without an execution id: ${JSON.stringify(answer).slice(0, 200)}`);
		return readExecution(answer.executionId);
	}

	async function runCase(label, id, tracked, verify) {
		log(`CASE ${label}`);
		const ex = await runFromSchedule(id);
		results.lastLookupAt = Date.now();
		const rd = ex.runData;
		const r = {
			status: ex.status,
			nodesRun: Object.keys(rd),
			prepared: items(rd, PREPARE),
			lookups: items(rd, LOOKUP, 0),
			lookupErrors: items(rd, LOOKUP, 1),
			failedNotes: items(rd, FAILED),
			compared: items(rd, COMPARE),
			history: items(rd, HISTORY),
			state: items(rd, SAVE),
			events: items(rd, EVENTS),
			lists: items(rd, LIST),
			listRows: items(rd, EXTRACT),
			enriched: items(rd, ADD),
			slack: items(rd, SLACK),
			gmail: items(rd, GMAIL),
			logged: items(rd, LOG),
			loopRuns: (rd[LOOP] || []).length,
			lookupRuns: (rd[LOOKUP] || []).length,
		};
		for (const row of r.listRows) {
			if (row.contact_name) secrets.add(row.contact_name);
			if (row.contact_email) secrets.add(row.contact_email);
		}
		log(`execution ${ex.id} status ${ex.status}; nodes run: ${r.nodesRun.join(' > ')}${ex.error ? `; error: ${ex.error}` : ''}`);
		for (const a of r.lookups) log(`  lookup ${a.domain}: ${a.technologyCount} technologies, tracked found [${toolsIn(a, tracked).join(', ')}], cached ${a.cached}, used after ${a.usage?.used}`);
		for (const e of r.failedNotes) log(`  failed lookup ${e.failed_site}: ${e.error_message}`);
		for (const h of r.history) log(`  history ${h.domain ?? '(error)'}: ${Array.isArray(h.rows) ? `${h.rows.length} rows, charged ${h.charged}, tracked rows ${JSON.stringify(h.rows.filter((x) => tracked.some((t) => low(t) === low(x.technology))).map((x) => `${x.change} ${x.technology} ${x.changedMonth || x.changedAt} ${x.source}`))}` : JSON.stringify(h).slice(0, 200)}`);
		for (const l of r.lists) log(`  company list ${l.tech ?? '(error)'}: rows ${l.rows}, charged ${l.charged}, ${l.error ? `error ${JSON.stringify(l.error).slice(0, 160)}` : 'ok'}`);
		for (const s of r.state) log(`  state ${s.domain}: seen=[${s.tools_seen}] missing_once=[${s.tools_missing_once}] checked=${s.last_checked} change=[${s.last_change}] status=${s.status}`);
		for (const e of r.enriched) log(`  change ${mask(JSON.stringify(e))}`);
		for (const d of r.slack) log(`  slack digest:\n${mask(d.text)}`);
		// Lookups charged by the API in this run.
		for (const a of r.lookups) results.charged += 1;
		for (const h of r.history) if (Array.isArray(h.rows)) {
			results.charged += Number(h.charged) || 0;
			check(Number(h.charged) === (h.rows.length ? 10 : 0), `${label}: history for ${h.domain} charged ${h.charged} (10 when it has rows, else 0)`);
		}
		for (const l of r.lists) results.charged += Number(l.charged) || 0;
		for (const x of [...r.lookups, ...r.history, ...r.lists]) if (Number.isFinite(x?.usage?.used)) results.maxUsedAfter = Math.max(results.maxUsedAfter || 0, x.usage.used);
		check(ex.status === 'success', `${label}: execution status success (got ${ex.status})`);
		try {
			await verify(r);
		} catch (e) {
			check(false, `${label}: verify threw ${String(e.message || e).slice(0, 200)}`);
		}
		results.cases[label] = {
			status: r.status, nodesRun: r.nodesRun, error: ex.error || null,
			state: r.state.map((s) => Object.fromEntries(STATE_COLS.map((c) => [c, s[c]]))),
			changes: r.enriched.map((e) => JSON.parse(mask(JSON.stringify(e)))),
			slack: r.slack.map((d) => mask(d.text)), gmailSubjects: r.gmail.map((g) => g.subject),
			logged: r.logged.length, history: r.history.map((h) => ({ domain: h.domain, rows: h.rows?.length, charged: h.charged })),
			lists: r.lists.map((l) => ({ tech: l.tech, rows: l.rows, charged: l.charged, error: l.error ? String(l.error.message || l.error).slice(0, 80) : null })),
		};
		return r;
	}

	// Checks shared by the runs that reach the end: one state row per prepared account, the digest and the log.
	function checkState(label, r, tracked) {
		check(r.state.length === r.prepared.length, `${label}: one state row per account (${r.state.length} of ${r.prepared.length})`);
		for (const s of r.state) {
			const ok = r.lookups.find((a) => low(a.domain) === low(s.site));
			if (!ok) {
				check(s.status.startsWith('lookup failed: ') && s.last_checked === (r.prepared.find((p) => p.site === s.site)?.last_checked ?? ''), `${label}: ${s.site} failed lookup keeps its state and says "${s.status}"`);
				continue;
			}
			check(s.last_checked === today, `${label}: ${s.site} last_checked is today`);
			const now = toolsIn(ok, tracked);
			const seen = s.tools_seen ? s.tools_seen.split('; ') : [];
			check(now.every((t) => seen.includes(t)), `${label}: ${s.site} tools_seen [${s.tools_seen}] holds every tracked tool found now [${now.join(', ')}]`);
		}
	}
	function checkOutputs(label, r, expectChanges) {
		const changes = r.enriched.filter((e) => !e.error);
		const failed = r.enriched.filter((e) => e.error);
		check(changes.length === expectChanges.length, `${label}: ${expectChanges.length} change(s) reported (got ${changes.length}: ${changes.map((c) => `${c.domain} ${c.change} ${c.tool}`).join(', ')})`);
		for (const x of expectChanges) check(changes.some((c) => c.domain === x.domain && c.change === x.change && low(c.tool) === low(x.tool)), `${label}: change ${x.domain} ${x.change} ${x.tool} is reported`);
		check(r.logged.length === changes.length && r.logged.every((c) => JSON.stringify(Object.keys(c)) === JSON.stringify(LOG_FIELDS)), `${label}: Changes tab gets ${changes.length} row(s) with exactly ${LOG_FIELDS.join(', ')}`);
		if (!changes.length && !failed.length) {
			check(r.slack.length === 0 && r.gmail.length === 0, `${label}: no Slack message and no email when nothing changed`);
			return;
		}
		check(r.slack.length === 1 && r.gmail.length === 1, `${label}: exactly one Slack digest and one email (got ${r.slack.length}, ${r.gmail.length})`);
		const d = r.slack[0];
		for (const c of changes) check(d.text.includes(`${c.domain} ${c.change} ${c.tool}`), `${label}: digest lists "${c.domain} ${c.change} ${c.tool}"`);
		for (const f of failed) check(d.text.includes(`${f.domain}: ${f.error}`), `${label}: digest says it could not check ${f.domain}`);
		check(r.gmail[0].html.includes('<h2>') && r.gmail[0].subject === d.subject, `${label}: email has the same subject and an HTML body (${d.subject})`);
		check(d.text.includes('HTTP Archive'), `${label}: digest credits HTTP Archive`);
	}

	const tracked = [TOOL];
	const base = { trackedTools: TOOL, batchSize: 2, findDecisionMakers: true };

	// A: empty sheet. Nothing is looked up and nothing is sent.
	const testId = await importWf(testCopy('Template 4 test copy', cred, [], base));
	await runCase('A-empty-sheet', testId, tracked, (r) => {
		check(r.prepared.length === 0, 'A: no accounts prepared');
		check(!r.nodesRun.includes(LOOKUP) && !r.nodesRun.includes(SLACK), 'A: no lookup and no message');
	});

	// B: first run with messy rows: a duplicate, a URL, a blank, text that is not a domain, a domain that does not exist.
	const rowsB = [
		{ domain: 'flytographer.com', company: 'Flytographer', account_owner: 'Sam' },
		{ domain: 'https://www.FireclayTile.com/', company: 'Fireclay Tile', account_owner: 'Ana' },
		{ domain: 'playtestcloud.com', company: 'PlaytestCloud', account_owner: 'Sam' },
		{ domain: 'bubble.io', company: 'Bubble', account_owner: 'Ana' },
		{ domain: 'www.flytographer.com', company: 'Flytographer duplicate', account_owner: 'Sam' },
		{ domain: '', company: 'Blank row' },
		{ domain: 'not a domain', company: 'Typo' },
		{ domain: BAD_DOMAIN, company: 'Gone Inc', account_owner: 'Ana' },
	];
	await setRows(testId, rowsB);
	const B = await runCase('B-first-run', testId, tracked, (r) => {
		check(JSON.stringify(r.prepared.map((p) => p.site)) === JSON.stringify(['flytographer.com', 'fireclaytile.com', 'playtestcloud.com', 'bubble.io', BAD_DOMAIN]), `B: 5 accounts prepared, cleaned and deduplicated (${r.prepared.map((p) => p.site).join(', ')})`);
		check(r.prepared[1].domain === 'https://www.FireclayTile.com/', 'B: the cell text is kept for matching the row on save');
		check(r.lookupRuns === 3 && r.loopRuns === 4, `B: lookups ran in 3 batches of at most 2 (lookup runs ${r.lookupRuns}, loop runs ${r.loopRuns})`);
		check(r.lookups.length === 4, `B: 4 lookups answered (${r.lookups.length})`);
		check(r.failedNotes.length === 1 && r.failedNotes[0].failed_site === BAD_DOMAIN && r.failedNotes[0].error_message === 'not a valid domain, or the site did not load (not charged)', `B: the missing domain went to the error output with a plain reason ("${r.failedNotes[0]?.error_message}")`);
		check(r.compared.filter((c) => c.needs_history).length === 4, 'B: first run asks dated history for the 4 accounts that answered');
		check(r.history.length === 4 && r.history.every((h) => Array.isArray(h.rows)), `B: 4 history answers (${r.history.length})`);
		for (const c of r.compared.filter((x) => !x.failed)) {
			const a = r.lookups.find((x) => low(x.domain) === c.site);
			check(JSON.stringify(c.now) === JSON.stringify(toolsIn(a, tracked)), `B: ${c.site} tracked tools now [${c.now}] match the lookup answer`);
			check(c.added.length === 0 && c.missing.length === 0, `B: ${c.site} has no snapshot change on the first run`);
		}
		checkState('B', r, tracked);
		// First run changes can only come from dated history that matches today's stack.
		const expected = [];
		for (const h of r.history) {
			const a = r.lookups.find((x) => low(x.domain) === low(h.domain));
			const now = toolsIn(a, tracked);
			const row = h.rows.find((x) => low(x.technology) === low(TOOL));
			if (row && ((row.change === 'added' && now.length) || (row.change === 'removed' && !now.length))) expected.push({ domain: h.domain, change: row.change === 'added' ? 'added' : 'dropped', tool: TOOL });
		}
		checkOutputs('B', r, expected);
		check(r.enriched.some((e) => e.domain === BAD_DOMAIN && e.error), 'B: the failed account is reported');
	});

	// Next sheet state: what B saved, with company and owner as the user typed them.
	const nextRows = (r, edit = {}) => r.state.map((s) => {
		const row = { domain: s.domain, company: s.company, account_owner: s.account_owner, tools_seen: s.tools_seen, tools_missing_once: s.tools_missing_once, last_checked: s.last_checked, last_change: s.last_change, status: s.status };
		return { ...row, ...(edit[s.site] || {}) };
	});
	const withTool = B.state.filter((s) => s.tools_seen.includes(TOOL)).map((s) => s.site);
	const withoutTool = B.state.filter((s) => s.last_checked === today && !s.tools_seen.includes(TOOL)).map((s) => s.site);
	log(`B: accounts with ${TOOL}: ${withTool.join(', ') || 'none'}; without: ${withoutTool.join(', ') || 'none'}`);
	check(withTool.length >= 1 && withoutTool.length >= 1, `B: at least one account uses ${TOOL} and one does not`);
	const addSite = withTool.includes('flytographer.com') ? 'flytographer.com' : withTool[0];
	const dropSite = withoutTool.includes('bubble.io') ? 'bubble.io' : withoutTool[0];

	// C: last week's sheet did not have the tool on addSite, and had it on dropSite.
	// addSite is reported as added with its decision maker; dropSite is missing once, so it waits a week.
	await setRows(testId, nextRows(B, { [addSite]: { tools_seen: '' }, [dropSite]: { tools_seen: TOOL } }));
	const C = await runCase('C-added-and-missing-once', testId, tracked, (r) => {
		const cmp = (s) => r.compared.find((c) => c.site === s);
		check(JSON.stringify(cmp(addSite)?.added) === JSON.stringify([TOOL]), `C: ${addSite} is seen adding ${TOOL}`);
		check(JSON.stringify(cmp(dropSite)?.missing) === JSON.stringify([TOOL]), `C: ${dropSite} is missing ${TOOL}`);
		check(r.compared.filter((c) => c.needs_history).map((c) => c.site).sort().join() === [addSite, dropSite].sort().join(), 'C: history is asked only for the two accounts that changed');
		const histDrop = r.history.find((h) => h.domain === dropSite)?.rows?.some((x) => low(x.technology) === low(TOOL) && x.change === 'removed');
		const st = r.state.find((s) => s.site === dropSite);
		if (histDrop) check(!st.tools_seen.includes(TOOL), `C: ${dropSite} drop confirmed by dated history`);
		else check(st.tools_seen.includes(TOOL) && st.tools_missing_once === TOOL && st.status.startsWith('checking again'), `C: ${dropSite} waits a week: tools_missing_once=${st.tools_missing_once}, status "${st.status}"`);
		checkState('C', r, tracked);
		checkOutputs('C', r, [{ domain: addSite, change: 'added', tool: TOOL }, ...(histDrop ? [{ domain: dropSite, change: 'dropped', tool: TOOL }] : [])]);
		check(r.lists.length === 1 && r.lists[0].tech === TOOL && r.lists[0].charged === 0, `C: one company list read for ${TOOL}, 0 lookups (already bought this release) (got ${JSON.stringify(r.lists.map((l) => [l.tech, l.charged]))})`);
		const csv = r.listRows.find((x) => low(x.domain) === addSite);
		const added = r.enriched.find((e) => e.domain === addSite);
		check(!!csv, `C: ${addSite} is in the ${TOOL} list file (${r.listRows.length} rows read)`);
		if (csv && added) {
			check(added.decision_maker === csv.contact_name && added.role === csv.contact_role && added.email === csv.contact_email && added.email_type === csv.contact_email_type && added.contact_source === csv.contact_source,
				`C: ${addSite} decision maker, role, email, email type and source match the list row (role "${added.role}", email type "${added.email_type}")`);
			check(!!added.decision_maker, `C: ${addSite} has a named decision maker`);
			if (added.decision_maker) check(r.slack[0]?.text.includes(added.decision_maker), `C: digest names the decision maker for ${addSite}`);
		}
	});

	// D: dropSite still lacks the tool, so the drop is confirmed on the second missed run.
	const pendingC = C.state.find((s) => s.site === dropSite)?.tools_missing_once === TOOL;
	await setRows(testId, nextRows(C));
	const D = await runCase('D-drop-confirmed', testId, tracked, (r) => {
		checkState('D', r, tracked);
		if (!pendingC) {
			checkOutputs('D', r, []);
			return;
		}
		const st = r.state.find((s) => s.site === dropSite);
		check(!st.tools_seen.includes(TOOL) && st.tools_missing_once === '' && st.status === 'ok', `D: ${dropSite} state after the drop: seen=[${st.tools_seen}] missing_once=[${st.tools_missing_once}] status ${st.status}`);
		checkOutputs('D', r, [{ domain: dropSite, change: 'dropped', tool: TOOL }]);
		const c = r.enriched.find((e) => e.domain === dropSite);
		check(/missing on two runs in a row|HTTP Archive crawl|Real Data check/.test(c?.evidence || ''), `D: the drop says why it counts ("${c?.evidence}")`);
		const inList = r.listRows.some((x) => low(x.domain) === dropSite);
		if (!inList) check(c?.decision_maker === '' && c?.email === '', `D: ${dropSite} is not in the ${TOOL} list, so no contact is invented`);
	});

	// E: nothing changed since D (the dead domain left out). State is saved, nothing is sent, no history is asked.
	await setRows(testId, nextRows(D).filter((row) => !row.domain.includes(BAD_DOMAIN)));
	await runCase('E-no-change', testId, tracked, (r) => {
		checkState('E', r, tracked);
		check(r.history.length === 0, `E: no dated history asked (got ${r.history.length})`);
		check(r.events.length === 0, 'E: no change items');
		checkOutputs('E', r, []);
	});

	// F: wrong API key. Every lookup fails; the digest says so, state is kept, nothing is logged.
	const rowsF = nextRows(D).slice(0, 2);
	const badId = await importWf(testCopy('Template 4 test copy (wrong key)', badCred, rowsF, base));
	await runCase('F-wrong-key', badId, tracked, (r) => {
		check(r.lookups.length === 0 && r.failedNotes.length === 2, `F: both lookups failed (${r.failedNotes.length})`);
		check(r.failedNotes.every((f) => /auth|key|401/i.test(f.error_message)), `F: the reason names the key (${r.failedNotes.map((f) => f.error_message).join(' | ')})`);
		checkState('F', r, tracked);
		check(r.state.every((s, i) => s.tools_seen === rowsF[i].tools_seen && s.last_checked === rowsF[i].last_checked), 'F: saved state is unchanged for accounts that failed');
		check(!r.nodesRun.includes(LIST), 'F: no company list is bought when nothing changed');
		checkOutputs('F', r, []);
		check(r.slack[0]?.subject === 'Could not check 2 target accounts', `F: digest subject "${r.slack[0]?.subject}"`);
	});

	// The test copy can be published with its Schedule trigger.
	try {
		const cur = await rest('GET', `/rest/workflows/${testId}`);
		await rest('POST', `/rest/workflows/${testId}/activate`, { versionId: cur.versionId });
		const back = await rest('GET', `/rest/workflows/${testId}`);
		check(back.active === true || !!back.activeVersionId, 'test copy publishes with the weekly Schedule trigger');
		await rest('POST', `/rest/workflows/${testId}/deactivate`, {}).catch(() => {});
	} catch (e) {
		check(false, `publish with the Schedule trigger: ${String(e.message || e).slice(0, 200)}`);
	}

	// The workflow compares the key's usage before and after the run with expected_lookups.txt: the usage the API
	// itself reported after the last answer, minus the usage before the run. Pricing is logged next to it.
	const before = JSON.parse(fs.readFileSync(path.join(OUT, 'usage_before.json'), 'utf8')).used;
	const counted = (results.maxUsedAfter ?? before) - before;
	results.usageBefore = before;
	results.lookupsCounted = counted;
	check(counted > 0 && counted <= results.charged, `key usage moved ${counted} lookups, at most the ${results.charged} charged by price`);
	fs.writeFileSync(path.join(OUT, 'expected_lookups.txt'), String(counted));
	log(`lookups by price: ${results.charged}; key usage counter moved: ${counted}`);

	// Canvas screenshots of the clean import for the template image (skipped with SKIP_SHOTS=1, for hosts without a browser).
	if (process.env.SKIP_SHOTS === '1') {
		log(`screenshots skipped; clean import is workflow ${cleanId}`);
		return;
	}
	const { chromium } = await import('playwright');
	const browser = await chromium.launch({ headless: true });
	async function canvasShot(scale, file) {
		const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: scale, baseURL: BASE });
		const page = await ctx.newPage();
		await page.goto('/signin');
		await page.getByLabel('Email').fill(EMAIL);
		await page.getByLabel('Password').fill(PASSWORD);
		await page.getByRole('button', { name: /sign in/i }).click();
		await page.waitForURL((u) => !u.pathname.startsWith('/signin'), { timeout: 30000 });
		await page.goto(`/workflow/${cleanId}`);
		await page.locator('[data-test-id="canvas-node"]').first().waitFor({ state: 'visible', timeout: 30000 });
		await sleep(2500);
		const b = page.getByRole('button', { name: /^(Skip|Got it|Dismiss|Maybe later|Not now|Close)$/i }).first();
		if (await b.isVisible().catch(() => false)) await b.click().catch(() => {});
		await page.keyboard.press('Escape').catch(() => {});
		const fit = page.getByTestId('zoom-to-fit').first();
		if (await fit.isVisible().catch(() => false)) await fit.click();
		else await page.keyboard.press('1');
		await sleep(1500);
		await page.mouse.move(900, 40);
		await page.screenshot({ path: path.join(OUT, file) });
		await ctx.close();
		log(`saved ${file}`);
	}
	try {
		await canvasShot(1, 'canvas-1280x720.png');
		await canvasShot(2, 'canvas-2560x1440.png');
	} catch (e) {
		check(false, `canvas screenshot: ${String(e.message || e).split('\n')[0]}`);
	}
	await browser.close();
}

try {
	await main();
} catch (e) {
	check(false, `test crashed: ${String(e.message || e).split('\n')[0]}`);
}
// The key's usage counter can lag behind the charges, so the final usage read waits 75 s after the last lookup.
if (results.lastLookupAt) {
	const wait = 75000 - (Date.now() - results.lastLookupAt);
	if (wait > 0) {
		log(`waiting ${Math.round(wait / 1000)}s so the usage counter catches up`);
		await sleep(wait);
	}
}
results.failures = failures;
fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2));
log(`done; failures: ${failures.length}`);
for (const f of failures) log(`FAILURE ${f}`);
process.exitCode = failures.length ? 2 : 0;
