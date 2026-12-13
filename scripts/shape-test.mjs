// Shape test for the built node (run `npm run build` first, then `node scripts/shape-test.mjs`).
//
// It reads the compiled node description in dist/, builds the request each operation would send
// (method, URL, query and JSON body from the declarative routing, with sample parameter values),
// then sends it to realdatahq.com with a dummy key. A correct shape answers 401 JSON
// (invalid_api_key). A 404, a 400 parameter error or a non JSON answer means the node sends the
// wrong path, method or parameters. It also checks the credential test request the same way.
//
// This is a small stand in for n8n's routing engine: it handles the routing features this node
// uses (request.url/method, send.type query|body with property and value expressions).
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { RealData } = require('../dist/nodes/RealData/RealData.node.js');
const { RealDataApi } = require('../dist/credentials/RealDataApi.credentials.js');

const DUMMY_KEY = 'rd_dummy_key_for_shape_test_000000';
const JOB = 'job_0123456789abcdef01234567';

// Sample values per operation. Collections hold the optional fields we want to exercise.
const scenarios = [
	{ resource: 'account', operation: 'getUsage', params: {} },
	{ resource: 'techStack', operation: 'lookup', params: { domain: 'stripe.com' } },
	{
		resource: 'techStack',
		operation: 'getChanges',
		label: 'by technology, all fields',
		params: {
			searchBy: 'tech',
			tech: 'Intercom',
			change: 'removed',
			limit: 50,
			splitRows: true,
			additionalFields: { confidence: 'confirmed', offset: 0, since: '2026-11-01', until: '2026-12-01' },
		},
	},
	{
		resource: 'techStack',
		operation: 'getChanges',
		label: 'by domain',
		params: { searchBy: 'domain', changesDomain: 'stripe.com', change: 'added', limit: 10, splitRows: false, additionalFields: {} },
	},
	{ resource: 'companyList', operation: 'get', params: { tech: 'hubspot' } },
	{
		resource: 'bulkJob',
		operation: 'create',
		params: { domains: 'stripe.com\nshopify.com, notion.so', additionalFields: { webhookUrl: 'https://example.com/hook' } },
	},
	{ resource: 'bulkJob', operation: 'getStatus', label: 'advance on', params: { jobId: JOB, advance: true } },
	{ resource: 'bulkJob', operation: 'getStatus', label: 'advance off', params: { jobId: JOB, advance: false } },
	{ resource: 'bulkJob', operation: 'getResults', params: { jobId: JOB, limit: 50, offset: 0, splitItems: true } },
];

function evaluate(expr, ctx) {
	if (typeof expr !== 'string' || !expr.startsWith('=')) return expr;
	const src = expr.slice(1);
	const whole = src.match(/^\s*\{\{([\s\S]*)\}\}\s*$/);
	const run = (code) =>
		// eslint-disable-next-line no-new-func
		new Function('$value', '$parameter', '$credentials', 'toPathSegment', `return (${code});`)(
			ctx.$value,
			ctx.$parameter,
			ctx.$credentials,
			(v) => encodeURIComponent(String(v)),
		);
	if (whole) return run(whole[1]);
	return src.replace(/\{\{([\s\S]*?)\}\}/g, (_, code) => String(run(code)));
}

function visible(prop, params) {
	const show = prop.displayOptions?.show;
	if (!show) return true;
	return Object.entries(show).every(([k, allowed]) => allowed.includes(params[k]));
}

function applySend(send, value, ctx, req) {
	if (!send) return;
	const v = send.value !== undefined ? evaluate(send.value, { ...ctx, $value: value }) : value;
	if (v === undefined) return;
	if (send.type === 'query') req.qs[send.property] = v;
	else if (send.type === 'body') req.body[send.property] = v;
	else throw new Error(`Unsupported send type ${send.type}`);
}

function buildRequest(description, scenario) {
	const params = { resource: scenario.resource, operation: scenario.operation, ...scenario.params };
	const ctx = { $parameter: params, $credentials: { apiKey: DUMMY_KEY } };
	const req = { method: 'GET', url: '', qs: {}, body: {} };
	let operationFound = false;
	for (const prop of description.properties) {
		if (!visible(prop, params)) continue;
		if (prop.name === 'operation') {
			const opt = prop.options.find((o) => o.value === params.operation);
			if (!opt) continue;
			operationFound = true;
			req.method = opt.routing.request.method;
			req.url = evaluate(opt.routing.request.url, ctx);
			continue;
		}
		if (prop.type === 'collection') {
			const chosen = params[prop.name] ?? {};
			for (const sub of prop.options) {
				if (sub.name in chosen) applySend(sub.routing?.send, chosen[sub.name], ctx, req);
			}
			continue;
		}
		const value = params[prop.name] !== undefined ? params[prop.name] : prop.default;
		if (prop.required && (value === '' || value === undefined)) throw new Error(`Missing required ${prop.name}`);
		applySend(prop.routing?.send, value, ctx, req);
	}
	if (!operationFound) throw new Error(`Operation ${scenario.resource}/${scenario.operation} not in node`);
	return req;
}

async function send(baseURL, req, auth) {
	const url = new URL(req.url, baseURL);
	for (const [k, v] of Object.entries(req.qs)) url.searchParams.set(k, String(v));
	const headers = { ...auth, Accept: 'application/json', 'User-Agent': 'n8n-nodes-realdata-shape-test' };
	const hasBody = req.method !== 'GET' && Object.keys(req.body).length > 0;
	if (hasBody) headers['Content-Type'] = 'application/json';
	const res = await fetch(url, { method: req.method, headers, body: hasBody ? JSON.stringify(req.body) : undefined });
	const text = await res.text();
	let json;
	try {
		json = JSON.parse(text);
	} catch {
		json = undefined;
	}
	return { url: url.toString(), status: res.status, json, text };
}

const node = new RealData();
const cred = new RealDataApi();
const authHeaders = {};
for (const [k, v] of Object.entries(cred.authenticate.properties.headers)) {
	authHeaders[k] = evaluate(v, { $credentials: { apiKey: DUMMY_KEY } });
}

const checks = [
	{
		name: 'Credential test',
		baseURL: cred.test.request.baseURL,
		req: { method: cred.test.request.method, url: cred.test.request.url, qs: {}, body: {} },
	},
	...scenarios.map((s) => ({
		name: `${s.resource} > ${s.operation}${s.label ? ` (${s.label})` : ''}`,
		baseURL: node.description.requestDefaults.baseURL,
		req: buildRequest(node.description, s),
	})),
];

let failed = 0;
for (const c of checks) {
	const r = await send(c.baseURL, c.req, authHeaders);
	const code = r.json?.error?.code ?? (r.json ? '(no error.code)' : '(not JSON)');
	const ok = r.status === 401 && r.json !== undefined;
	if (!ok) failed++;
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${r.status}  ${String(code).padEnd(16)} ${c.name}`);
	console.log(`      ${c.req.method} ${r.url}${Object.keys(c.req.body).length ? `  body ${JSON.stringify(c.req.body)}` : ''}`);
	if (!ok) console.log('      answer:', r.text.slice(0, 300));
}
console.log(failed ? `\n${failed} of ${checks.length} failed` : `\nAll ${checks.length} requests answered 401 JSON`);
process.exit(failed ? 1 : 0);
