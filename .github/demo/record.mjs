// Records one continuous walkthrough of n8n-nodes-realdata for n8n's verification review.
// Runs only on GitHub Actions (see .github/workflows/demo.yml). One browser context, one
// recording, no cuts. The API key comes from the environment and is typed into a password
// field only, so it shows as dots; it is never logged.
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.N8N_URL || 'http://localhost:5678';
const OUT = process.env.OUT_DIR || 'out';
const KEY = process.env.RD_KEY || '';
const EMAIL = process.env.OWNER_EMAIL;
const PASSWORD = process.env.OWNER_PASSWORD;
const MODEL = process.env.OLLAMA_MODEL || 'qwen2.5:3b';
const PAUSE = Number(process.env.PAUSE_SCALE || '0.5');
const FINAL = process.env.MODE === 'final';
const W = 1280;
const H = 720;

fs.mkdirSync(path.join(OUT, 'shots'), { recursive: true });
const t0 = Date.now();
const failures = [];
let shotN = 0;
const log = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms * PAUSE));

// Overlay: a visible cursor with click ripple and a caption bar. pointer-events none.
const overlayScript = () => {
	const install = () => {
		if (document.getElementById('__demo_cursor')) return;
		const c = document.createElement('div');
		c.id = '__demo_cursor';
		c.style.cssText =
			'position:fixed;left:0;top:0;width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:50%;' +
			'background:rgba(255,80,40,.55);border:2px solid #fff;box-shadow:0 0 0 1px rgba(0,0,0,.4);' +
			'z-index:2147483647;pointer-events:none;transition:transform .12s';
		document.documentElement.appendChild(c);
		const cap = document.createElement('div');
		cap.id = '__demo_caption';
		cap.style.cssText =
			'position:fixed;left:50%;bottom:14px;transform:translateX(-50%);max-width:80%;padding:7px 16px;' +
			'border-radius:8px;background:rgba(20,20,30,.86);color:#fff;font:600 15px/1.35 system-ui,sans-serif;' +
			'z-index:2147483646;pointer-events:none;text-align:center;display:none';
		document.documentElement.appendChild(cap);
		const saved = sessionStorage.getItem('__demo_caption');
		if (saved) {
			cap.textContent = saved;
			cap.style.display = 'block';
		}
		window.addEventListener('mousemove', (e) => {
			c.style.left = e.clientX + 'px';
			c.style.top = e.clientY + 'px';
		}, true);
		window.addEventListener('mousedown', () => (c.style.transform = 'scale(.6)'), true);
		window.addEventListener('mouseup', () => (c.style.transform = 'scale(1)'), true);
	};
	if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install);
	else install();
	window.__demoCaption = (t) => {
		install();
		sessionStorage.setItem('__demo_caption', t || '');
		const cap = document.getElementById('__demo_caption');
		if (!cap) return;
		cap.textContent = t || '';
		cap.style.display = t ? 'block' : 'none';
	};
};

let page;

async function caption(text) {
	log(`CAPTION: ${text}`);
	await page.evaluate((t) => window.__demoCaption && window.__demoCaption(t), text).catch(() => {});
}

async function shot(name) {
	shotN += 1;
	const f = path.join(OUT, 'shots', `${String(shotN).padStart(2, '0')}-${name}.png`);
	await page.screenshot({ path: f }).catch(() => {});
	return f;
}

// Move the visible cursor to a locator, then click it.
async function human(locator, action = 'click', opts = {}) {
	await locator.waitFor({ state: 'visible', timeout: opts.timeout ?? 15000 });
	await locator.scrollIntoViewIfNeeded().catch(() => {});
	const box = await locator.boundingBox();
	if (box) {
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 18 });
		await sleep(250);
	}
	if (action === 'click') await locator.click(opts);
	else if (action === 'dblclick') await locator.dblclick(opts);
	else if (action === 'hover') await locator.hover(opts);
}

async function typeInto(locator, text, delay = 55) {
	await human(locator);
	await locator.fill('');
	await locator.pressSequentially(text, { delay });
}

// Accessibility tree dump for debugging selectors. Rehearsal only (never with the real key).
async function dump(pngPath) {
	if (process.env.MODE === 'final') return;
	try {
		const n = await page.locator('[data-test-id]').count();
		const aria = await page.locator('body').ariaSnapshot();
		fs.writeFileSync(pngPath.replace(/\.png$/, '.aria.txt'), `data-test-id count: ${n}
${aria}`);
	} catch (e) {
		log('dump failed ' + String(e).slice(0, 100));
	}
}

async function step(name, fn) {
	log(`STEP ${name}`);
	try {
		await fn();
		log(`OK ${name}`);
	} catch (e) {
		const msg = String(e && e.message ? e.message : e).split('\n')[0].slice(0, 300);
		log(`FAIL ${name}: ${msg}`);
		failures.push(`${name}: ${msg}`);
		const f = await shot(`fail-${name.replace(/[^a-z0-9]+/gi, '_')}`);
		await dump(f);
	}
}

async function firstVisible(locators, timeout = 10000) {
	const end = Date.now() + timeout;
	while (Date.now() < end) {
		for (const l of locators) {
			if (await l.first().isVisible().catch(() => false)) return l.first();
		}
		await new Promise((r) => setTimeout(r, 250));
	}
	return null;
}

async function dismissPopups() {
	for (let i = 0; i < 3; i++) {
		const btn = await firstVisible(
			[
				page.getByRole('button', { name: /^(Skip|Got it|Dismiss|Maybe later|Not now|Close)$/i }),
				page.locator('.el-dialog__headerbtn'),
			],
			800,
		);
		if (!btn) return;
		await btn.click().catch(() => {});
		await sleep(400);
	}
}

const ndv = () =>
	page
		.getByTestId('ndv')
		.or(page.getByRole('dialog').filter({ has: page.getByRole('tab', { name: 'Parameters' }) }))
		.first();

async function closeNdv() {
	const btn = await firstVisible(
		[
			page.getByTestId('ndv-close-button'),
			page.getByTestId('back-to-canvas'),
			ndv().getByRole('link', { name: 'Docs' }).locator('xpath=following::button[1]'),
		],
		3000,
	);
	if (btn) await human(btn).catch(() => {});
	if (await ndv().isVisible().catch(() => false)) await page.keyboard.press('Escape');
	await ndv().waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
	if (await ndv().isVisible().catch(() => false)) {
		await page.keyboard.press('Escape');
		await ndv().waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
	}
	await sleep(600);
}

async function openNodeCreator(fromPlus) {
	if (fromPlus) {
		await human(fromPlus);
	} else {
		const plus = await firstVisible(
			[
				page.getByRole('button', { name: 'Open nodes panel' }),
				page.getByTestId('node-creator-plus-button'),
				page.getByTestId('canvas-add-button'),
			],
			8000,
		);
		if (!plus) throw new Error('no node creator plus button');
		await human(plus);
	}
	await page.getByTestId('node-creator-search-bar').or(page.getByPlaceholder(/Search nodes|Search/i)).first().waitFor({ state: 'visible', timeout: 10000 });
	await sleep(500);
}

async function searchAndPick(searchText, itemName) {
	const bar = page.getByTestId('node-creator-search-bar').or(page.getByPlaceholder(/Search nodes|Search/i)).first();
	await typeInto(bar, searchText, 70);
	await sleep(900);
	const item = page.getByTestId('node-creator-item-name').getByText(itemName, { exact: true }).or(page.getByText(itemName, { exact: true })).first();
	await human(item);
	await sleep(900);
}

async function pickAction(actionText) {
	const action = page.getByTestId('node-creator-item-name').getByText(actionText, { exact: true }).or(page.getByText(actionText, { exact: true })).first();
	await human(action);
	await ndv().waitFor({ state: 'visible', timeout: 15000 });
	await sleep(1200);
}

// Creates a credential from the NDV credential slot. fill(modal) fills the fields.
async function createCredentialFromNdv(fill, label) {
	const connect = ndv().getByRole('button', { name: /^Connect to / }).first();
	if (await connect.isVisible().catch(() => false)) {
		await human(connect);
		await sleep(1200);
	} else {
		await openCredentialSlot();
	}
	const modal = page.getByRole('dialog').filter({ has: page.getByRole('menuitem', { name: 'Connection' }) }).last();
	await modal.waitFor({ state: 'visible', timeout: 10000 });
	await sleep(1500);
	await dump(await shot(`${label}-modal-open`));
	await fill(modal);
	await sleep(800);
	const save = await firstVisible(
		[modal.getByRole('button', { name: 'Save', exact: true }), page.getByTestId('credential-save-button')],
		5000,
	);
	if (!save) throw new Error('no save button');
	await human(save);
	const okLoc = modal.getByText(/tested successfully/i).or(page.getByText(/Credential successfully created/i)).first();
	const badLoc = modal.getByText(/Couldn.t connect/i).first();
	let ok = false;
	for (let i = 0; i < 100; i++) {
		if (await okLoc.isVisible().catch(() => false)) { ok = true; break; }
		if (await badLoc.isVisible().catch(() => false)) break;
		await new Promise((r) => setTimeout(r, 300));
	}
	log(`credential ${label} saved and tested ok: ${ok}`);
	await sleep(2500);
	await dump(await shot(`${label}-credential-tested`));
	if (!ok && (FINAL || label !== 'realdata')) failures.push(`credential ${label}: no success banner`);
	const close = await firstVisible(
		[modal.getByRole('button', { name: 'Close', exact: true }), modal.locator('.el-dialog__headerbtn')],
		2000,
	);
	if (close) await human(close).catch(() => {});
	if (await modal.isVisible().catch(() => false)) await page.keyboard.press('Escape');
	await modal.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
	await sleep(1200);
	await dump(await shot(`${label}-after-credential`));
}

async function openCredentialSlot() {
	const slot = ndv().getByTestId('node-credentials-slot').first();
	await slot.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
	const setupManually = slot.getByTestId('setup-manually-link');
	const emptyBtn = slot.getByTestId('node-credentials-empty-state').getByRole('button');
	const select = slot.getByTestId('node-credentials-select');
	const emptyState = slot.getByTestId('node-credentials-empty-state');
	const which = await firstVisible([setupManually, emptyBtn, select, emptyState], 10000);
	if (!which) throw new Error('no credential slot');
	if (which === setupManually.first() || which === emptyBtn.first()) {
		await human(which);
	} else {
		await human(which);
		await sleep(500);
		const createNew = await firstVisible(
			[
				page.getByTestId('node-credentials-select-item-new'),
				page.locator('.el-popper[aria-hidden="false"]').getByText('Create new credential'),
			],
			5000,
		);
		if (!createNew) throw new Error('no create new credential option');
		await human(createNew);
	}
}

async function executeInNdv(label, waitMs = 45000) {
	const btn = ndv().getByTestId('node-execute-button').or(ndv().getByRole('button', { name: 'Execute step' })).first();
	await human(btn);
	const out = ndv().getByTestId('output-panel').or(ndv().getByText('Output', { exact: true }).locator('xpath=..')).first();
	const empty = ndv().getByRole('heading', { name: 'No output data' });
	const t = Date.now();
	const errText = ndv().getByText(/Problem in node|Authorization failed|Forbidden|invalid_api_key/i).first();
	while (Date.now() - t < waitMs) {
		if (!(await empty.isVisible().catch(() => false))) break;
		if (await errText.isVisible().catch(() => false)) break;
		await new Promise((r) => setTimeout(r, 300));
	}
	await sleep(1500);
	log(`execute ${label}: output after ${((Date.now() - t) / 1000).toFixed(1)}s`);
	if (FINAL && (await empty.isVisible().catch(() => false))) failures.push(`execute ${label}: no output`);
	const errVis = await ndv().getByText(/Problem in node|Authorization failed|invalid_api_key/i).first().isVisible().catch(() => false);
	if (errVis) {
		log(`execute ${label}: error text visible`);
		if (FINAL) failures.push(`execute ${label}: error shown`);
	}
	await sleep(2500);
	await shot(`${label}-output`);
}

async function fillParam(name, value) {
	const input = ndv()
		.getByRole('textbox', { name: `Parameter: "${name}"` })
		.or(ndv().getByTestId(`parameter-input-${name}`).locator('input, textarea'))
		.first();
	await typeInto(input, value);
	await page.keyboard.press('Tab').catch(() => {});
	await sleep(700);
}

async function addRealDataNode(actionText) {
	await openNodeCreator();
	await searchAndPick('Real Data', 'Real Data');
	await pickAction(actionText);
}

async function main() {
	const browser = await chromium.launch({ headless: true });

	// Sign in once, outside the recording, and carry the session into the recorded context.
	const pre = await browser.newContext({ baseURL: BASE, viewport: { width: W, height: H } });
	const prePage = await pre.newPage();
	let signedIn = false;
	for (let i = 0; i < 20 && !signedIn; i++) {
		await prePage.goto('/');
		const owner = prePage.getByText('Set up owner account');
		const signin = prePage.getByRole('button', { name: /sign in/i });
		const home = prePage.getByRole('menuitem', { name: 'Overview' });
		await owner.or(signin).or(home).first().waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
		if (await owner.isVisible().catch(() => false)) {
			log('owner setup form shown; filling it (outside the recording)');
			await prePage.getByLabel('Email').fill(EMAIL);
			await prePage.getByLabel('First Name').fill('Demo');
			await prePage.getByLabel('Last Name').fill('Owner');
			await prePage.getByLabel('Password').fill(PASSWORD);
			await prePage.getByRole('button', { name: 'Next' }).click();
			await prePage.waitForTimeout(5000);
		} else if (await signin.isVisible().catch(() => false)) {
			log('sign in form shown');
			await prePage.getByLabel('Email').fill(EMAIL);
			await prePage.getByLabel('Password').fill(PASSWORD);
			await signin.click();
			await prePage.waitForTimeout(5000);
		} else if (await home.isVisible().catch(() => false)) {
			signedIn = true;
		} else {
			log(`waiting for n8n UI (url ${prePage.url()})`);
			await prePage.waitForTimeout(3000);
		}
	}
	if (!signedIn) throw new Error('could not sign in');
	await prePage.goto('/home/workflows');
	await prePage.waitForTimeout(4000);
	await prePage.screenshot({ path: path.join(OUT, 'shots', '00-pre-home.png') });
	log(`pre url: ${prePage.url()}`);
	const state = await pre.storageState();
	await pre.close();

	const ctx = await browser.newContext({
		baseURL: BASE,
		viewport: { width: W, height: H },
		storageState: state,
		recordVideo: { dir: path.join(OUT, 'raw'), size: { width: W, height: H } },
	});
	await ctx.addInitScript(overlayScript);
	page = await ctx.newPage();
	page.setDefaultTimeout(15000);

	// 1. Open n8n and install the node from npm.
	await step('open n8n', async () => {
		await page.goto('/home/workflows');
		await page.waitForLoadState('networkidle').catch(() => {});
		await page.mouse.move(W / 2, H / 2);
		await dismissPopups();
		await caption('n8n (latest version) running on a fresh instance. First, install the node from npm.');
		await sleep(3500);
		await shot('home');
	});

	await step('go to community nodes', async () => {
		const settings = await firstVisible(
			[
				page.getByTestId('main-sidebar-settings'),
				page.locator('[data-test-id="main-sidebar"]').getByText('Settings', { exact: true }),
				page.getByRole('link', { name: 'Settings' }),
				page.getByText('Settings', { exact: true }),
			],
			4000,
		);
		if (settings) {
			await human(settings);
			await sleep(1500);
		}
		const cn = await firstVisible(
			[page.getByTestId('menu-item').filter({ hasText: 'Community nodes' }), page.getByText('Community nodes', { exact: true })],
			5000,
		);
		if (cn) await human(cn);
		else await page.goto('/settings/community-nodes');
		await page.waitForURL(/community-nodes/, { timeout: 10000 }).catch(() => {});
		await caption('Settings > Community nodes');
		await sleep(2500);
		await shot('community-nodes-empty');
	});

	await step('install n8n-nodes-realdata', async () => {
		const install = await firstVisible(
			[
				page.getByTestId('empty-state').locator('button'),
				page.getByRole('button', { name: /^Install/ }),
			],
			8000,
		);
		if (!install) throw new Error('no install button');
		await human(install);
		const modal = page.getByTestId('communityPackageInstall-modal').or(page.getByRole('dialog').filter({ hasText: 'Install community nodes' })).first();
		await modal.waitFor({ state: 'visible' });
		await caption('Install the package n8n-nodes-realdata from npm (latest version, 0.1.1)');
		await sleep(1200);
		await typeInto(modal.getByPlaceholder(/n8n-nodes/).or(modal.getByRole('textbox')).first(), 'n8n-nodes-realdata', 80);
		await sleep(800);
		await human(page.getByTestId('user-agreement-checkbox').or(modal.getByText(/I understand the risks/)).first());
		await sleep(1000);
		await shot('install-modal');
		await human(page.getByTestId('install-community-package-button').or(modal.getByRole('button', { name: 'Install', exact: true })).first());
		await modal.waitFor({ state: 'hidden', timeout: 120000 });
		const card = page
			.getByTestId('community-package-card')
			.filter({ hasText: 'n8n-nodes-realdata' })
			.or(page.locator('main, #app').getByText('n8n-nodes-realdata', { exact: false }))
			.first();
		await card.waitFor({ state: 'visible', timeout: 30000 });
		await caption('Installed: n8n-nodes-realdata 0.1.1 with the Real Data node');
		await human(card, 'hover');
		await sleep(4500);
		await shot('community-nodes-installed');
		log(`card text: ${(await card.innerText()).replace(/\s+/g, ' ').slice(0, 200)}`);
	});

	// 2. New workflow, insert the node.
	await step('create workflow', async () => {
		await caption('Create a new workflow');
		const back = await firstVisible(
			[page.getByText('Back to home', { exact: false }), page.getByRole('link', { name: /Overview/i })],
			2000,
		);
		if (back) {
			await human(back);
			await sleep(1200);
		} else {
			await page.goto('/home/workflows');
		}
		await dismissPopups();
		const create = await firstVisible(
			[
				page.getByTestId('add-resource-workflow'),
				page.getByRole('button', { name: /Create workflow/i }),
				page.getByTestId('new-workflow-card'),
			],
			6000,
		);
		if (create) await human(create);
		else await page.goto('/workflow/new');
		await page.waitForURL(/\/workflow\//, { timeout: 15000 });
		await sleep(2000);
		await dismissPopups();
		await shot('new-workflow');
	});

	await step('insert Real Data node (Look Up Domain)', async () => {
		await caption('Insert the Real Data node: search "Real Data" in the nodes panel');
		await openNodeCreator();
		await searchAndPick('Real Data', 'Real Data');
		await caption('The node offers Tech Stack, Company List, Bulk Job and Account actions');
		await sleep(3500);
		await shot('real-data-actions');
		await caption('Tech Stack > Look Up Domain');
		await pickAction('Look up the tech stack of a domain');
		await shot('ndv-lookup');
	});

	// 3. Credential.
	await step('create Real Data API credential', async () => {
		await caption('Set up a new "Real Data API" credential (the key field is masked)');
		await createCredentialFromNdv(async (modal) => {
			const input = modal.getByTestId('parameter-input-apiKey').locator('input').or(modal.locator('input[type="password"]')).first();
			await input.waitFor({ state: 'visible' });
			const type = await input.getAttribute('type');
			log(`apiKey input type: ${type}`);
			if (type !== 'password') throw new Error('API key field is not a password field; stopping to keep the key off screen');
			await human(input);
			await input.fill(KEY);
			await sleep(800);
			await caption('Save: n8n tests the key against GET /api/v1/usage (uses no lookups)');
		}, 'realdata');
		await caption('Open the saved credential again: n8n re-runs the credential test');
		const edit = await firstVisible([ndv().getByTestId('credential-edit-button')], 1500);
		if (edit) {
			await human(edit);
		} else {
			// The pencil icon sits at the right end of the credential row, aligned with the full width selects.
			const cred = await ndv().getByRole('combobox', { name: 'Select Credential' }).boundingBox();
			const res = await ndv().getByRole('combobox', { name: 'Select' }).first().boundingBox();
			const resRow = await ndv().getByText('Resource', { exact: true }).first().boundingBox();
			const right = Math.max(res ? res.x + res.width : 0, resRow ? 0 : 0);
			const x = right > 0 ? right + 10 : cred.x + cred.width + 30;
			const y = cred.y + cred.height / 2;
			const what = await page.evaluate(([px, py]) => {
				const out = [];
				for (let dx = -20; dx <= 30; dx += 2) {
					const el = document.elementFromPoint(px + dx, py);
					if (el && (el.tagName === 'svg' || el.closest('button,[role=button],[class*="edit"],[data-test-id*="edit"]'))) {
						const r = el.getBoundingClientRect();
						return { x: r.x + r.width / 2, y: r.y + r.height / 2, tag: el.tagName, cls: String(el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className).slice(0, 60), dx };
					}
				}
				return null;
			}, [x, y]);
			log(`edit icon probe: ${JSON.stringify(what)} (x ${x}, y ${y})`);
			const cx = what ? what.x : x;
			const cy = what ? what.y : y;
			await page.mouse.move(cx, cy, { steps: 18 });
			await sleep(300);
			await page.mouse.click(cx, cy);
		}
		const modal = page.getByRole('dialog').filter({ has: page.getByRole('menuitem', { name: 'Connection' }) }).last();
		await modal.waitFor({ state: 'visible', timeout: 10000 });
		const good = modal.getByText(/tested successfully/i).first();
		const bad = modal.getByText(/Couldn.t connect/i).first();
		let tested = '';
		for (let i = 0; i < 60 && !tested; i++) {
			if (await good.isVisible().catch(() => false)) tested = 'success';
			else if (await bad.isVisible().catch(() => false)) tested = 'failed';
			else await new Promise((r) => setTimeout(r, 300));
		}
		log(`credential re-test banner: ${tested || 'none'}`);
		if (FINAL && tested !== 'success') failures.push('credential re-test did not show success');
		await caption(tested === 'success' ? 'Connection tested successfully (the key stays masked)' : 'Credential test result');
		await sleep(4000);
		await shot('realdata-credential-retest');
		const close = modal.getByRole('button', { name: 'Close', exact: true }).first();
		if (await close.isVisible().catch(() => false)) await human(close);
		else await page.keyboard.press('Escape');
		await modal.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
		await sleep(800);
	});

	// 4. Common actions.
	await step('Look Up Domain stripe.com', async () => {
		await caption('Tech Stack > Look Up Domain: stripe.com');
		await fillParam('domain', 'stripe.com');
		await executeInNdv('lookup');
		await caption('Technologies, SaaS accounts, email provider, SPF and DMARC of stripe.com');
		await sleep(3000);
		await closeNdv();
	});

	await step('Company List Get PowerReviews', async () => {
		await caption('Company List > Get: every company using PowerReviews');
		await addRealDataNode('Get companies using a technology');
		await fillParam('tech', 'PowerReviews');
		await executeInNdv('companylist');
		await caption('Returns a signed CSV link with the companies using PowerReviews');
		await sleep(3000);
		await closeNdv();
	});

	await step('Get Changes HubSpot', async () => {
		await caption('Tech Stack > Get Changes: sites that removed a technology (limit 3)');
		await addRealDataNode('Get tech stack changes');
		await fillParam('tech', process.env.CHANGES_TECH || 'HubSpot');
		const limit = ndv().getByTestId('parameter-input-limit').locator('input').or(ndv().getByRole('spinbutton')).first();
		await typeInto(limit, '3');
		await page.keyboard.press('Tab');
		await sleep(800);
		await caption('Additional fields > Confidence: Any (also changes seen on a single check)');
		const add = ndv().getByRole('combobox', { name: 'Add Field' }).or(ndv().getByTestId('collection-parameter-add')).first();
		await human(add);
		await sleep(800);
		const confOpt = await firstVisible(
			[
				page.getByRole('option', { name: 'Confidence' }),
				page.locator('.el-popper[aria-hidden="false"]').getByText('Confidence', { exact: true }),
				ndv().getByText('Confidence', { exact: true }),
			],
			5000,
		);
		if (!confOpt) throw new Error('no Confidence option');
		await human(confOpt);
		await sleep(1000);
		const conf = ndv().getByTestId('parameter-input-confidence').or(ndv().getByText('Confidence', { exact: true }).locator('xpath=following::input[1]')).first();
		await human(conf);
		await sleep(700);
		const anyOpt = page.getByRole('option', { name: /^Any/ }).or(page.locator('.el-popper[aria-hidden="false"]').getByText('Any', { exact: true })).first();
		await human(anyOpt);
		await sleep(1000);
		await shot('changes-params');
		await executeInNdv('changes');
		await caption('Each changed domain comes back as its own item, with dates and evidence');
		await sleep(3000);
		await closeNdv();
	});

	await step('Account Get Usage', async () => {
		await caption('Account > Get Usage: lookups used and left on the key');
		await addRealDataNode('Get key usage');
		await executeInNdv('usage', 30000);
		await sleep(2000);
		await closeNdv();
		await caption('The workflow with the Real Data node and its four actions');
		await page.keyboard.press('Shift+1').catch(() => {});
		await sleep(3500);
		await shot('workflow-canvas');
	});

	// 5. AI agent tool.
	await step('new workflow for agent', async () => {
		await caption('Use the Real Data node as a tool for an AI Agent');
		await page.goto('/workflow/new');
		await page.waitForURL(/\/workflow\//);
		await sleep(2000);
		await dismissPopups();
	});

	await step('add AI Agent', async () => {
		await openNodeCreator();
		await searchAndPick('AI Agent', 'AI Agent');
		await ndv().waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
		await sleep(1500);
		if (await ndv().isVisible()) await closeNdv();
		await shot('agent-added');
	});

	await step('add Ollama Chat Model', async () => {
		await caption('Chat model: Ollama running locally on this machine (no external LLM account)');
		const plus = page
			.locator('[data-test-id="canvas-node-input-handle"][data-connection-type="ai_languageModel"] [data-test-id="canvas-handle-plus"]')
			.first();
		await openNodeCreator(plus);
		await searchAndPick('Ollama', 'Ollama Chat Model');
		await ndv().waitFor({ state: 'visible', timeout: 10000 });
		await sleep(1000);
		await createCredentialFromNdv(async (modal) => {
			const input = modal.getByRole('textbox').first();
			await input.waitFor({ state: 'visible' });
			const v = await input.inputValue();
			log(`ollama base url field: ${v}`);
			await typeInto(input, 'http://127.0.0.1:11434', 30);
			await caption('Base URL of the local Ollama server, then Save: n8n tests the connection');
			await sleep(800);
		}, 'ollama');
		const model = ndv().getByTestId('parameter-input-model').or(ndv().getByText('Model', { exact: true }).locator('xpath=following::input[1]')).first();
		await dump(await shot('ollama-ndv'));
		await human(model);
		await sleep(1500);
		const opt = page.getByRole('option', { name: MODEL, exact: true }).or(page.locator('.el-popper[aria-hidden="false"]').getByText(MODEL, { exact: true })).first();
		await human(opt);
		await sleep(1500);
		await shot('ollama-model');
		await closeNdv();
	});

	await step('add Real Data tool', async () => {
		await caption('Tool: the Real Data node, Look Up Domain, with the domain chosen by the model');
		const plus = page
			.locator('[data-test-id="canvas-node-input-handle"][data-connection-type="ai_tool"] [data-test-id="canvas-handle-plus"]')
			.first();
		await openNodeCreator(plus);
		await typeInto(page.getByTestId('node-creator-search-bar').or(page.getByPlaceholder(/Search nodes|Search/i)).first(), 'Real Data', 70);
		await sleep(900);
		await dump(await shot('tool-search'));
		await human(page.getByText('Real Data Tool', { exact: true }).first());
		await sleep(900);
		const action = page.getByTestId('node-creator-item-name').getByText('Look up the tech stack of a domain', { exact: true }).first();
		if (await action.isVisible().catch(() => false)) await pickAction('Look up the tech stack of a domain');
		await ndv().waitFor({ state: 'visible', timeout: 10000 });
		await sleep(1500);
		const domain = ndv().getByTestId('parameter-input-domain').or(ndv().getByRole('textbox', { name: 'Parameter: "domain"' })).first();
		await dump(await shot('tool-ndv-before'));
		await human(domain, 'hover');
		await sleep(500);
		const fromAi = ndv().getByTestId('from-ai-override-button').or(ndv().getByRole('button', { name: /model define|defined automatically|from ai/i })).first();
		await human(fromAi);
		await sleep(2500);
		await shot('tool-ndv');
		await closeNdv();
		await page.keyboard.press('Shift+1').catch(() => {});
		await sleep(2500);
		await shot('agent-canvas');
	});

	await step('chat with agent', async () => {
		const open = await firstVisible(
			[page.getByRole('button', { name: 'Open chat' }), page.getByTestId('workflow-chat-button')],
			8000,
		);
		if (!open) throw new Error('no open chat button');
		await human(open);
		await sleep(1200);
		await dump(await shot('chat-open'));
		const chat = page.getByTestId('canvas-chat').or(page.locator('body')).first();
		const input = chat.locator('.chat-inputs textarea').or(page.getByPlaceholder(/message/i)).first();
		await input.waitFor({ state: 'visible', timeout: 10000 });
		await caption('Ask the agent a question that needs the Real Data tool');
		await typeInto(input, process.env.AGENT_PROMPT || 'What tech stack does stripe.com use? Name its email provider and a few key technologies.', 35);
		await sleep(600);
		const send = chat.locator('.chat-input-send-button').first();
		if (await send.isVisible().catch(() => false)) await human(send);
		else await page.keyboard.press('Enter');
		await caption('The agent calls the Real Data tool (local CPU model, so it takes a moment)');
		const bot = page.locator('.chat-message-from-bot:not(.chat-message-typing)').last();
		const started = Date.now();
		await bot.waitFor({ state: 'visible', timeout: Number(process.env.AGENT_TIMEOUT_MS || 240000) });
		// Wait for the execution to finish (the answer streams in).
		await page.locator('.chat-message-typing').first().waitFor({ state: 'hidden', timeout: 120000 }).catch(() => {});
		log(`agent answered after ${((Date.now() - started) / 1000).toFixed(1)}s`);
		await sleep(1500);
		await caption('The agent answered using data from the Real Data tool');
		await shot('agent-answer');
		await sleep(5000);
		const entry = page.getByRole('treeitem').filter({ hasText: /Real Data|Look up the tech stack/ }).first();
		if (await entry.isVisible().catch(() => false)) {
			await caption('Logs: the Real Data tool call, with the domain the model chose and the result');
			await human(entry);
			await sleep(6000);
			await shot('agent-tool-log');
		} else {
			log('no Real Data log entry visible');
			await dump(await shot('no-tool-log'));
			failures.push('agent: no Real Data tool entry in logs');
		}
		const answer = (await bot.innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300);
		log(`agent answer: ${answer}`);
	});

	await step('end', async () => {
		await caption('n8n-nodes-realdata: install, credential test, four actions and AI agent tool use');
		await sleep(4000);
	});

	const video = page.video();
	await ctx.close();
	await browser.close();
	const vp = await video.path();
	fs.copyFileSync(vp, path.join(OUT, 'demo.webm'));
	log(`video saved; failures: ${failures.length}`);
	fs.writeFileSync(path.join(OUT, 'failures.txt'), failures.join('\n') + '\n');
	for (const f of failures) log(`FAILURE ${f}`);
	if (failures.length) process.exitCode = 2;
}

main().catch((e) => {
	console.error('fatal', String(e && e.message ? e.message : e).split('\n')[0]);
	process.exit(1);
});
