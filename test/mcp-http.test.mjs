import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { request } from 'node:http';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { loadConfig } from '../build/config.js';
import { startHttpServer } from '../build/mcp-http.js';
import { serveFixtures, token, username } from './http-fixtures.mjs';

test('a real Streamable HTTP MCP client can call the authenticated loopback endpoint', async (t) => {
  const upstream = await serveFixtures(t, [{ path: '/rest/api/3/myself', json: { accountId: 'example-user', displayName: 'Example user' } }]);
  const config = loadConfig({ JIRA_BASE_URL: upstream, JIRA_USERNAME: username, JIRA_API_TOKEN: token });
  const httpToken = 'test_http_token_for_local_fixture';
  const listener = await startHttpServer(config, { port: 0, token: httpToken });
  t.after(async () => {
    const closed = new Promise((resolve) => listener.close(resolve));
    listener.closeAllConnections();
    await closed;
  });
  const { address, port } = listener.address();
  assert.equal(address, '127.0.0.1');
  const url = new URL(`http://${address}:${port}/mcp`);
  const headers = { Authorization: `Bearer ${httpToken}`, Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' };
  for (const [status, options] of [
    [401, { method: 'POST' }],
    [401, { method: 'POST', headers: { ...headers, Authorization: 'Bearer wrong_token' } }],
    [403, { method: 'POST', headers: { ...headers, Host: 'untrusted.example.invalid' } }],
    [403, { method: 'POST', headers: { ...headers, Origin: 'https://untrusted.example.invalid' } }],
    [405, { headers }],
    [400, { method: 'POST', headers: { ...headers, 'MCP-Protocol-Version': httpToken }, body: '{}' }],
    [400, { method: 'POST', headers, body: `{"invalid":"${httpToken}` }],
    [413, { method: 'POST', headers, body: 'a'.repeat(1024 * 1024 + 1) }],
  ]) {
    // Use a real HTTP client for Host: fetch may override that header.
    const response = options.headers?.Host ? await new Promise((resolve, reject) => {
      const req = request(url, options, (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve(new Response(Buffer.concat(chunks), { status: res.statusCode })));
      });
      req.on('error', reject);
      req.end();
    }) : await fetch(url, options);
    assert.equal(response.status, status);
    assert.ok(!(await response.text()).includes(httpToken));
  }

  const client = new Client({ name: 'http-contract', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization: headers.Authorization } } });
  t.after(() => client.close());
  await client.connect(transport);
  const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(client.getServerVersion().version, version);
  const { tools } = await client.listTools();
  assert.equal(tools.length, 19);
  const blocked = await client.callTool({ name: 'create-ticket', arguments: { summary: 'Example', confirm: true } });
  assert.equal(blocked.isError, true);
  const result = await client.callTool({ name: 'get-myself', arguments: {} });
  assert.deepEqual(JSON.parse(result.content[0].text), { accountId: 'example-user', displayName: 'Example user' });
});
