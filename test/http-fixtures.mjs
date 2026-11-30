import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { createServer } from 'node:http';

export const username = 'fixture@example.invalid';
export const token = 'TEST_ONLY_JIRA_SECRET';
export const basic = Buffer.from(`${username}:${token}`).toString('base64');
export const accessKey = 'TEST_ONLY_ZEPHYR_ACCESS';
export const zephyrSecret = 'TEST_ONLY_ZEPHYR_SECRET';
export const accountId = 'fixture-squad-account';

function verifyJwt(request, url) {
  const authorization = request.headers.authorization;
  assert.match(authorization, /^JWT /);
  const [head, payload, signature] = authorization.slice(4).split('.');
  const decode = (part) => JSON.parse(Buffer.from(part, 'base64url'));
  assert.deepEqual(decode(head), { alg: 'HS256', typ: 'JWT' });
  assert.equal(signature, createHmac('sha256', zephyrSecret).update(`${head}.${payload}`).digest('base64url'));
  const path = url.pathname.slice('/connect'.length);
  const expected = `${request.method}&${path}&projectId=${url.searchParams.get('projectId')}`;
  const qsh = createHash('sha256').update(expected).digest('hex');
  const claims = decode(payload);
  assert.deepEqual(claims, { sub: accountId, iss: accessKey, qsh, iat: claims.iat, exp: claims.iat + 300 });
  assert.ok(Math.abs(Date.now() / 1000 - claims.iat) < 30);
  assert.equal(request.headers.zapiaccesskey, accessKey);
}

export async function serveFixtures(t, fixtures) {
  let next = 0;
  const errors = [];
  const seen = [];
  const listener = createServer(async (request, response) => {
    const index = next++;
    try {
      const fixture = fixtures[index];
      const url = new URL(request.url, 'http://127.0.0.1');
      seen.push([request.method, url.pathname]);
      assert.ok(fixture, 'Unexpected request');
      assert.equal(url.pathname, fixture.path);
      assert.equal(request.method, fixture.method ?? 'GET');
      assert.deepEqual(Object.fromEntries(url.searchParams), fixture.query ?? {});
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = Buffer.concat(chunks).toString('utf8');
      assert.deepEqual(body ? JSON.parse(body) : undefined, fixture.body);
      if (url.pathname.startsWith('/connect/')) verifyJwt(request, url);
      else assert.equal(request.headers.authorization, `Basic ${basic}`);
      if (fixture.networkFailure) return request.socket.destroy();
      await fixture.beforeResponse?.();
      response.writeHead(fixture.status ?? 200, fixture.headers);
      response.end(fixture.echoSecrets ? JSON.stringify({
        errorMessages: [`Denied: ${request.headers.authorization} ${request.headers.zapiaccesskey ?? ''} ${zephyrSecret} ${token}`],
        errors: { summary: `Summary rejected ${token}` },
        internal: 'RAW_RESPONSE_SENTINEL',
      }) : fixture.text ?? JSON.stringify(fixture.json));
    } catch (error) {
      errors.push(error);
      response.writeHead(500).end();
    }
  });
  await new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });
  t.after(async () => {
    const closed = new Promise((resolve) => listener.close(resolve));
    listener.closeAllConnections();
    await closed;
    assert.deepEqual(errors, []);
    assert.equal(next, fixtures.length, JSON.stringify(seen));
  });
  return `http://127.0.0.1:${listener.address().port}`;
}
