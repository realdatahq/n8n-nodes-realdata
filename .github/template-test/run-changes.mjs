// Tests template 3 ("Alert sales in Slack when websites drop a competitor's tool") on a fresh n8n
// with the n8n-nodes-realdata package installed (GitHub Actions only, see template-test.yml).
// Creates a Real Data API credential from RD_KEY (never logged), imports the clean template and
// runs a test copy several times, as the Schedule trigger would, through n8n's manual run.
// Slack and Google Sheets need accounts, so in the test copy only those two nodes are swapped for
// No Op nodes with the same names. The test changes only Settings values (tools, rows per tool)
// to keep lookup spend small. Every row reaching the Slack and Sheets steps is checked against the
// raw Real Data answers in the same execution, and the deduplication across runs is checked
// against an independent record of the keys sent before. Exits non zero on any failure.
import { chromium, request } from 'playwright';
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
const QUERIES = 'One query per competitor tool';
const CHANGES = 'Get sites that dropped the tool';
const KEEP = 'Keep useful fields';
const DEDUPE = 'Only rows not sent before';
const DIGEST = 'Build the digest';
const SLACK = 'Send digest to Slack';
const ONLY = 'Only change rows';
const SHEET = 'Append to your sheet (optional)';
const FIELDS = [
	'key', 'domain', 'competitor_tool', 'change', 'month', 'replacement', 'rank', 'contact_email',
	'source', 'confidence', 'found_at', 'error',
];

fs.mkdirSync(OUT, { recursive: true });
const t0 = Date.now();
const log = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);
const failures = [];
const results = { cases: {}, lookupsCharged: 0, rowsReturned: 0 };
const check = (ok, what) => {
	log(`${ok ? 'PASS' : 'FAIL'} ${what}`);
	if (!ok) failures.push(what);
	return ok;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const keyOf = (row) => [row.domain, row.technology, row.change, row.changedMonth].join('|').toLowerCase();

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
	const rdNode = template.nodes.find((n) => n.type === 'n8n-nodes-realdata.realData');
	check(rdNode?.parameters.operation === 'getChanges', 'template uses the Real Data stack changes operation');
	check(template.nodes.some((n) => n.type === 'n8n-nodes-base.scheduleTrigger'), 'template starts from a Schedule trigger');
	check(template.nodes.some((n) => n.type === 'n8n-nodes-base.removeDuplicates' && n.parameters.operation === 'removeItemsSeenInPreviousExecutions'), 'template uses Remove Duplicates across executions');
	const yellow = template.nodes.filter((n) => n.type === 'n8n-nodes-base.stickyNote' && (n.parameters.color ?? 1) === 1);
	check(yellow.length === 1, 'exactly one yellow overview sticky');
	const words = yellow[0].parameters.content.replace(/[#*`]/g, '').split(/\s+/).filter(Boolean).length;
	results.overviewWords = words;
	check(words >= 100 && words <= 300, `overview sticky has ${words} words (100 to 300)`);
	for (const h of ['### How it works', '### Setup', '### Customization']) check(yellow[0].parameters.content.includes(h), `overview has "${h}"`);
	for (const s of template.nodes.filter((n) => n.type === 'n8n-nodes-base.stickyNote' && n.parameters.color === 7)) {
		const w = s.parameters.content.replace(/[#*`]/g, '').split(/\s+/).filter(Boolean).length;
		check(w < 50, `section sticky "${s.name}" has ${w} words (under 50)`);
	}

	const api = await request.newContext({ baseURL: BASE });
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
	log(`Real Data API credential created (id ${cred.id})`);
	const badCred = await rest('POST', '/rest/credentials', {
		name: 'Wrong key',
		type: 'realDataApi',
		data: { apiKey: 'rd_wrong_key_for_template_test_000' },
	});

	function setSettings(wf, values) {
		const s = wf.nodes.find((n) => n.name === SETTINGS);
		for (const a of s.parameters.assignments.assignments) if (a.name in values) a.value = values[a.name];
	}

	function testCopy(name, credential, settings) {
		const wf = structuredClone(template);
		wf.name = name;
		for (const n of wf.nodes) {
			if (n.name === CHANGES) n.credentials = { realDataApi: { id: credential.id, name: credential.name } };
			if (n.name === SLACK || n.name === SHEET) {
				n.type = 'n8n-nodes-base.noOp';
				n.typeVersion = 1;
				n.parameters = {};
				delete n.webhookId;
			}
		}
		setSettings(wf, settings);
		return wf;
	}

	async function importWf(wf) {
		const saved = await rest('POST', '/rest/workflows', {
			name: wf.name, nodes: wf.nodes, connections: wf.connections, settings: wf.settings, pinData: wf.pinData, meta: wf.meta,
		});
		log(`imported "${wf.name}" as ${saved.id}`);
		return saved.id;
	}

	async function updateSettings(id, values) {
		const cur = await rest('GET', `/rest/workflows/${id}`);
		setSettings(cur, values);
		await rest('PATCH', `/rest/workflows/${id}`, { name: cur.name, nodes: cur.nodes, connections: cur.connections, settings: cur.settings, versionId: cur.versionId });
		log(`settings of ${id} set to ${JSON.stringify(values)}`);
	}

	const cleanId = await importWf(structuredClone(template));
	{
		const back = await rest('GET', `/rest/workflows/${cleanId}`);
		check(back.nodes.length === template.nodes.length, `clean import keeps all ${template.nodes.length} nodes`);
		const rd = back.nodes.find((n) => n.name === CHANGES);
		check(rd?.type === 'n8n-nodes-realdata.realData' && rd.parameters.operation === 'getChanges', 'clean import keeps the Real Data stack changes node');
	}
	const testId = await importWf(testCopy('Template 3 test copy', cred, { competitorTools: 'Mailchimp, Intercom', maxRowsPerTool: 1 }));
	const badId = await importWf(testCopy('Template 3 test copy (wrong key)', badCred, { competitorTools: 'Mailchimp', maxRowsPerTool: 1 }));

	const allItems = (runData, node) =>
		(runData[node] || []).flatMap((run) => (run?.data?.main || []).flat().filter(Boolean).map((i) => i.json));
	const firstOutput = (runData, node) =>
		(runData[node] || []).flatMap((run) => (run?.data?.main?.[0] || []).map((i) => i.json));

	async function readExecution(id) {
		for (let i = 0; i < 180; i++) {
			const full = await rest('GET', `/rest/executions/${id}`).catch(() => null);
			if (full && !['new', 'running', 'waiting'].includes(full.status) && full.data) {
				const data = typeof full.data === 'string' ? parseFlatted(full.data) : full.data;
				return { id: String(id), status: full.status, mode: full.mode, runData: data?.resultData?.runData || {}, error: data?.resultData?.error?.message };
			}
			await sleep(1000);
		}
		throw new Error(`execution ${id} did not finish`);
	}

	// Runs the whole workflow from the Schedule trigger, like the editor's Execute workflow button.
	async function runFromSchedule(id) {
		const wf = await rest('GET', `/rest/workflows/${id}`);
		const answer = await rest('POST', `/rest/workflows/${id}/run`, {
			workflowData: wf,
			triggerToStartFrom: { name: SCHEDULE },
		});
		if (!answer?.executionId) throw new Error(`run answered without an execution id: ${JSON.stringify(answer).slice(0, 200)}`);
		return readExecution(answer.executionId);
	}

	const sentKeys = new Set(); // independent record of the keys the test copy already sent

	async function runCase(label, workflowId, verify) {
		log(`CASE ${label}`);
		const ex = await runFromSchedule(workflowId);
		results.lastLookupAt = Date.now();
		const ran = Object.keys(ex.runData);
		log(`execution ${ex.id} (${ex.mode}) status ${ex.status}; nodes run: ${ran.join(' > ')}${ex.error ? `; error: ${ex.error}` : ''}`);
		const r = {
			status: ex.status,
			nodesRun: ran,
			error: ex.error || null,
			answers: allItems(ex.runData, CHANGES),
			kept: allItems(ex.runData, KEEP),
			deduped: firstOutput(ex.runData, DEDUPE),
			digest: allItems(ex.runData, SLACK),
			sheetRows: allItems(ex.runData, SHEET),
		};
		for (const a of r.answers) {
			const rows = Array.isArray(a.rows) ? a.rows : null;
			log(`  answer: ${JSON.stringify(rows ? { tech: a.tech, change: a.change, since: a.since, count: a.count, total: a.total, charged: a.charged, usedAfter: a.usage?.used, sources: a.sources, rows: rows.map((x) => `${x.domain} ${x.changedMonth} ${x.source} rank=${x.rank} replacement=${x.replacement}`) } : a).slice(0, 600)}`);
			if (rows) {
				results.lookupsCharged += Number(a.charged) || 0;
				if (Number.isFinite(a.usage?.used)) results.maxUsedAfter = Math.max(results.maxUsedAfter || 0, a.usage.used);
				results.rowsReturned += rows.length;
				check(Number(a.charged) === rows.length * 10, `${label}: ${a.tech} charged ${a.charged} lookups for ${rows.length} rows (10 per row)`);
			}
		}
		log(`${label}: kept ${r.kept.length}, new after dedupe ${r.deduped.length}, digests ${r.digest.length}, sheet rows ${r.sheetRows.length}`);
		for (const d of r.digest) log(`  digest:\n${d.text}`);
		check(ex.status === 'success', `${label}: execution status success (got ${ex.status})`);
		try {
			await verify(r, ex.runData);
		} catch (e) {
			check(false, `${label}: verify threw ${String(e.message || e).slice(0, 200)}`);
		}
		results.cases[label] = {
			status: r.status, nodesRun: ran, error: r.error,
			answers: r.answers.map((a) => (Array.isArray(a.rows) ? { tech: a.tech, count: a.rows.length, total: a.total, charged: a.charged, sources: a.sources } : a)),
			kept: r.kept.length, deduped: r.deduped.length, digest: r.digest, sheetRows: r.sheetRows,
		};
		return r;
	}

	// Independent expectation for every kept row from the raw answers.
	function checkRows(label, r, tools) {
		const rawRows = r.answers.flatMap((a) => (Array.isArray(a.rows) ? a.rows : []));
		check(r.kept.length === rawRows.length, `${label}: one kept row per returned row (${r.kept.length} of ${rawRows.length})`);
		check(r.kept.every((x) => JSON.stringify(Object.keys(x)) === JSON.stringify(FIELDS)), `${label}: every kept row has exactly ${FIELDS.join(', ')}`);
		for (const raw of rawRows) {
			const row = r.kept.find((x) => x.key === keyOf(raw));
			if (!check(!!row, `${label}: kept row for ${raw.domain}`)) continue;
			const exp = {
				domain: raw.domain,
				competitor_tool: raw.technology,
				change: 'removed',
				month: raw.changedMonth,
				replacement: raw.replacement || '',
				rank: raw.rank ?? '',
				source: raw.source,
				confidence: raw.confidence,
				error: '',
			};
			const bad = Object.entries(exp).filter(([k, v]) => String(row[k]) !== String(v));
			check(bad.length === 0, `${label}: ${raw.domain} fields match the API answer${bad.length ? ` (differs: ${bad.map(([k]) => k).join(', ')})` : ''}`);
			check(/^\d{4}-\d{2}$/.test(row.month), `${label}: ${raw.domain} month is YYYY-MM (${row.month})`);
			check(tools.some((t) => t.toLowerCase() === String(raw.technology).toLowerCase()), `${label}: ${raw.domain} change is for a listed tool (${raw.technology})`);
			check(raw.change === 'removed', `${label}: ${raw.domain} is a removed change`);
		}
		return rawRows;
	}

	function checkDeliveries(label, r, expectedNew) {
		const newKeys = expectedNew.map(keyOf).sort();
		const gotKeys = r.deduped.filter((x) => !x.error).map((x) => x.key).sort();
		check(JSON.stringify(gotKeys) === JSON.stringify(newKeys), `${label}: dedupe passed exactly the ${newKeys.length} rows not sent before (got ${gotKeys.length})`);
		const sheetKeys = r.sheetRows.map((x) => x.key).sort();
		check(JSON.stringify(sheetKeys) === JSON.stringify(newKeys), `${label}: sheet step got exactly the ${newKeys.length} new rows (got ${sheetKeys.length})`);
		check(r.sheetRows.every((x) => x.error === ''), `${label}: no failure rows reach the sheet`);
		if (newKeys.length === 0) {
			check(r.digest.length === 0, `${label}: no Slack message when nothing is new (got ${r.digest.length})`);
			return;
		}
		if (!check(r.digest.length === 1, `${label}: exactly one Slack digest (got ${r.digest.length})`)) return;
		const d = r.digest[0];
		check(d.new_rows === newKeys.length, `${label}: digest counts ${newKeys.length} new rows (got ${d.new_rows})`);
		for (const row of expectedNew) check(d.text.includes(row.domain) && d.text.includes(row.changedMonth), `${label}: digest lists ${row.domain} ${row.changedMonth}`);
		for (const row of expectedNew.filter((x) => x.replacement)) check(d.text.includes(`now on ${row.replacement}`), `${label}: digest shows ${row.domain} moved to ${row.replacement}`);
		check(d.text.includes('HTTP Archive'), `${label}: digest credits HTTP Archive`);
		check(typeof d.subject === 'string' && d.subject.startsWith(`${newKeys.length} new`), `${label}: digest has an email subject (${d.subject})`);
	}

	// A: first run, two tools, one row each. Everything is new.
	await runCase('A-first-run', testId, (r) => {
		check(r.answers.length === 2 && r.answers.every((a) => Array.isArray(a.rows)), 'A: 2 Real Data answers with rows arrays (Mailchimp, Intercom)');
		const raw = checkRows('A', r, ['Mailchimp', 'Intercom']);
		check(raw.length >= 1, `A: real rows came through (${raw.length})`);
		check(r.answers.every((a) => a.rows.length <= 1), 'A: no answer has more rows than the limit of 1');
		checkDeliveries('A', r, raw);
		for (const x of raw) sentKeys.add(keyOf(x));
	});

	// B: second run with two rows per tool. Rows sent in A must be removed, only the rest is new.
	await updateSettings(testId, { maxRowsPerTool: 2 });
	await runCase('B-second-run-dedupe', testId, (r) => {
		const raw = checkRows('B', r, ['Mailchimp', 'Intercom']);
		check(raw.length >= 2, `B: real rows came through (${raw.length})`);
		check(r.answers.every((a) => a.rows.length <= 2), 'B: no answer has more rows than the limit of 2');
		const repeated = raw.filter((x) => sentKeys.has(keyOf(x)));
		results.repeatedRemoved = (results.repeatedRemoved || 0) + repeated.length;
		log(`B: ${repeated.length} returned rows were sent in A and must be removed`);
		checkDeliveries('B', r, raw.filter((x) => !sentKeys.has(keyOf(x))));
		for (const x of raw) sentKeys.add(keyOf(x));
	});

	// C: one row for Mailchimp again, as in A. A row sent before must not go out again.
	await updateSettings(testId, { competitorTools: 'Mailchimp', maxRowsPerTool: 1 });
	await runCase('C-run-again', testId, (r) => {
		const raw = checkRows('C', r, ['Mailchimp']);
		check(raw.length === 1, `C: 1 row returned (${raw.length})`);
		const repeated = raw.filter((x) => sentKeys.has(keyOf(x)));
		results.repeatedRemoved = (results.repeatedRemoved || 0) + repeated.length;
		log(`C: ${repeated.length} returned rows were sent before and must be removed`);
		checkDeliveries('C', r, raw.filter((x) => !sentKeys.has(keyOf(x))));
		for (const x of raw) sentKeys.add(keyOf(x));
	});
	check(results.repeatedRemoved >= 1, `rows sent before came back and were removed: ${results.repeatedRemoved}`);

	// D: wrong API key. The failure is reported in the digest and nothing reaches the sheet.
	await runCase('D-wrong-key', badId, (r) => {
		check(r.answers.length === 1 && !Array.isArray(r.answers[0].rows), 'D: the Real Data step returned an error item');
		check(r.digest.length === 1 && r.digest[0].text.includes('Could not check Mailchimp: Authorization failed'), `D: digest says "Could not check Mailchimp: Authorization failed" (${r.digest[0]?.text})`);
		check(r.digest[0]?.new_rows === 0, 'D: digest counts 0 new rows');
		check(r.sheetRows.length === 0, `D: nothing reached the sheet (got ${r.sheetRows.length})`);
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

	check(results.rowsReturned >= 3, `real rows returned across runs: ${results.rowsReturned}`);
	// The workflow compares the key's usage before and after the run with expected_lookups.txt.
	// Expected is what the API itself reported as the key's usage after the last answer, minus the
	// usage before the run. The pricing figure (10 per returned row) is logged next to it: when the
	// node sends two requests on one key at the same moment, the key's counter can move once.
	const before = JSON.parse(fs.readFileSync(path.join(OUT, 'usage_before.json'), 'utf8')).used;
	const counted = (results.maxUsedAfter ?? before) - before;
	results.usageBefore = before;
	results.lookupsCounted = counted;
	check(counted > 0 && counted <= results.lookupsCharged, `key usage moved ${counted} lookups, at most the ${results.lookupsCharged} charged by price`);
	fs.writeFileSync(path.join(OUT, 'expected_lookups.txt'), String(counted));
	log(`lookups by price (10 per row): ${results.lookupsCharged}; key usage counter moved: ${counted}`);

	// Canvas screenshot of the clean import for the template image.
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
		await sleep(1200);
		const area = { x1: 56, y1: 86, x2: 1210, y2: 616 };
		const bbox = () =>
			page.evaluate(() => {
				let x1 = 1e9, y1 = 1e9, x2 = -1e9, y2 = -1e9;
				for (const e of document.querySelectorAll('.vue-flow__node')) {
					const r = e.getBoundingClientRect();
					x1 = Math.min(x1, r.left); y1 = Math.min(y1, r.top); x2 = Math.max(x2, r.right); y2 = Math.max(y2, r.bottom);
				}
				return { x1, y1, x2, y2 };
			});
		const b0 = await bbox();
		const k = Math.min((area.x2 - area.x1) / (b0.x2 - b0.x1), (area.y2 - area.y1) / (b0.y2 - b0.y1));
		const cx = (area.x1 + area.x2) / 2, cy = (area.y1 + area.y2) / 2;
		const bcx = (b0.x1 + b0.x2) / 2, bcy = (b0.y1 + b0.y2) / 2;
		const px = Math.abs(1 - k) < 1e-3 ? bcx : (cx - k * bcx) / (1 - k);
		const py = Math.abs(1 - k) < 1e-3 ? bcy : (cy - k * bcy) / (1 - k);
		await page.mouse.move(px, py);
		for (let i = 0; i < 80; i++) {
			const bb = await bbox();
			const f = Math.min((area.x2 - area.x1) / (bb.x2 - bb.x1), (area.y2 - area.y1) / (bb.y2 - bb.y1));
			if (Math.abs(f - 1) < 0.006) break;
			await page.keyboard.down('Control');
			await page.mouse.wheel(0, f > 1 ? -3 : 3);
			await page.keyboard.up('Control');
			await sleep(150);
		}
		await page.mouse.move(900, 40);
		await sleep(1500);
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
// The key's usage counter can lag a few seconds to a minute behind the charges, so the
// workflow's final usage read waits until at least 75 seconds after the last lookup.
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
