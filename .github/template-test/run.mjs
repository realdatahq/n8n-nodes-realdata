// Tests the n8n template in .github/templates on a fresh n8n instance (GitHub Actions only,
// see .github/workflows/template-test.yml). Creates the Header Auth credential from RD_KEY
// (never logged), imports the template through the REST API, submits the real form with a
// browser and checks what reaches the Google Sheets step. Google Sheets needs an account, so
// in the test copy only that node is swapped for a No Op node with the same name.
import { chromium, request } from 'playwright';
import { parse as parseFlatted } from 'flatted';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const BASE = process.env.N8N_URL || 'http://localhost:5678';
const OUT = process.env.OUT_DIR || 'out';
const KEY = process.env.RD_KEY || '';
const EMAIL = process.env.OWNER_EMAIL;
const PASSWORD = process.env.OWNER_PASSWORD;
const TEMPLATE = process.env.TEMPLATE;
const MOCK_PORT = Number(process.env.MOCK_PORT || '8999');

const FORM = 'Ask for a technology';
const GET_LIST = 'Get company list link';
const READ = 'Read CSV rows';
const FILTER = 'Filter, sort and keep top rows';
const SHEET = 'Append leads to your sheet';
const FIELDS = ['domain', 'rank', 'country', 'contact_email', 'other_tools', 'list_date'];

fs.mkdirSync(path.join(OUT, 'shots'), { recursive: true });
const t0 = Date.now();
const log = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);
const failures = [];
const results = { cases: {} };
const check = (ok, what) => {
	log(`${ok ? 'PASS' : 'FAIL'} ${what}`);
	if (!ok) failures.push(what);
	return ok;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!KEY) throw new Error('RD_KEY is empty');
const template = JSON.parse(fs.readFileSync(TEMPLATE, 'utf8'));

// Clean template checks (what gets pasted into the portal).
{
	const raw = fs.readFileSync(TEMPLATE, 'utf8');
	const credNodes = template.nodes.filter((n) => n.credentials);
	check(credNodes.length === 0, 'template has no credential references');
	check(!/rd_[a-z0-9]{10,}|x-api-key"\s*:\s*"rd_/i.test(raw), 'template has no API key');
	check(Object.keys(template.pinData || {}).length === 0, 'template has no pinned data');
	check(!/@(gmail|outlook|yahoo|realdatahq)\./i.test(raw), 'template has no personal email');
	check(!/spreadsheets\/d\/(?!YOUR_SHEET_ID)[A-Za-z0-9_-]{20,}/.test(raw), 'template has no real spreadsheet id');
	check(!/\/webhook(-test)?\/|\/form(-test)?\/[a-z0-9-]+/i.test(raw.replace(/"path": "[^"]+"/, '')), 'template has no webhook or form URLs');
	const yellow = template.nodes.filter((n) => n.type === 'n8n-nodes-base.stickyNote' && (n.parameters.color ?? 1) === 1);
	check(yellow.length === 1, 'exactly one yellow overview sticky');
	const words = yellow[0].parameters.content.replace(/[#*`]/g, '').split(/\s+/).filter(Boolean).length;
	results.overviewWords = words;
	check(words >= 100 && words <= 300, `overview sticky has ${words} words (100 to 300)`);
	for (const h of ['### How it works', '### Setup']) check(yellow[0].parameters.content.includes(h), `overview has "${h}"`);
	for (const s of template.nodes.filter((n) => n.type === 'n8n-nodes-base.stickyNote' && n.parameters.color === 7)) {
		const w = s.parameters.content.replace(/[#*`]/g, '').split(/\s+/).filter(Boolean).length;
		check(w < 50, `section sticky "${s.name}" has ${w} words (under 50)`);
	}
}

// Mock Real Data server for the out of lookups path (status 429). Never logs headers.
const mock = http.createServer((req, res) => {
	req.resume();
	req.on('end', () => {
		res.writeHead(429, { 'content-type': 'application/json' });
		res.end(JSON.stringify({ error: { code: 'not_enough_lookups', message: 'This list needs 120 lookups and the key has 0 left.' } }));
	});
});
await new Promise((r) => mock.listen(MOCK_PORT, '127.0.0.1', r));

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

const cred = await rest('POST', '/rest/credentials', {
	name: 'Real Data key',
	type: 'httpHeaderAuth',
	data: { name: 'x-api-key', value: KEY },
});
log(`Header Auth credential created (id ${cred.id})`);

function testCopy(name, formPath, mutate) {
	const wf = structuredClone(template);
	wf.name = name;
	for (const n of wf.nodes) {
		if (n.name === FORM) n.parameters.options.path = formPath;
		if (n.name === GET_LIST) n.credentials = { httpHeaderAuth: { id: cred.id, name: cred.name } };
		if (n.name === SHEET) {
			n.type = 'n8n-nodes-base.noOp';
			n.typeVersion = 1;
			n.parameters = {};
		}
		if (n.webhookId) n.webhookId = crypto.randomUUID();
	}
	if (mutate) mutate(wf);
	return wf;
}

async function importAndActivate(wf, activate = true) {
	const saved = await rest('POST', '/rest/workflows', {
		name: wf.name,
		nodes: wf.nodes,
		connections: wf.connections,
		settings: wf.settings,
		pinData: wf.pinData,
		meta: wf.meta,
	});
	if (activate) await rest('POST', `/rest/workflows/${saved.id}/activate`, { versionId: saved.versionId });
	log(`imported "${wf.name}" as ${saved.id}${activate ? ' and activated' : ''}`);
	return saved.id;
}

const cleanId = await importAndActivate(structuredClone(template), false);
{
	const back = await rest('GET', `/rest/workflows/${cleanId}`);
	check(back.nodes.length === template.nodes.length, `clean import keeps all ${template.nodes.length} nodes`);
}
const testId = await importAndActivate(testCopy('Template test copy', 'find-companies-test'));
const mockId = await importAndActivate(
	testCopy('Template test copy (429 mock)', 'find-companies-test-429', (wf) => {
		wf.nodes.find((n) => n.name === GET_LIST).parameters.url = `http://127.0.0.1:${MOCK_PORT}/api/lists/key`;
	}),
);

const browser = await chromium.launch({ headless: true });

const TITLES = ['Leads saved', 'No companies matched', 'Technology not found', 'No lookups left', 'Something went wrong'];

async function submitForm(label, formPath, values) {
	const ctx = await browser.newContext({ viewport: { width: 1000, height: 900 } });
	const page = await ctx.newPage();
	await page.goto(`${BASE}/form/${formPath}`);
	await page.getByLabel('Technology').fill(values.tech);
	if (values.countries) await page.getByLabel('Countries').fill(values.countries);
	await page.getByLabel('Only with contact email').selectOption(values.email);
	if (values.max) await page.getByLabel('Max rows').fill(values.max);
	await page.screenshot({ path: path.join(OUT, 'shots', `${label}-form.png`) });
	await page.getByRole('button', { name: 'Find companies' }).click();
	let text = '';
	for (let i = 0; i < 180; i++) {
		text = (await page.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
		if (TITLES.some((t) => text.includes(t))) break;
		await sleep(500);
	}
	await sleep(800);
	text = (await page.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
	await page.screenshot({ path: path.join(OUT, 'shots', `${label}-completion.png`) });
	await ctx.close();
	return text;
}

async function latestExecution(workflowId, after) {
	for (let i = 0; i < 60; i++) {
		const list = await rest('GET', `/rest/executions?filter=${encodeURIComponent(JSON.stringify({ workflowId }))}&limit=10`);
		const rows = (list.results || list || []).filter((e) => !after.has(String(e.id)));
		if (rows.length) {
			const id = String(rows[0].id);
			const full = await rest('GET', `/rest/executions/${id}`);
			const data = typeof full.data === 'string' ? parseFlatted(full.data) : full.data;
			return { id, status: full.status, runData: data?.resultData?.runData || {}, error: data?.resultData?.error?.message };
		}
		await sleep(1000);
	}
	throw new Error('no execution found');
}

const seen = new Map();
const outItems = (runData, node) => (runData[node]?.[0]?.data?.main || []).flat().filter(Boolean).map((i) => i.json);

// Independent implementation of the documented rules, to compare with the workflow output.
function expected(csvRows, { countries, email, max }) {
	const set = String(countries || '').split(',').map((c) => c.trim().toUpperCase()).filter(Boolean);
	const rankOf = (r) => (r.rank !== '' && r.rank != null && Number(r.rank) > 0 ? Number(r.rank) : Number.MAX_SAFE_INTEGER);
	const m = csvRows
		.filter((r) => r.domain)
		.filter((r) => !set.length || set.includes(String(r.country_guess || '').trim().toUpperCase()))
		.filter((r) => email !== 'Yes' || String(r.contact_email || '').includes('@'));
	m.sort((a, b) => rankOf(a) - rankOf(b));
	return { matched: m.length, rows: m.slice(0, Number(max) || 100) };
}

async function runCase(label, workflowId, formPath, values, verify) {
	log(`CASE ${label}: ${JSON.stringify(values)}`);
	if (!seen.has(workflowId)) seen.set(workflowId, new Set());
	const before = seen.get(workflowId);
	try {
		const list = await rest('GET', `/rest/executions?filter=${encodeURIComponent(JSON.stringify({ workflowId }))}&limit=50`);
		for (const e of list.results || []) before.add(String(e.id));
	} catch {}
	const page = await submitForm(label, formPath, values);
	log(`completion page: ${page.slice(0, 400)}`);
	const ex = await latestExecution(workflowId, before);
	before.add(ex.id);
	const ran = Object.keys(ex.runData);
	log(`execution ${ex.id} status ${ex.status}; nodes run: ${ran.join(' > ')}${ex.error ? `; error: ${ex.error}` : ''}`);
	const r = { values, page, status: ex.status, nodesRun: ran, error: ex.error || null };
	const listResp = outItems(ex.runData, GET_LIST)[0];
	if (listResp) {
		const body = listResp.body || {};
		r.api = {
			statusCode: listResp.statusCode,
			bodyKeys: Object.keys(body),
			tech: body.tech,
			slug: body.slug,
			rows: body.rows,
			date: body.date,
			charged: body.charged,
			usage: body.usage,
			errorCode: body.error?.code,
			hasSignedUrl: typeof body.url === 'string' && body.url.startsWith('https://'),
		};
		log(`API answer: ${JSON.stringify(r.api)}`);
	}
	try {
		await verify(r, ex.runData);
	} catch (e) {
		check(false, `${label}: verify threw ${String(e.message || e).slice(0, 200)}`);
	}
	results.cases[label] = r;
}

function verifyRows(label, r, runData, values) {
	const csv = outItems(runData, READ);
	const got = outItems(runData, SHEET);
	const exp = expected(csv, values);
	r.csvRows = csv.length;
	r.rowsAtSheet = got.length;
	r.expectedRows = exp.rows.length;
	r.matched = exp.matched;
	r.sample = got.slice(0, 3).map((x) => ({ ...x, contact_email: x.contact_email ? x.contact_email.replace(/^[^@]*/, '***') : '' }));
	r.countries = Object.entries(
		got.reduce((a, x) => ((a[x.country || '(none)'] = (a[x.country || '(none)'] || 0) + 1), a), {}),
	);
	log(`${label}: CSV rows ${csv.length}, matched ${exp.matched}, rows reaching "${SHEET}" ${got.length}, countries ${JSON.stringify(r.countries)}`);
	check(csv.length > 0, `${label}: CSV has rows`);
	check(got.length === exp.rows.length, `${label}: row count ${got.length} equals expected ${exp.rows.length}`);
	check(got.length <= (Number(values.max) || 100), `${label}: row count within max rows`);
	check(got.every((x) => JSON.stringify(Object.keys(x)) === JSON.stringify(FIELDS)), `${label}: every row has exactly ${FIELDS.join(', ')}`);
	check(JSON.stringify(got.map((x) => x.domain)) === JSON.stringify(exp.rows.map((x) => x.domain)), `${label}: same domains in the same order as the spec`);
	const ranks = got.map((x) => (x.rank === '' ? Number.MAX_SAFE_INTEGER : x.rank));
	check(ranks.every((v, i) => i === 0 || ranks[i - 1] <= v), `${label}: sorted by rank`);
	const set = String(values.countries || '').split(',').map((c) => c.trim().toUpperCase()).filter(Boolean);
	if (set.length) check(got.every((x) => set.includes(x.country)), `${label}: only countries ${set.join(',')}`);
	if (values.email === 'Yes') check(got.every((x) => x.contact_email.includes('@')), `${label}: every row has a contact email`);
	check(r.page.includes('Leads saved') && r.page.includes(`Saved ${got.length} companies`), `${label}: completion page says Saved ${got.length} companies`);
	check(r.page.includes(`${exp.matched} of ${csv.length} companies`), `${label}: completion page shows matched of total`);
	check(r.api?.charged === 0, `${label}: list charged 0 lookups (charged=${r.api?.charged})`);
	check(/has used \d+ lookups and has \d+ left/.test(r.page), `${label}: completion page shows lookups used and left`);
}

await runCase('A-powerreviews-defaults', testId, 'find-companies-test', { tech: 'PowerReviews', email: 'No' }, (r, rd) =>
	verifyRows('A', r, rd, { email: 'No' }),
);
await runCase('F-powerreviews-max-5', testId, 'find-companies-test', { tech: 'PowerReviews', email: 'No', max: '5' }, (r, rd) =>
	verifyRows('F', r, rd, { email: 'No', max: '5' }),
);
await runCase(
	'B-powerreviews-us-gb-email-10',
	testId,
	'find-companies-test',
	{ tech: 'PowerReviews', countries: 'us, GB', email: 'Yes', max: '10' },
	(r, rd) => verifyRows('B', r, rd, { countries: 'us, GB', email: 'Yes', max: '10' }),
);
await runCase('C-no-matches', testId, 'find-companies-test', { tech: 'PowerReviews', countries: 'ZZ', email: 'Yes', max: '5' }, (r, rd) => {
	check(r.page.includes('No companies matched'), 'C: completion page says No companies matched');
	check(outItems(rd, SHEET).length === 0 && !rd[SHEET], 'C: nothing reached the sheet step');
	check(r.api?.charged === 0, `C: list charged 0 lookups (charged=${r.api?.charged})`);
});
await runCase('D-unknown-technology', testId, 'find-companies-test', { tech: 'nosuchtool', email: 'No', max: '5' }, (r, rd) => {
	check(r.page.includes('Technology not found') && r.page.includes('nosuchtool'), 'D: friendly unknown technology page');
	check(r.api?.errorCode === 'unknown_list', `D: API code unknown_list (status ${r.api?.statusCode})`);
	check(!rd['Download the CSV'], 'D: CSV download not attempted');
});
await runCase('E-out-of-lookups-mock-429', mockId, 'find-companies-test-429', { tech: 'PowerReviews', email: 'No' }, (r, rd) => {
	check(r.page.includes('No lookups left') && r.page.includes('realdatahq.com/tech-stack-api#packs'), 'E: page shows how to buy lookups');
	check(r.api?.statusCode === 429, 'E: mock answered 429');
	check(!rd['Download the CSV'], 'E: CSV download not attempted');
});

// Canvas screenshot of the clean import for the template image.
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
	for (const name of [/^(Skip|Got it|Dismiss|Maybe later|Not now|Close)$/i]) {
		const b = page.getByRole('button', { name }).first();
		if (await b.isVisible().catch(() => false)) await b.click().catch(() => {});
	}
	await page.keyboard.press('Escape').catch(() => {});
	const fit = page.getByTestId('zoom-to-fit').first();
	if (await fit.isVisible().catch(() => false)) await fit.click();
	else await page.keyboard.press('1');
	await sleep(1200);
	// Zoom and pan so the notes and nodes fill the free canvas area (fit view leaves wide margins).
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
	// Zooming keeps the point under the mouse fixed, so pick the point that maps the current
	// box onto the target area, then zoom in small wheel steps until the box fills it.
	const b0 = await bbox();
	const k = Math.min((area.x2 - area.x1) / (b0.x2 - b0.x1), (area.y2 - area.y1) / (b0.y2 - b0.y1));
	const cx = (area.x1 + area.x2) / 2, cy = (area.y1 + area.y2) / 2;
	const bcx = (b0.x1 + b0.x2) / 2, bcy = (b0.y1 + b0.y2) / 2;
	const px = Math.abs(1 - k) < 1e-3 ? bcx : (cx - k * bcx) / (1 - k);
	const py = Math.abs(1 - k) < 1e-3 ? bcy : (cy - k * bcy) / (1 - k);
	log(`canvas bbox ${JSON.stringify(b0)} zoom ${k.toFixed(3)} about (${px.toFixed(0)}, ${py.toFixed(0)})`);
	await page.mouse.move(px, py);
	for (let i = 0; i < 80; i++) {
		const b = await bbox();
		const f = Math.min((area.x2 - area.x1) / (b.x2 - b.x1), (area.y2 - area.y1) / (b.y2 - b.y1));
		if (Math.abs(f - 1) < 0.006) break;
		await page.keyboard.down('Control');
		await page.mouse.wheel(0, f > 1 ? -3 : 3);
		await page.keyboard.up('Control');
		await sleep(150);
	}
	log(`final bbox ${JSON.stringify(await bbox())}`);
	await page.mouse.move(900, 40);
	await sleep(1500);
	await page.screenshot({ path: path.join(OUT, file) });
	const canvas = page.locator('[data-test-id="canvas"], .vue-flow').first();
	if (await canvas.isVisible().catch(() => false)) await canvas.screenshot({ path: path.join(OUT, file.replace('.png', '-canvas-only.png')) });
	await ctx.close();
	log(`saved ${file}`);
}
try {
	await canvasShot(1, 'canvas-1280x720.png');
	await canvasShot(2, 'canvas-1280x720@2x.png');
} catch (e) {
	check(false, `canvas screenshot: ${String(e.message || e).split('\n')[0]}`);
}

await browser.close();
mock.close();
results.failures = failures;
fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2));
log(`done; failures: ${failures.length}`);
for (const f of failures) log(`FAILURE ${f}`);
if (failures.length) process.exitCode = 2;
