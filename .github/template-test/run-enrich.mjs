// Tests template 2 ("Enrich new CRM leads with their tech stack") on a fresh n8n with the
// n8n-nodes-realdata package installed (GitHub Actions only, see template-test.yml).
// Creates a Real Data API credential from RD_KEY (never logged), imports the clean template,
// posts real leads to the production webhook and checks the rows that reach the Google Sheets
// step against an independent implementation of the documented rules, using the raw Real Data
// answers from the execution data. Google Sheets needs an account, so in the test copy only that
// node is swapped for a No Op node with the same name. Exits non zero on any failure.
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

const WEBHOOK = 'Receive new lead';
const FIND = 'Find company domain';
const LOOKUP = 'Look up tech stack';
const PICK = 'Pick key technologies';
const SHEET = 'Save lead to your sheet';
const FIELDS = [
	'lead', 'email', 'company_domain', 'status', 'email_provider', 'crm', 'ecommerce_platform',
	'email_marketing', 'analytics', 'technology_count', 'technologies', 'updated_at',
];
const GROUPS = {
	crm: ['CRM'],
	ecommerce_platform: ['Ecommerce'],
	email_marketing: ['Email marketing', 'Marketing automation'],
	analytics: ['Analytics'],
};

fs.mkdirSync(OUT, { recursive: true });
const t0 = Date.now();
const log = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);
const failures = [];
const results = { cases: {}, successfulLookups: 0 };
const check = (ok, what) => {
	log(`${ok ? 'PASS' : 'FAIL'} ${what}`);
	if (!ok) failures.push(what);
	return ok;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
	check(template.nodes.some((n) => n.type === 'n8n-nodes-realdata.realData'), 'template uses the Real Data node');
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

	// The community node must be loaded, otherwise the import keeps an unknown node.
	const types = await rest('GET', '/types/nodes.json').catch(() => null);
	if (types) check(JSON.stringify(types).includes('n8n-nodes-realdata.realData'), 'n8n loaded the Real Data node');

	const cred = await rest('POST', '/rest/credentials', { name: 'Real Data key', type: 'realDataApi', data: { apiKey: KEY } });
	log(`Real Data API credential created (id ${cred.id})`);
	const badCred = await rest('POST', '/rest/credentials', {
		name: 'Wrong key',
		type: 'realDataApi',
		data: { apiKey: 'rd_wrong_key_for_template_test_000' },
	});

	function testCopy(name, webhookPath, credential) {
		const wf = structuredClone(template);
		wf.name = name;
		for (const n of wf.nodes) {
			if (n.name === WEBHOOK) n.parameters.path = webhookPath;
			if (n.name === LOOKUP) n.credentials = { realDataApi: { id: credential.id, name: credential.name } };
			if (n.name === SHEET) {
				n.type = 'n8n-nodes-base.noOp';
				n.typeVersion = 1;
				n.parameters = {};
			}
			if (n.webhookId) n.webhookId = crypto.randomUUID();
		}
		return wf;
	}

	async function importWf(wf, activate) {
		const saved = await rest('POST', '/rest/workflows', {
			name: wf.name, nodes: wf.nodes, connections: wf.connections, settings: wf.settings, pinData: wf.pinData, meta: wf.meta,
		});
		if (activate) await rest('POST', `/rest/workflows/${saved.id}/activate`, { versionId: saved.versionId });
		log(`imported "${wf.name}" as ${saved.id}${activate ? ' and activated' : ''}`);
		return saved.id;
	}

	const cleanId = await importWf(structuredClone(template), false);
	{
		const back = await rest('GET', `/rest/workflows/${cleanId}`);
		check(back.nodes.length === template.nodes.length, `clean import keeps all ${template.nodes.length} nodes`);
		const rd = back.nodes.find((n) => n.name === LOOKUP);
		check(rd?.type === 'n8n-nodes-realdata.realData' && rd.parameters.operation === 'lookup', 'clean import keeps the Real Data lookup');
	}
	const testId = await importWf(testCopy('Template 2 test copy', 'enrich-test', cred), true);
	const badId = await importWf(testCopy('Template 2 test copy (wrong key)', 'enrich-test-wrong-key', badCred), true);

	const seen = new Map();
	const runsOf = (runData, node) => runData[node] || [];
	const allItems = (runData, node) =>
		runsOf(runData, node).flatMap((run) => (run?.data?.main || []).flat().filter(Boolean).map((i) => i.json));

	async function waitExecution(workflowId, before) {
		for (let i = 0; i < 120; i++) {
			const list = await rest('GET', `/rest/executions?filter=${encodeURIComponent(JSON.stringify({ workflowId }))}&limit=10`);
			const rows = (list.results || list || []).filter((e) => !before.has(String(e.id)));
			const done = rows.find((e) => !['new', 'running', 'waiting'].includes(e.status));
			if (done) {
				const full = await rest('GET', `/rest/executions/${done.id}`);
				const data = typeof full.data === 'string' ? parseFlatted(full.data) : full.data;
				return { id: String(done.id), status: full.status, runData: data?.resultData?.runData || {}, error: data?.resultData?.error?.message };
			}
			await sleep(1000);
		}
		throw new Error('no finished execution found');
	}

	async function runCase(label, workflowId, webhookPath, body, verify) {
		log(`CASE ${label}: ${JSON.stringify(body)}`);
		if (!seen.has(workflowId)) seen.set(workflowId, new Set());
		const before = seen.get(workflowId);
		const list = await rest('GET', `/rest/executions?filter=${encodeURIComponent(JSON.stringify({ workflowId }))}&limit=50`);
		for (const e of list.results || []) before.add(String(e.id));
		const res = await api.post(`/webhook/${webhookPath}`, { data: body, headers: { 'content-type': 'application/json' } });
		const answer = await res.text();
		log(`webhook answered ${res.status()}: ${answer.slice(0, 120)}`);
		check(res.status() === 200, `${label}: webhook answered 200`);
		const ex = await waitExecution(workflowId, before);
		before.add(ex.id);
		const ran = Object.keys(ex.runData);
		log(`execution ${ex.id} status ${ex.status}; nodes run: ${ran.join(' > ')}${ex.error ? `; error: ${ex.error}` : ''}`);
		const r = { body, status: ex.status, nodesRun: ran, error: ex.error || null };
		r.rows = allItems(ex.runData, SHEET);
		r.answers = allItems(ex.runData, LOOKUP);
		log(`${label}: rows reaching "${SHEET}": ${r.rows.length}; Real Data answers: ${r.answers.length}`);
		for (const row of r.rows) {
			log(`  row: ${JSON.stringify({ ...row, technologies: `${String(row.technologies).slice(0, 80)}${String(row.technologies).length > 80 ? '...' : ''}` })}`);
		}
		for (const a of r.answers) {
			log(`  answer: ${JSON.stringify(a.technologies ? { domain: a.domain, technologyCount: a.technologyCount, emailProvider: a.email?.provider, categories: Object.keys(a.categories || {}) } : a).slice(0, 400)}`);
		}
		check(ex.status === 'success', `${label}: execution status success (got ${ex.status})`);
		try {
			await verify(r, ex.runData);
		} catch (e) {
			check(false, `${label}: verify threw ${String(e.message || e).slice(0, 200)}`);
		}
		results.cases[label] = { ...r, answers: r.answers.map((a) => (a.technologies ? { domain: a.domain, technologyCount: a.technologyCount } : a)) };
		return r;
	}

	// Independent expectation for one enriched row from the raw Real Data answer.
	function expectedEnriched(answer) {
		const byCat = Object.fromEntries(Object.entries(answer.categories || {}).map(([k, v]) => [k.toLowerCase(), v]));
		const pick = (cats) => [...new Set(cats.flatMap((c) => byCat[c.toLowerCase()] || []))].join(', ');
		return {
			status: 'enriched',
			email_provider: answer.email?.provider || '',
			crm: pick(GROUPS.crm),
			ecommerce_platform: pick(GROUPS.ecommerce_platform),
			email_marketing: pick(GROUPS.email_marketing),
			analytics: pick(GROUPS.analytics),
			technology_count: answer.technologyCount ?? answer.technologies.length,
			technologies: answer.technologies.map((t) => t.name).join(', '),
		};
	}

	function checkShape(label, rows) {
		check(rows.every((x) => JSON.stringify(Object.keys(x)) === JSON.stringify(FIELDS)), `${label}: every row has exactly ${FIELDS.join(', ')}`);
	}

	function checkEnrichedRow(label, row, answers, domain, lead) {
		if (!check(!!row, `${label}: a row for ${lead}`)) return;
		check(row.company_domain === domain, `${label}: ${lead} company_domain is ${domain} (got ${row.company_domain})`);
		const answer = answers.find((a) => a.domain === domain && Array.isArray(a.technologies));
		if (!check(!!answer, `${label}: Real Data answered with technologies for ${domain}`)) return;
		results.successfulLookups += 1;
		const exp = expectedEnriched(answer);
		for (const [k, v] of Object.entries(exp)) check(String(row[k]) === String(v), `${label}: ${lead} ${k} matches the API answer (${String(v).slice(0, 60)})`);
		check(Number(row.technology_count) > 0 && row.technologies.length > 0, `${label}: ${lead} has technologies (${row.technology_count})`);
		check(!!row.email_provider, `${label}: ${lead} has an email provider (${row.email_provider})`);
		check(!Number.isNaN(Date.parse(row.updated_at)), `${label}: ${lead} has a valid updated_at`);
	}

	// A: one lead from a typical CRM webhook.
	await runCase('A-single-lead', testId, 'enrich-test', { email: 'Alex.Test@allbirds.com', name: 'Alex Test' }, (r) => {
		check(r.rows.length === 1, `A: 1 row (got ${r.rows.length})`);
		checkShape('A', r.rows);
		check(r.rows[0]?.lead === 'alex.test@allbirds.com', 'A: lead is the lowercased email');
		checkEnrichedRow('A', r.rows[0], r.answers, 'allbirds.com', 'alex.test@allbirds.com');
	});

	// B: a list of leads covering every branch.
	await runCase(
		'B-batch-every-branch',
		testId,
		'enrich-test',
		{
			leads: [
				{ email: 'sam.test@gmail.com', website: 'https://www.Linear.app/pricing' },
				{ email: 'pat.test@gmail.com' },
				{ name: 'No contact details' },
				{ email: 'kim.test@nosuchcompany-zz9.invalid' },
			],
		},
		(r) => {
			check(r.rows.length === 4, `B: 4 rows, one per lead (got ${r.rows.length})`);
			checkShape('B', r.rows);
			const by = (lead) => r.rows.find((x) => x.lead === lead);
			checkEnrichedRow('B', by('sam.test@gmail.com'), r.answers, 'linear.app', 'sam.test@gmail.com (website wins over a personal email)');
			const pat = by('pat.test@gmail.com');
			check(pat?.status === 'skipped (personal email domain)' && pat.company_domain === '', 'B: personal email domain lead saved as skipped, no domain');
			const none = r.rows.find((x) => x.lead === '');
			check(none?.status === 'skipped (no email or website)', 'B: lead without email or website saved as skipped');
			const kim = by('kim.test@nosuchcompany-zz9.invalid');
			check(kim?.status === 'lookup failed (Bad request)',`B: invalid domain saved as lookup failed (${kim?.status})`);
			check(kim?.technologies === '' && kim?.email_provider === '', 'B: failed lookup has empty technology columns');
			check(r.answers.length === 2, `B: exactly 2 lookups attempted, skipped leads used none (got ${r.answers.length})`);
		},
	);

	// C: HubSpot style contact properties.
	await runCase(
		'C-hubspot-style-contact',
		testId,
		'enrich-test',
		[{ properties: { email: { value: 'jo.test@klaviyo.com' }, firstname: { value: 'Jo' } } }],
		(r) => {
			check(r.rows.length === 1, `C: 1 row (got ${r.rows.length})`);
			checkShape('C', r.rows);
			checkEnrichedRow('C', r.rows[0], r.answers, 'klaviyo.com', 'jo.test@klaviyo.com');
		},
	);

	// D: empty body ends after the domain step and saves nothing.
	await runCase('D-empty-body', testId, 'enrich-test', {}, (r, rd) => {
		check(r.rows.length === 0 && !rd[SHEET], 'D: nothing reached the sheet step');
		check(!rd[LOOKUP], 'D: no lookup attempted');
	});

	// E: wrong API key keeps the lead with the reason instead of stopping the run.
	await runCase('E-wrong-key', badId, 'enrich-test-wrong-key', { email: 'lee.test@notion.so' }, (r) => {
		check(r.rows.length === 1, `E: 1 row (got ${r.rows.length})`);
		checkShape('E', r.rows);
		check(r.rows[0]?.status === 'lookup failed (Authorization failed)',`E: saved as lookup failed (${r.rows[0]?.status})`);
		check(r.rows[0]?.company_domain === 'notion.so', 'E: company domain still saved');
	});

	check(results.successfulLookups === 3, `3 successful lookups seen in execution data (got ${results.successfulLookups})`);
	fs.writeFileSync(path.join(OUT, 'expected_lookups.txt'), String(results.successfulLookups));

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
results.failures = failures;
fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2));
log(`done; failures: ${failures.length}`);
for (const f of failures) log(`FAILURE ${f}`);
process.exitCode = failures.length ? 2 : 0;
