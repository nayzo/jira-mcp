import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import test from 'node:test';
import { loadConfig, loadHttpConfig } from '../build/config.js';
import { OperationError, requestJson } from '../build/http.js';
import { allPages } from '../build/jira/api.js';
import { adfToMarkdown, formatJiraContent } from '../build/jira/formatting.js';
import { preview } from '../build/jira/reads.js';
import { makeRedactor } from '../build/redaction.js';
import { stepReport, writeStep } from '../build/write-steps.js';
import { queryStringHash } from '../build/zephyr/auth.js';

const jira = { JIRA_HOST: 'jira.example.invalid', JIRA_USERNAME: 'user@example.invalid', JIRA_API_TOKEN: 'local_fixture' };

test('configuration is read-only by default, has no project, and accepts only supported URLs', () => {
  assert.equal(loadConfig(jira).jira.baseUrl, 'https://jira.example.invalid');
  assert.equal(loadConfig(jira).writesEnabled, false);
  assert.equal(loadConfig(jira).project, undefined);
  assert.deepEqual(loadConfig(jira).createDefaults, {});
  assert.throws(() => loadConfig({ ...jira, JIRA_ENABLE_WRITES: '1' }), /JIRA_ENABLE_WRITES/);
  const withUrl = (url) => ({ ...jira, JIRA_HOST: undefined, JIRA_BASE_URL: url });
  for (const url of ['http://jira.example.invalid', 'https://user:pass@jira.example.invalid', 'https://jira.example.invalid/path',
    'https://jira.example.invalid/?secret=value', 'https://jira.example.invalid/#secret']) {
    assert.throws(() => loadConfig(withUrl(url)), /JIRA_BASE_URL$/);
  }
  assert.equal(loadConfig(withUrl('http://127.0.0.1:7890')).jira.baseUrl, 'http://127.0.0.1:7890');
});

test('field aliases and defaults fail closed on collisions and mismatched or unknown fields', () => {
  const JIRA_CUSTOM_FIELDS = '{"estimate":{"id":"customfield_1","type":"number"}}';
  assert.throws(() => loadConfig({ ...jira, JIRA_CUSTOM_FIELDS, JIRA_SPRINT_FIELD: 'customfield_1' }), /must not share/);
  assert.throws(() => loadConfig({ ...jira, JIRA_CUSTOM_FIELDS: '{"field":{"id":"summary","type":"text"}}' }), /JIRA_CUSTOM_FIELDS/);
  assert.throws(() => loadConfig({ ...jira, JIRA_CUSTOM_FIELDS: '{"constructor":{"id":"customfield_1","type":"text"}}' }), /JIRA_CUSTOM_FIELDS/);
  assert.throws(() => loadConfig({ ...jira, JIRA_CUSTOM_FIELDS, JIRA_CREATE_FIELD_DEFAULTS: '{"estimate":"3"}' }), /JIRA_CREATE_FIELD_DEFAULTS/);
  assert.throws(() => loadConfig({ ...jira, JIRA_CUSTOM_FIELDS, JIRA_CREATE_FIELD_DEFAULTS: '{"unknown":3}' }), /JIRA_CREATE_FIELD_DEFAULTS/);
});

test('partial Zephyr credentials and missing or invalid HTTP bearer tokens are rejected', () => {
  assert.equal(loadConfig(jira).zephyr, undefined);
  assert.throws(() => loadConfig({ ...jira, ZAPI_ACCESS_KEY: 'example' }), /ZAPI_ACCOUNT_ID/);
  assert.throws(() => loadHttpConfig({}), /MCP_HTTP_TOKEN/);
  assert.throws(() => loadHttpConfig({ MCP_HTTP_TOKEN: 'x'.repeat(32), MCP_HTTP_PORT: '65536' }), /MCP_HTTP_PORT/);
});

test('Zephyr QSH sorts encoded keys and repeated values, excludes jwt, and normalizes the REST path', () => {
  const query = new URLSearchParams([['z', 'two words'], ['jwt', 'excluded'], ['a', "'?!"], ['a', 'a'], ['&', '=']]);
  const canonical = 'POST&/public/rest/a%26b&%26=%3D&a=%27%3F%21,a&z=two%20words';
  const expected = createHash('sha256').update(canonical).digest('hex');
  assert.equal(queryStringHash('post', '/public/rest/a&b/', query), expected);
  assert.notEqual(queryStringHash('GET', '/public/rest/a&b/', query), expected);
});

test('Markdown and ADF round-trip supported blocks and handle CRLF', () => {
  const content = '## Example\n\n- **One**\n- [Two](https://example.invalid)\n\n```js\nconst x = 1;\n```';
  const doc = formatJiraContent(content.replaceAll('\n', '\r\n'));
  assert.deepEqual(doc.content.map(({ type }) => type), ['heading', 'bulletList', 'codeBlock']);
  assert.equal(adfToMarkdown(doc), content);
});

test('pagination advances using page length and rejects a stalled response', async () => {
  const offsets = [];
  assert.deepEqual(await allPages('read pages', async (offset) => {
    offsets.push(offset);
    return offset === 0 ? { values: [1, 2], total: 3 } : { values: [3], total: 3 };
  }), [1, 2, 3]);
  assert.deepEqual(offsets, [0, 2]);
  await assert.rejects(allPages('read pages', async () => ({ values: [], total: 3 })), /could not read all pages/);
});

test('write-step reports never echo unknown errors or successful payloads', async () => {
  const recovery = { rejected: 'Correct the request', uncertain: 'Check upstream', not_attempted: 'Correct the configuration' };
  assert.deepEqual(stepReport(await writeStep('write', recovery, async () => ({ private: 'value' }))), { state: 'done' });
  assert.deepEqual(stepReport(await writeStep('write', recovery, async () => { throw new Error('private value'); })), {
    state: 'uncertain', error: 'Unexpected internal error', operation: 'write', recovery: 'Check upstream',
  });
  assert.equal((await writeStep('write', recovery, async () => { throw new OperationError('Bad config'); })).state, 'not_attempted');
});

test('previews redact secrets before truncating, whatever their length, spaces or position', () => {
  const document = (text) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
  for (const secret of ['SHORTSECRET42', `LONGSECRET${'k'.repeat(600)}`, 'SPACED secret with several words']) {
    const redact = makeRedactor([secret]);
    for (const separator of [' ', '']) {
      for (let visible = 1; visible < secret.length; visible += Math.ceil(secret.length / 12)) {
        const filler = 'z'.repeat(1_000 - visible - separator.length);
        const text = preview(document(`${filler}${separator}${secret} ${'z'.repeat(50)}`), redact);
        const rest = text.slice(filler.length + separator.length).replace(/…$/, '');
        assert.ok('[REDACTED]'.startsWith(rest.slice(0, 10)), `leaked ${JSON.stringify(rest.slice(0, 20))}`);
        assert.ok(text.length <= 1_001);
      }
    }
  }
  assert.equal(preview(null, (text) => text), null);
});

test('upstream JSON is limited to 5 MB, with or without a declared length', async (t) => {
  const limit = 5 * 1024 * 1024;
  const json = (bytes) => JSON.stringify('x'.repeat(bytes - 2));
  const server = createServer((request, response) => {
    response.on('error', () => undefined);
    if (request.url === '/declared') return response.writeHead(200, { 'Content-Length': limit + 1 }).end(json(limit + 1));
    if (request.url === '/chunked') { response.write(json(limit + 1)); return response.end(); }
    if (request.url === '/interrupted') { response.write('1'); return setTimeout(() => response.destroy(), 50); }
    return response.end(json(limit));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const get = (path, method = 'GET') => requestJson(`http://127.0.0.1:${server.address().port}${path}`, 'read', method, {});
  assert.equal((await get('/exact')).length, limit - 2);
  await assert.rejects(get('/declared'), /read: response exceeds the 5 MB limit$/);
  await assert.rejects(get('/chunked'), /read: response exceeds the 5 MB limit$/);
  await assert.rejects(get('/interrupted'), /read: response was interrupted$/);
  await assert.rejects(get('/chunked', 'POST'), (error) => error.writeFailure === 'uncertain' && /verify whether the write succeeded/.test(error.message));
});
