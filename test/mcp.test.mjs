import assert from 'node:assert/strict';
import { finished } from 'node:stream/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { accountId, accessKey, basic, serveFixtures, token, username, zephyrSecret } from './http-fixtures.mjs';

const issue = '/rest/api/3/issue';
const ticket = `${issue}/DEMO-7`;
const own = '/rest/api/3/myself';
const search = '/rest/api/3/search/jql';
const worklog = `${ticket}/worklog`;
const sprint = '/rest/agile/1.0/sprint/14/issue';
const board = '/rest/agile/1.0/board/8/sprint';
const compactFields = 'summary,issuetype,status,priority,assignee,reporter,parent,labels,created,updated,duedate,resolutiondate,description,timespent';
const commentsQuery = { orderBy: '-created', maxResults: '5' };
const worklogSummaryQuery = { startAt: '0', maxResults: '1' };
const bin = fileURLToPath(new URL('../build/index.js', import.meta.url));
const linkedTestEnv = { JIRA_TEST_ISSUE_TYPE: 'Test', JIRA_TEST_LINK_TYPE: 'Tests' };
const adf = (text, marks) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text, ...(marks && { marks }) }] }] });
const task = (extra = {}) => ({ fields: {
  project: { key: 'DEMO' }, summary: 'A task', description: adf('No description provided'), issuetype: { name: 'Task' }, ...extra,
} });

async function connect(t, fixtures = [], env = {}) {
  const base = await serveFixtures(t, fixtures);
  const client = new Client({ name: 'contract-tests', version: '1' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [bin],
    stderr: 'pipe',
    env: {
      JIRA_BASE_URL: base, JIRA_USERNAME: username, JIRA_API_TOKEN: token, JIRA_PROJECT_KEY: 'DEMO',
      ZAPI_BASE_URL: `${base}/connect`, ZAPI_ACCOUNT_ID: accountId, ZAPI_ACCESS_KEY: accessKey, ZAPI_SECRET_KEY: zephyrSecret,
      JIRA_ENABLE_WRITES: 'true', ...env,
    },
  });
  let stderr = '';
  await client.connect(transport);
  const stream = transport.stderr;
  stream.on('data', (chunk) => { stderr += chunk; });
  t.after(async () => {
    const closed = finished(stream);
    await client.close();
    await closed;
    assert.equal(stderr, '');
  });
  const call = (name, args) => client.callTool({ name, arguments: args });
  const writes = new Set(['create-ticket', 'update-ticket', 'add-comment', 'edit-comment', 'delete-comment', 'link-tickets',
    'remove-issue-link', 'move-ticket-to-sprint', 'assign-ticket', 'add-worklog', 'add-test-steps']);
  const approve = (name, args = {}) => call(name, writes.has(name) || (name === 'transition-ticket' && (args.transition_id || args.transition_name))
    ? { confirm: true, ...args } : args);
  const read = async (name, args, error = false) => {
    const response = await approve(name, args);
    assert.equal(Boolean(response.isError), error, JSON.stringify(response.content));
    return JSON.parse(response.content[0].text);
  };
  return { client, call: approve, read, unconfirmed: call };
}

const writeStates = (response) => Object.fromEntries(Object.entries(response.steps).map(([name, step]) => [name, step.state]));

test('the compiled stdio entrypoint advertises strict schemas and write hints', async (t) => {
  const { client } = await connect(t);
  const { tools } = await client.listTools();
  const historic = {
    'create-ticket': ['summary issue_type description custom_fields create_test_ticket parent_epic sprint project_key', 'summary confirm'],
    'get-ticket': ['ticket_id', 'ticket_id'],
    'update-ticket': ['ticket_key summary description sprint custom_fields', 'ticket_key confirm'],
    'search-tickets': ['issue_type max_results additional_criteria', 'issue_type'],
    'search-tickets-jql': ['jql max_results fields', 'jql'],
    'link-tickets': ['outward_issue inward_issue link_type', 'outward_issue inward_issue link_type confirm'],
    'remove-issue-link': ['link_id', 'link_id confirm'],
    'add-comment': ['ticket_key body', 'ticket_key body confirm'],
    'edit-comment': ['ticket_key comment_id body', 'ticket_key comment_id body confirm'],
    'delete-comment': ['ticket_key comment_id', 'ticket_key comment_id confirm'],
    'get-test-steps': ['ticket_key', 'ticket_key'],
    'add-test-steps': ['ticket_key steps', 'ticket_key steps confirm'],
  };
  assert.deepEqual(tools.map(({ name }) => name).sort(), [...Object.keys(historic), 'transition-ticket', 'assign-ticket', 'add-worklog',
    'get-sprints', 'move-ticket-to-sprint', 'get-myself', 'list-worklogs'].sort());
  for (const [name, [keys, required]] of Object.entries(historic)) {
    const schema = tools.find((tool) => tool.name === name).inputSchema;
    for (const key of keys.split(' ')) assert.ok(schema.properties[key], `${name}.${key}`);
    assert.deepEqual(schema.required.sort(), required.split(' ').sort());
    assert.equal(schema.additionalProperties, false);
  }
  assert.equal(tools.find(({ name }) => name === 'create-ticket').inputSchema.properties.confirm.const, true);
  assert.equal(tools.find(({ name }) => name === 'delete-comment').annotations.destructiveHint, true);
  assert.equal(tools.find(({ name }) => name === 'get-ticket').annotations.readOnlyHint, true);
});

test('creates once without the Sprint field and returns the key when the Agile write fails', async (t) => {
  const { read } = await connect(t, [
    { path: issue, method: 'POST', body: task(), json: { key: 'DEMO-7' }, status: 201 },
    { path: sprint, method: 'POST', body: { issues: ['DEMO-7'] }, status: 403, json: { errors: { issues: 'Missing permission' } } },
    { path: sprint, method: 'POST', body: { issues: ['DEMO-7'] }, status: 204 },
  ], { JIRA_SPRINT_FIELD: 'customfield_71' });
  const result = await read('create-ticket', { summary: 'A task', sprint_id: 14 }, true);
  assert.equal(result.ticket_key, 'DEMO-7');
  assert.equal(result.sprint_id, 14);
  assert.deepEqual(writeStates(result), { create_ticket: 'done', move_to_sprint: 'rejected', create_test_ticket: 'not_attempted', link_test_ticket: 'not_attempted' });
  assert.equal(result.steps.move_to_sprint.status, 403);
  assert.match(result.steps.move_to_sprint.recovery, /move-ticket-to-sprint/);
  assert.deepEqual(await read('move-ticket-to-sprint', { ticket_key: 'DEMO-7', sprint_id: 14 }), { ticket_key: 'DEMO-7', sprint_id: 14, moved: true });
});

test('resolves sprint names over all board pages and moves only after updating the issue', async (t) => {
  const { read } = await connect(t, [
    { path: board, query: { startAt: '0', maxResults: '50' }, json: { startAt: 0, isLast: false, values: [{ id: 13, name: 'Earlier', state: 'closed' }] } },
    { path: board, query: { startAt: '1', maxResults: '50' }, json: { startAt: 1, isLast: true, values: [{ id: 14, name: 'Next Sprint', state: 'future' }] } },
    { path: ticket, method: 'PUT', body: { fields: { summary: 'New summary' } }, status: 204 },
    { path: sprint, method: 'POST', body: { issues: ['DEMO-7'] }, status: 204 },
    { path: board, query: { state: 'active', startAt: '0', maxResults: '50' }, json: { isLast: true, values: [{ id: 15, name: 'Now', state: 'active' }] } },
    { path: sprint, method: 'POST', body: { issues: ['DEMO-7'] }, status: 204 },
  ], { JIRA_SPRINT_BOARD_ID: '8' });
  const update = await read('update-ticket', { ticket_key: 'DEMO-7', summary: 'New summary', sprint: 'next sprint' });
  assert.equal(update.sprint_id, 14);
  assert.deepEqual(writeStates(update), { update_ticket: 'done', move_to_sprint: 'done' });
  assert.deepEqual(await read('get-sprints', { board_id: 8 }), { board_id: 8, state: 'active', sprints: [{ id: 15, name: 'Now', state: 'active' }] });
  assert.deepEqual(writeStates(await read('update-ticket', { ticket_key: 'DEMO-7', sprint_id: 14 })), { update_ticket: 'not_attempted', move_to_sprint: 'done' });
});

test('rejects an ambiguous sprint name before any issue write', async (t) => {
  const { read } = await connect(t, [{ path: board, query: { startAt: '0', maxResults: '50' }, json: {
    isLast: true, values: [{ id: 13, name: 'Sprint X', state: 'closed' }, { id: 14, name: 'Sprint X', state: 'active' }],
  } }], { JIRA_SPRINT_BOARD_ID: '8' });
  const failed = await read('create-ticket', { summary: 'A task', sprint: 'Sprint X' }, true);
  assert.match(failed.steps.create_ticket.error, /ambiguous/);
  assert.equal(failed.steps.create_ticket.state, 'not_attempted');
  assert.equal(failed.steps.move_to_sprint.state, 'not_attempted');
});

test('lists transitions by default, rejects ambiguity and posts an ADF comment with the selected transition', async (t) => {
  const path = `${ticket}/transitions`;
  const query = { expand: 'transitions.fields' };
  const transitions = [
    { id: '11', name: 'Finish', to: { name: 'Done' }, fields: { resolution: { required: true } } },
    { id: '12', name: 'FINISH', to: { name: 'Rejected' } },
    { id: '13', name: 'Review', to: { name: 'In review' } },
  ];
  const list = { path, query, json: { transitions } };
  const { read } = await connect(t, [list, list, list, list,
    { path, method: 'POST', body: { transition: { id: '13' }, update: { comment: [{ add: { body: adf('Ready') } }] } }, status: 204 },
    { path: ticket, query: { fields: 'status' }, json: { fields: { status: { name: 'Verified by workflow' } } } },
    list, { path, method: 'POST', body: { transition: { id: '12' } }, status: 204 },
    { path: ticket, query: { fields: 'status' }, status: 403 },
  ]);
  const args = { ticket_key: 'DEMO-7' };
  const listing = await read('transition-ticket', args);
  assert.deepEqual(listing.transitions[0], { id: '11', name: 'Finish', to: 'Done', required_fields: ['resolution'] });
  assert.match((await read('transition-ticket', { ...args, transition_name: 'finish' }, true)).error, /ambiguous/);
  assert.match((await read('transition-ticket', { ...args, transition_id: '13', transition_name: 'finish' }, true)).error, /do not identify the same/);
  assert.equal((await read('transition-ticket', { ...args, transition_name: 'review', comment: 'Ready' })).status, 'Verified by workflow');
  const partial = await read('transition-ticket', { ...args, transition_id: '12', transition_name: 'finish' }, true);
  assert.equal(partial.transition.state, 'done');
  assert.equal(partial.status, 403);
  assert.match(partial.recovery, /do not repeat/);
});

test('get-myself, me, explicit unassignment and the configured assignee default', async (t) => {
  const myself = { path: own, json: { accountId: 'user-a', displayName: 'User A', emailAddress: 'omit' } };
  const assign = (accountId) => ({ path: `${ticket}/assignee`, method: 'PUT', body: { accountId }, status: 204 });
  const create = (accountId) => ({ path: issue, method: 'POST', body: task({ assignee: { accountId } }), json: { key: 'DEMO-7' }, status: 201 });
  const { call, read } = await connect(t, [myself, myself, assign('user-a'), assign(null), assign('user-b'), create('user-default'), myself, create('user-a'), create(null)], {
    JIRA_DEFAULT_ASSIGNEE_ACCOUNT_ID: 'user-default',
  });
  assert.deepEqual(await read('get-myself'), { accountId: 'user-a', displayName: 'User A' });
  for (const [assignee, accountId] of [['me', 'user-a'], ['unassigned', null], ['user-b', 'user-b']]) {
    assert.equal((await read('assign-ticket', { ticket_key: 'DEMO-7', assignee })).accountId, accountId);
  }
  assert.equal((await call('assign-ticket', { ticket_key: 'DEMO-7', assignee: ' ' })).isError, true);
  for (const assignee of [undefined, 'me', 'unassigned']) {
    assert.match((await call('create-ticket', { summary: 'A task', assignee })).content[0].text, /Created ticket DEMO-7/);
  }
});

test('writes only configured aliases, formats each value and allows overriding create defaults', async (t) => {
  const { call } = await connect(t, [
    { path: issue, method: 'POST', status: 201, json: { key: 'DEMO-7' }, body: task({
      issuetype: { name: 'Example type' }, parent: { key: 'DEMO-1' }, customfield_1: 0, customfield_2: adf('Criteria'),
      customfield_3: { id: '11' }, customfield_4: [{ id: '13' }], customfield_5: 'Free text',
    }) },
    { path: ticket, method: 'PUT', status: 204, body: { fields: { customfield_1: 8, customfield_4: [] } } },
  ], {
    JIRA_CUSTOM_FIELDS: JSON.stringify({
      estimate: { id: 'customfield_1', type: 'number' }, notes: { id: 'customfield_2', type: 'adf' },
      choice: { id: 'customfield_3', type: 'select' }, choices: { id: 'customfield_4', type: 'multi_select' },
      reference: { id: 'customfield_5', type: 'text' },
    }),
    JIRA_CREATE_FIELD_DEFAULTS: '{"choice":"11","estimate":3}',
    JIRA_DEFAULT_ISSUE_TYPE: 'Example type',
  });
  assert.equal((await call('update-ticket', { ticket_key: 'DEMO-7', custom_fields: { customfield_6: 1 } })).isError, true);
  assert.equal((await call('update-ticket', { ticket_key: 'DEMO-7', custom_fields: { estimate: '8' } })).isError, true);
  const create = await call('create-ticket', { summary: 'A task', parent_epic: 'DEMO-1',
    custom_fields: { estimate: 0, notes: 'Criteria', choices: ['13'], reference: 'Free text' } });
  assert.match(create.content[0].text, /Created ticket DEMO-7/);
  const update = await call('update-ticket', { ticket_key: 'DEMO-7', custom_fields: { estimate: 8, choices: [] } });
  assert.match(update.content[0].text, /Successfully updated/);
});

test('there is no implicit Jira project, linked ticket, or custom field', async (t) => {
  const { read } = await connect(t, [], { JIRA_PROJECT_KEY: '' });
  assert.match((await read('create-ticket', { summary: 'A task' }, true)).error, /JIRA_PROJECT_KEY/);
  assert.match((await read('search-tickets', { issue_type: 'Task' }, true)).error, /JIRA_PROJECT_KEY/);
  assert.match((await read('create-ticket', { summary: 'A task', project_key: 'DEMO', create_test_ticket: true }, true)).error, /JIRA_TEST_ISSUE_TYPE/);
});

test('Jira validation failures never retry or silently remove requested fields', async (t) => {
  const { read } = await connect(t, [{ path: issue, method: 'POST', body: task({ customfield_7: 'value' }), status: 400 }], {
    JIRA_CUSTOM_FIELDS: '{"reference":{"id":"customfield_7","type":"text"}}',
  });
  const response = await read('create-ticket', { summary: 'A task', custom_fields: { reference: 'value' } }, true);
  assert.equal(response.steps.create_ticket.state, 'rejected');
  assert.equal(response.steps.create_ticket.status, 400);
});

test('returns compact ticket details, latest comments and worklog totals, with raw output as an escape hatch', async (t) => {
  const description = { type: 'doc', version: 1, content: [
    { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Details' }] },
    ...adf('Link', [{ type: 'link', attrs: { href: 'https://example.invalid' } }]).content,
  ] };
  const fields = {
    summary: 'A task', issuetype: { name: 'Task' }, status: { name: 'Open' }, priority: { name: 'Medium' },
    assignee: null, reporter: { accountId: 'user-a', displayName: 'User A', avatarUrls: {} },
    parent: { key: 'DEMO-2', fields: { summary: 'Parent', status: { name: 'Open' } } },
    created: '2026-04-10', updated: '2026-04-11', duedate: null, labels: ['tag'], description,
    customfield_71: [{ id: 14, name: 'Next', state: 'active', goal: 'Extra' }], customfield_72: 'omit',
    timespent: 2400, worklog: { total: 3, worklogs: [{ id: '88' }] },
  };
  const { call, read } = await connect(t, [
    { path: ticket, query: { fields: `${compactFields},customfield_71` }, json: { key: 'DEMO-7', fields } },
    { path: `${ticket}/comment`, query: commentsQuery, json: { total: 10,
      comments: Array.from({ length: 6 }, (_, i) => ({ id: String(10 - i), body: adf(i === 0 ? 'a'.repeat(1_100) : 'hello') })),
    } },
    { path: worklog, query: worklogSummaryQuery, json: { total: 3, worklogs: [{ id: '88' }] } },
    { path: ticket, json: { key: 'DEMO-7', fields } },
  ], { JIRA_SPRINT_FIELD: 'customfield_71' });
  const compact = await read('get-ticket', { ticket_id: 'DEMO-7' });
  assert.equal(compact.key, 'DEMO-7');
  assert.equal(compact.assignee, null);
  assert.deepEqual(compact.reporter, { accountId: 'user-a', displayName: 'User A' });
  assert.deepEqual(compact.parent, { key: 'DEMO-2', summary: 'Parent' });
  assert.deepEqual(compact.sprint, [{ id: 14, name: 'Next', state: 'active' }]);
  assert.equal(compact.description, '## Details\n\n[Link](https://example.invalid)');
  assert.deepEqual(compact.comments.map(({ id }) => id), ['10', '9', '8', '7', '6']);
  assert.equal(compact.comments[0].body.length, 1001);
  assert.deepEqual(compact.worklogs, { total: 3, timeSpentSeconds: 2400 });
  assert.equal(compact.customfield_72, undefined);
  const raw = await call('get-ticket', { ticket_id: 'DEMO-7', raw: true });
  assert.deepEqual(JSON.parse(raw.content[0].text).fields, fields);
});

test('compact ticket reads keep the issue and warn separately when optional sections fail', async (t) => {
  await t.test('both ancillary reads fail', async (t) => {
    const { read } = await connect(t, [
      { path: ticket, query: { fields: compactFields }, json: { key: 'DEMO-7', fields: { summary: 'Still readable', timespent: 3600 } } },
      { path: `${ticket}/comment`, query: commentsQuery, status: 403 },
      { path: worklog, query: worklogSummaryQuery, status: 503 },
    ]);
    const compact = await read('get-ticket', { ticket_id: 'DEMO-7' });
    assert.equal(compact.summary, 'Still readable');
    assert.equal(compact.sprint, undefined);
    assert.equal(compact.comments, undefined);
    assert.deepEqual(compact.worklogs, { timeSpentSeconds: 3600 });
    assert.deepEqual(Object.fromEntries(Object.entries(compact.warnings).map(([part, warning]) => [part, warning.status])),
      { comments: 403, worklogs: 503 });
  });
  await t.test('configured sprint projection is rejected', async (t) => {
    const { read } = await connect(t, [
      { path: ticket, query: { fields: `${compactFields},customfield_99` }, status: 400, json: { errors: { customfield_99: 'Unavailable' } } },
      { path: ticket, query: { fields: compactFields }, json: { key: 'DEMO-7', fields: { summary: 'Still readable' } } },
      { path: `${ticket}/comment`, query: commentsQuery, json: { comments: [] } },
      { path: worklog, query: worklogSummaryQuery, json: { total: 0 } },
    ], { JIRA_SPRINT_FIELD: 'customfield_99' });
    const compact = await read('get-ticket', { ticket_id: 'DEMO-7' });
    assert.equal(compact.summary, 'Still readable');
    assert.deepEqual(compact.comments, []);
    assert.deepEqual(compact.worklogs, { total: 0 });
    assert.deepEqual(Object.keys(compact.warnings), ['sprint']);
  });
});

test('JQL search preserves nulls and requested fields and continues after an empty page', async (t) => {
  const fields = 'summary,assignee,parent,updated,description,customfield_21';
  const jql = 'project = DEMO';
  const args = { jql, fields };
  const query = { fields, jql, maxResults: '10' };
  const { read } = await connect(t, [
    { path: search, query, json: { issues: [], nextPageToken: 'X&Y=A', isLast: false } },
    { path: search, query: { ...query, nextPageToken: 'X&Y=A' }, json: { issues: [{ key: 'DEMO-7', fields: {
      summary: 'A task', assignee: null, parent: { key: 'DEMO-1' }, updated: 'today', customfield_21: 4, status: { name: 'Open' },
    } }], isLast: true } },
    { path: search, query: { jql: 'project = "DEMO" AND issuetype = "Task"', fields: 'summary,status,priority', maxResults: '10' },
      json: { issues: [{ key: 'DEMO-7', fields: { summary: 'A task' } }] } },
  ]);
  assert.deepEqual(await read('search-tickets-jql', args), { tickets: [], count: 0, next_page_token: 'X&Y=A', is_last: false });
  assert.deepEqual(await read('search-tickets-jql', { ...args, next_page_token: 'X&Y=A' }), {
    count: 1, is_last: true, tickets: [{ key: 'DEMO-7', summary: 'A task', assignee: null, parent: { key: 'DEMO-1' }, updated: 'today', customfield_21: 4 }],
  });
  assert.deepEqual(await read('search-tickets', { issue_type: 'Task' }), { count: 1, tickets: [{ key: 'DEMO-7', summary: 'A task' }] });
});

test('worklogs accept either duration format and use Jira-confirmed data across pages', async (t) => {
  const started = '2026-04-02T06:10:00.000+0000';
  const work = { id: '9001', started, timeSpentSeconds: 2400, timeSpent: '40m' };
  const comment = adf('Investigation', [{ type: 'strong' }]);
  const { client, read } = await connect(t, [
    { path: worklog, method: 'POST', body: { timeSpentSeconds: 2400, started, comment }, json: work, status: 201 },
    { path: worklog, method: 'POST', body: { timeSpent: '1h' }, json: { ...work, id: '9002', timeSpentSeconds: 3600, timeSpent: '1h' }, status: 201 },
    { path: worklog, query: { startAt: '0', maxResults: '1' }, json: { startAt: 0, maxResults: 1, total: 2,
      worklogs: [{ ...work, comment, author: { accountId: 'a', displayName: 'A', avatarUrls: {} } }],
    } },
    { path: worklog, query: { startAt: '1', maxResults: '1' }, json: { startAt: 1, maxResults: 1, total: 2, worklogs: [{ ...work, id: '9002' }] } },
  ]);
  const args = { ticket_key: 'DEMO-7' };
  assert.match((await read('add-worklog', args, true)).error, /exactly one/);
  assert.match((await read('add-worklog', { ...args, time_spent: '1h', time_spent_seconds: 1 }, true)).error, /exactly one/);
  const noTimezone = () => client.callTool({ name: 'add-worklog', arguments: { ...args, confirm: true, time_spent: '1h', started: '2026-04-02T08:10:00' } });
  const rejected = await noTimezone().catch((error) => error);
  assert.ok(rejected instanceof Error || rejected.isError);
  assert.deepEqual(await read('add-worklog', { ...args, time_spent_seconds: 2400, started: '2026-04-02T08:10:00+02:00', comment: '**Investigation**' }), { ...args, ...work });
  assert.equal((await read('add-worklog', { ...args, time_spent: '1h' })).timeSpentSeconds, 3600);
  const page = await read('list-worklogs', { ...args, max_results: 1 });
  assert.equal(page.next_start_at, 1);
  assert.deepEqual(page.worklogs, [{ ...work, comment: '**Investigation**', author: { accountId: 'a', displayName: 'A' } }]);
  const last = await read('list-worklogs', { ...args, start_at: 1, max_results: 1 });
  assert.equal(last.next_start_at, undefined);
  assert.equal(last.worklogs[0].id, '9002');
});

test('historical comment, link and Zephyr tools reach the original endpoints', async (t) => {
  const zephyr = { path: '/connect/public/rest/api/1.0/teststep/17', query: { projectId: '99' } };
  const ids = { path: ticket, query: { fields: 'project' }, json: { id: '17', fields: { project: { id: '99' } } } };
  const { call } = await connect(t, [
    { path: `${ticket}/comment`, method: 'POST', body: { body: adf('Hi') }, json: { id: '22' }, status: 201 },
    { path: `${ticket}/comment/22`, method: 'PUT', body: { body: adf('Updated') }, status: 204 },
    { path: `${ticket}/comment/22`, method: 'DELETE', status: 204 },
    { path: '/rest/api/3/issueLink', method: 'POST', body: { outwardIssue: { key: 'DEMO-7' }, inwardIssue: { key: 'DEMO-8' }, type: { name: 'Relates' } }, status: 201 },
    { path: '/rest/api/3/issueLink/35', method: 'DELETE', status: 204 },
    ids, { ...zephyr, json: [{ id: 1, orderId: 1, step: 'Verify' }] },
    ids, { ...zephyr, method: 'POST', body: { projectId: '99', step: 'Confirm', data: '', result: '' }, json: { id: 2 }, status: 201 },
  ]);
  const args = { ticket_key: 'DEMO-7' };
  for (const [name, params] of [
    ['add-comment', { ...args, body: 'Hi' }], ['edit-comment', { ...args, comment_id: '22', body: 'Updated' }],
    ['delete-comment', { ...args, comment_id: '22' }], ['link-tickets', { outward_issue: 'DEMO-7', inward_issue: 'DEMO-8', link_type: 'Relates' }],
    ['remove-issue-link', { link_id: '35' }],
  ]) assert.ok(!(await call(name, params)).isError);
  const listed = await call('get-test-steps', args);
  assert.equal(JSON.parse(listed.content[0].text).steps[0].step, 'Verify');
  const added = await call('add-test-steps', { ...args, steps: [{ step: 'Confirm' }] });
  assert.ok(!added.isError);
  assert.equal(added.content[0].text, 'Successfully added 1 test step(s) to ticket DEMO-7:\n\nStep 1: Added successfully');
  assert.deepEqual(JSON.parse(added.content[1].text), { ticket_key: 'DEMO-7', steps: [{ step: 1, state: 'done' }] });
});

test('comment and worklog previews never show part of a configured credential', async (t) => {
  const body = adf(`${'z'.repeat(995)}${token} tail`);
  const { call } = await connect(t, [
    { path: ticket, query: { fields: compactFields }, json: { key: 'DEMO-7', fields: {} } },
    { path: `${ticket}/comment`, query: commentsQuery, json: { comments: [{ id: '1', body }] } },
    { path: worklog, query: worklogSummaryQuery, json: { total: 0 } },
    { path: worklog, query: { startAt: '0', maxResults: '20' }, json: { total: 1, worklogs: [{ id: '2', comment: body }] } },
  ]);
  for (const response of [await call('get-ticket', { ticket_id: 'DEMO-7' }), await call('list-worklogs', { ticket_key: 'DEMO-7' })]) {
    assert.equal(Boolean(response.isError), false);
    assert.match(response.content[0].text, /z\[REDA…/);
    assert.ok(!response.content[0].text.includes(`z${token.slice(0, 3)}`));
  }
});

test('cancelling a Zephyr batch stops before the next step is sent', async (t) => {
  const controller = new AbortController();
  let client;
  let answered;
  const firstStep = new Promise((resolve) => { answered = resolve; });
  ({ client } = await connect(t, [
    { path: ticket, query: { fields: 'project' }, json: { id: '17', fields: { project: { id: '99' } } } },
    // A second step would be an unexpected request and fail the fixture server.
    { path: '/connect/public/rest/api/1.0/teststep/17', query: { projectId: '99' }, method: 'POST', status: 201,
      body: { projectId: '99', step: 'First', data: '', result: '' },
      beforeResponse: async () => {
        controller.abort();
        // Messages are ordered, so the ping reply proves that the cancellation was received.
        await client.ping();
        answered();
      } },
  ]));
  await assert.rejects(client.callTool({ name: 'add-test-steps', arguments: {
    ticket_key: 'DEMO-7', confirm: true, steps: [{ step: 'First' }, { step: 'Second' }],
  } }, undefined, { signal: controller.signal }));
  await firstStep;
  // Leave enough time for a second request to be sent if cancellation were ignored.
  await new Promise((resolve) => setTimeout(resolve, 500));
});

test('an uncertain Agile write does not block the linked Test; recovery moves only the Story', async (t) => {
  const story = { path: issue, method: 'POST', status: 201, json: { key: 'DEMO-7' }, body: task({
    issuetype: { name: 'Story' },
  }) };
  const testIssue = { path: issue, method: 'POST', status: 201, json: { key: 'DEMO-8' }, body: { fields: {
    project: { key: 'DEMO' }, summary: 'DEMO-7 A task', description: adf('A task'), issuetype: { name: 'Test' },
  } } };
  const link = { path: '/rest/api/3/issueLink', method: 'POST', body: {
    outwardIssue: { key: 'DEMO-7' }, inwardIssue: { key: 'DEMO-8' }, type: { name: 'Tests' },
  } };
  const move = { path: sprint, method: 'POST', body: { issues: ['DEMO-7'] } };
  const { call, read } = await connect(t, [
    story, { ...move, networkFailure: true }, testIssue, { ...link, status: 204 },
    { path: ticket, query: {}, json: { key: 'DEMO-7', fields: { customfield_71: [] } } },
    { ...move, status: 204 }, story, testIssue, { ...link, status: 503 },
    story, { ...testIssue, status: 201, json: {} },
  ], linkedTestEnv);
  const payload = { summary: 'A task', issue_type: 'Story', create_test_ticket: true };
  const partial = await read('create-ticket', { ...payload, sprint_id: 14 }, true);
  assert.equal(partial.ticket_key, 'DEMO-7');
  assert.equal(partial.test_ticket_key, 'DEMO-8');
  assert.deepEqual(writeStates(partial), { create_ticket: 'done', move_to_sprint: 'uncertain', create_test_ticket: 'done', link_test_ticket: 'done' });
  assert.match(partial.steps.move_to_sprint.recovery, /check.*get-ticket.*before retrying/i);
  const check = await call('get-ticket', { ticket_id: partial.ticket_key, raw: true });
  assert.deepEqual(JSON.parse(check.content[0].text).fields.customfield_71, []);
  const recovered = await read('move-ticket-to-sprint', { ticket_key: partial.ticket_key, sprint_id: partial.sprint_id });
  assert.equal(recovered.moved, true);
  const error = await read('create-ticket', payload, true);
  assert.equal(error.ticket_key, 'DEMO-7');
  assert.equal(error.test_ticket_key, 'DEMO-8');
  assert.equal(error.steps.link_test_ticket.state, 'uncertain');
  assert.equal(error.steps.link_test_ticket.status, 503);
  assert.match(error.steps.link_test_ticket.recovery, /Check issue links/);
  const unknownTest = await read('create-ticket', payload, true);
  assert.equal(unknownTest.ticket_key, 'DEMO-7');
  assert.equal(unknownTest.test_ticket_key, undefined);
  assert.equal(unknownTest.test_project_key, 'DEMO');
  assert.equal(unknownTest.steps.create_test_ticket.state, 'uncertain');
  assert.match(unknownTest.steps.create_test_ticket.recovery, /confirmed absent/);
  assert.equal(unknownTest.steps.link_test_ticket.state, 'not_attempted');
});

test('Zephyr partial errors contain no JWT, access key or secret key', async (t) => {
  const { call } = await connect(t, [
    { path: ticket, query: { fields: 'project' }, json: { id: '17', fields: { project: { id: '99' } } } },
    { path: '/connect/public/rest/api/1.0/teststep/17', query: { projectId: '99' },
      method: 'POST', body: { projectId: '99', step: 'Confirm', data: '', result: '' }, status: 401, echoSecrets: true },
  ]);
  const response = await call('add-test-steps', { ticket_key: 'DEMO-7', steps: [{ step: 'Confirm' }] });
  assert.equal(response.isError, true);
  assert.equal(response.content[0].text, 'Some test steps could not be added to ticket DEMO-7:\n\nStep 1: Failed - Status: 401 Unauthorized');
  const data = JSON.parse(response.content[1].text);
  assert.equal(data.steps[0].status, 401);
  assert.equal(data.steps[0].state, 'rejected');
  assert.match(data.steps[0].error, /check your configured credentials/);
  assert.doesNotMatch(JSON.stringify(response), /eyJ|TEST_ONLY_ZEPHYR_|RAW_RESPONSE_SENTINEL/);
});

test('Zephyr stops after a 5xx without resending the uncertain step or attempting later steps', async (t) => {
  const zephyr = { path: '/connect/public/rest/api/1.0/teststep/17', query: { projectId: '99' }, method: 'POST' };
  const { call } = await connect(t, [
    { path: ticket, query: { fields: 'project' }, json: { id: '17', fields: { project: { id: '99' } } } },
    { ...zephyr, body: { projectId: '99', step: 'First', data: '', result: '' }, status: 201 },
    { ...zephyr, body: { projectId: '99', step: 'Second', data: '', result: '' }, status: 502 },
  ]);
  const response = await call('add-test-steps', { ticket_key: 'DEMO-7', steps: ['First', 'Second', 'Third'].map((step) => ({ step })) });
  assert.equal(response.isError, true);
  assert.match(response.content[0].text, /Step 1: Added successfully\nStep 2: Outcome uncertain.*\nStep 3: Not attempted/);
  const data = JSON.parse(response.content[1].text);
  assert.equal(data.ticket_key, 'DEMO-7');
  assert.deepEqual(data.steps.map(({ state }) => state), ['done', 'uncertain', 'not_attempted']);
  assert.equal(data.steps[1].status, 502);
  assert.match(data.steps[1].recovery, /get-test-steps.*before retrying/);
});

test('an unresolved primary write leaves dependent steps not attempted', async (t) => {
  const { read } = await connect(t, [
    { path: issue, method: 'POST', body: task({ issuetype: { name: 'Story' } }), status: 503 },
    { path: ticket, method: 'PUT', body: { fields: { summary: 'New summary' } }, networkFailure: true },
    { path: ticket, method: 'PUT', body: { fields: { summary: 'New summary' } }, status: 204 },
    { path: sprint, method: 'POST', body: { issues: ['DEMO-7'] }, status: 504 },
  ], linkedTestEnv);
  const created = await read('create-ticket', { summary: 'A task', issue_type: 'Story', create_test_ticket: true, sprint_id: 14 }, true);
  assert.deepEqual(writeStates(created), { create_ticket: 'uncertain', move_to_sprint: 'not_attempted', create_test_ticket: 'not_attempted', link_test_ticket: 'not_attempted' });
  assert.equal(created.steps.create_ticket.status, 503);
  assert.match(created.steps.create_ticket.recovery, /Search Jira/);
  const args = { ticket_key: 'DEMO-7', summary: 'New summary', sprint_id: 14 };
  const updateInterrupted = await read('update-ticket', args, true);
  assert.deepEqual(writeStates(updateInterrupted), { update_ticket: 'uncertain', move_to_sprint: 'not_attempted' });
  assert.match(updateInterrupted.steps.update_ticket.recovery, /Check the ticket's fields/);
  const moveInterrupted = await read('update-ticket', args, true);
  assert.deepEqual(writeStates(moveInterrupted), { update_ticket: 'done', move_to_sprint: 'uncertain' });
  assert.equal(moveInterrupted.ticket_key, 'DEMO-7');
  assert.equal(moveInterrupted.steps.move_to_sprint.status, 504);
});

test('HTTP failures are safe MCP errors, GET honors Retry-After and uncertain writes are not retried', async (t) => {
  const { read } = await connect(t, [
    { path: issue, method: 'POST', body: task(), status: 401, echoSecrets: true },
    { path: own, status: 403, text: `not JSON ${token}` },
    { path: own, status: 429, headers: { 'Retry-After': '0' } },
    { path: own, json: { accountId: 'user-a' } },
    { path: own, status: 429, headers: { 'Retry-After': '1000' } },
    { path: issue, method: 'POST', body: task(), status: 429, headers: { 'Retry-After': '0' } },
    { path: issue, method: 'POST', body: task(), networkFailure: true },
    { path: own, json: { accountId: 'user-b' } },
  ]);
  const error = (await read('create-ticket', { summary: 'A task' }, true)).steps.create_ticket;
  assert.equal(error.status, 401);
  assert.equal(error.state, 'rejected');
  assert.equal(error.operation, 'create ticket');
  assert.match(error.error, /check your configured credentials/);
  for (const secret of [token, username, basic, 'RAW_RESPONSE_SENTINEL', 'Summary rejected', 'Denied']) {
    assert.ok(!JSON.stringify(error).includes(secret));
  }
  const nonJson = await read('get-myself', {}, true);
  assert.equal(nonJson.status, 403);
  assert.ok(!JSON.stringify(nonJson).includes(token));
  assert.equal((await read('get-myself')).accountId, 'user-a');
  assert.equal((await read('get-myself', {}, true)).status, 429);
  assert.equal((await read('create-ticket', { summary: 'A task' }, true)).steps.create_ticket.status, 429);
  const uncertain = (await read('create-ticket', { summary: 'A task' }, true)).steps.create_ticket;
  assert.equal(uncertain.state, 'uncertain');
  assert.match(uncertain.error, /verify whether the write succeeded/);
  assert.ok(!JSON.stringify(uncertain).includes(token));
  assert.equal((await read('get-myself')).accountId, 'user-b');
});

test('read-only mode blocks every mutation before any upstream call, but allows listing transitions', async (t) => {
  const { read, call } = await connect(t, [{ path: `${ticket}/transitions`, query: { expand: 'transitions.fields' }, json: { transitions: [] } }], {
    JIRA_ENABLE_WRITES: '',
  });
  const args = { ticket_key: 'DEMO-7' };
  for (const [tool, input] of [
    ['create-ticket', { summary: 'A task' }], ['update-ticket', { ...args, summary: 'New summary' }],
    ['add-comment', { ...args, body: 'One comment' }], ['edit-comment', { ...args, comment_id: '12', body: 'Edited' }],
    ['delete-comment', { ...args, comment_id: '12' }], ['link-tickets', { outward_issue: 'DEMO-7', inward_issue: 'DEMO-8', link_type: 'Relates' }],
    ['remove-issue-link', { link_id: '12' }], ['transition-ticket', { ...args, transition_id: '12' }],
    ['move-ticket-to-sprint', { ...args, sprint_id: 14 }], ['assign-ticket', { ...args, assignee: 'me' }],
    ['add-worklog', { ...args, time_spent: '1h' }], ['add-test-steps', { ...args, steps: [{ step: 'Verify' }] }],
  ]) {
    assert.match((await read(tool, input, true)).error, /read-only/i, tool);
  }
  assert.equal((await call('transition-ticket', { ...args, comment: 'Not a read parameter' })).isError, true);
  assert.deepEqual(await read('transition-ticket', args), { ...args, transitions: [] });
});

test('missing confirmation, malformed IDs, unsafe lengths and unknown fields fail before HTTP', async (t) => {
  const { unconfirmed } = await connect(t);
  for (const [tool, input] of [
    ['create-ticket', { summary: 'A task' }], ['delete-comment', { ticket_key: 'DEMO-7', comment_id: '1', confirm: false }],
    ['delete-comment', { ticket_key: 'DEMO-7', comment_id: '../2', confirm: true }],
    ['transition-ticket', { ticket_key: 'DEMO-7', transition_id: '1' }],
    ['get-ticket', { ticket_id: '..' }],
    ['search-tickets-jql', { jql: ' '.repeat(5) }], ['search-tickets-jql', { jql: 'project = DEMO', max_results: 2.5 }],
    ['add-comment', { ticket_key: 'DEMO-7', body: 'x'.repeat(32_001), confirm: true }],
    ['get-myself', { [token]: token }], ['create-ticket', { summary: 'Wrong flag', confirmed: true }],
    ['add-test-steps', { ticket_key: 'DEMO-7', confirm: true, steps: [{ step: 'Verify', unexpected: true }] }],
  ]) {
    const response = await unconfirmed(tool, input);
    assert.equal(response.isError, true, tool);
    assert.ok(!JSON.stringify(response).includes(token), tool);
  }
});

test('filters configured credentials and authentication tokens even in successful raw responses and SDK errors', async (t) => {
  const fields = { [token]: zephyrSecret, summary: username, nested: [`Basic ${basic}`, 'JWT eyJfoo.bar.baz', accessKey, accountId] };
  const { read, unconfirmed } = await connect(t, [{ path: ticket, json: { key: 'DEMO-7', fields } }]);
  const raw = await read('get-ticket', { ticket_id: 'DEMO-7', raw: true });
  assert.deepEqual(raw.fields, { '[REDACTED]': '[REDACTED]', summary: '[REDACTED]', nested: Array(4).fill('[REDACTED]') });
  const error = await unconfirmed(token, {});
  assert.equal(error.isError, true);
  assert.ok(!JSON.stringify(error).includes(token));
});

test('startup errors name only invalid settings', () => {
  const run = spawnSync(process.execPath, [bin], { encoding: 'utf8', env: {
    JIRA_BASE_URL: `http://${username}:${token}@example.invalid`, JIRA_USERNAME: username, JIRA_API_TOKEN: token,
  } });
  assert.equal(run.status, 1);
  assert.equal(run.stdout, '');
  assert.match(run.stderr, /JIRA_BASE_URL/);
  assert.ok(!run.stderr.includes(token));
  assert.ok(!run.stderr.includes(username));
});

test('authenticated upstream requests never follow redirects', async (t) => {
  const { read } = await connect(t, [{ path: own, status: 302, headers: { Location: '/redirected' } }]);
  assert.match((await read('get-myself', {}, true)).error, /request failed/);
});
