import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { buildModel, combine, conditionText, decide, layoutSteps, locate, parseSource, pointerAt, referenceText, shorthandApprovals, shorthandDenials } from '../src/model/index.js';

const vendorSpec = new URL('../node_modules/@agenticworkflowprotocol/validator/vendor/awp/spec/', import.meta.url);
const examplesOf = (version) => fileURLToPath(new URL(`${version}/examples/`, vendorSpec));
const examplesDir = examplesOf('v1alpha1');
const example = (name, dir = examplesDir) => readFileSync(dir + name, 'utf8');

test('every manifest example of the specification builds a model', () => {
  for (const version of ['v1alpha1', 'v1alpha2', 'v1alpha3', 'v1alpha4', 'v1alpha5', 'v1']) {
    const dir = examplesOf(version);
    const files = readdirSync(dir).filter((f) => /\.(workflow|agent|policy|run|model)\.yaml$/.test(f));
    assert.ok(files.length >= 5, version);
    for (const f of files) {
      const m = buildModel(parse(example(f, dir)));
      assert.ok(m.kind && m.name, `${version}/${f}`);
    }
  }
});

test('image-review (v1alpha2): an iterating step carries its list, bound and concurrency', () => {
  const m = buildModel(parse(example('image-review.workflow.yaml', examplesOf('v1alpha2'))));
  const byId = Object.fromEntries(m.steps.map((s) => [s.id, s]));
  assert.deepEqual(byId.scan.forEach, { items: 'steps.images.outputs.refs', maxItems: 20, concurrency: 2 });
  assert.equal(byId.images.forEach, undefined);
  assert.deepEqual(m.graph.nodes.map((n) => n.level), [0, 1, 2]);
});

test('v1alpha3: version, owner, classification and risk are read from spec', () => {
  const m = buildModel(parse(example('image-review.workflow.yaml', examplesOf('v1alpha3'))));
  assert.equal(m.version, '0.1.0');
  assert.deepEqual(m.owner, { team: 'platform-team', contact: undefined });
  assert.equal(m.classification, 'internal');
  assert.equal(m.risk.level, 'low');
  assert.equal(m.governancePointer, '/spec');
  assert.equal(m.steps.find((s) => s.id === 'scan').forEach.concurrency, 2);
  // v1alpha2 keeps them in metadata.
  assert.equal(buildModel(parse(example('image-review.workflow.yaml', examplesOf('v1alpha2')))).governancePointer, '/metadata');
});

test('v1alpha3: WorkflowRun shows namespace and the referenced workflow', () => {
  const m = buildModel(parse(example('vulnerability-fixer.run.yaml', examplesOf('v1alpha3'))));
  assert.equal(m.kind, 'WorkflowRun');
  assert.equal(m.namespace, 'security');
  assert.deepEqual(m.workflowRef, { name: 'vulnerability-fixer', version: '0.1.0' });
});

test('v1alpha3: input steps and extensions objects of steps', () => {
  const m = buildModel({
    apiVersion: 'awp.agenticworkflowprotocol.org/v1alpha3',
    kind: 'Workflow',
    metadata: { name: 'x' },
    spec: { workflow: [{ id: 'ask', type: 'input', input: { message: 'Which?' }, extensions: { 'x-step': 1 } }] },
  });
  assert.equal(m.steps[0].type, 'input');
  assert.deepEqual(m.steps[0].input, { message: 'Which?' });
  assert.deepEqual(m.steps[0].extensions, ['x-step']);
  assert.deepEqual(m.extensions.map((e) => e.pointer), ['/spec/workflow/0/extensions/x-step']);
});

test('cve-risk-then-fix (v1alpha4): conditional workflow step with its child workflow', () => {
  const m = buildModel(parse(example('cve-risk-then-fix.yaml', examplesOf('v1alpha4'))));
  assert.equal(m.governancePointer, '/spec');
  assert.equal(m.version, '0.1.0');
  const byId = Object.fromEntries(m.steps.map((s) => [s.id, s]));
  assert.equal(byId.fix.type, 'workflow');
  assert.equal(byId.fix.when, 'steps.risk.outputs.affected == true');
  assert.deepEqual(byId.fix.workflow, {
    ref: 'cve-fixer',
    version: '^0.5.0',
    inputs: { repository: '${{ inputs.repository }}', cve: '${{ inputs.cve }}' },
    wait: true,
  });
  assert.equal(byId.report.when, undefined);
  assert.equal(byId.report.workflow, undefined);
  assert.deepEqual(m.graph.nodes.map((n) => n.level), [0, 1, 1]);
  assert.deepEqual(m.actions.find((a) => a.action === 'workflow.start').exposedTo, ['step fix']);
});

test('workflow step: wait defaults to true, malformed payloads are tolerated', () => {
  const step = (workflow) => buildModel({ apiVersion: 'awp.agenticworkflowprotocol.org/v1alpha4', kind: 'Workflow', metadata: { name: 'x' }, spec: { workflow: [{ id: 'a', type: 'workflow', when: 'true', workflow }] } }).steps[0];
  assert.deepEqual(step({ ref: 'child' }).workflow, { ref: 'child', version: undefined, inputs: undefined, wait: true });
  assert.equal(step({ ref: 'child', wait: false }).workflow.wait, false);
  assert.equal(step('child').workflow, undefined);
  assert.equal(step({ ref: 1, inputs: [] }).workflow.ref, undefined);
  assert.equal(step({}).when, 'true');
});

test('forEach without concurrency defaults to one item at a time', () => {
  const m = buildModel({ kind: 'Workflow', metadata: { name: 'x' }, spec: { workflow: [{ id: 'a', agent: 'w', forEach: { items: '${{ inputs.files }}', maxItems: 3 } }] } });
  assert.deepEqual(m.steps[0].forEach, { items: 'inputs.files', maxItems: 3, concurrency: 1 });
});

test('vulnerability-fixer: steps, levels, actions and policy shorthands', () => {
  const m = buildModel(parse(example('vulnerability-fixer.workflow.yaml')));
  assert.deepEqual(m.steps.map((s) => [s.id, s.type]), [['investigate', 'agent'], ['fix', 'agent'], ['test', 'command']]);
  assert.deepEqual(m.graph.nodes.map((n) => n.level), [0, 1, 2]);
  const byAction = Object.fromEntries(m.actions.map((a) => [a.action, a]));
  // listed tools of the researcher
  assert.equal(byAction['github.search_code'].exposure, 'listed');
  // the fixer gets all tools of the server; tools known from action groups are shown
  assert.equal(byAction['github.merge_pull_request'].exposure, 'all-tools');
  assert.deepEqual(byAction['github.merge_pull_request'].deniedByPolicy, ['policies.merge.allow']);
  assert.ok(byAction['github.merge_pull_request'].groups.includes('git.merge'));
  // group names are not tools
  assert.equal(byAction['github.read'], undefined);
  assert.equal(byAction['shell.execute'].exposedTo[0], 'step test');
  assert.equal(byAction['shell.execute'].allowed, true);
});

test('invoice-processing: approval required for the payment draft', () => {
  const m = buildModel(parse(example('invoice-processing.workflow.yaml')));
  const draft = m.actions.find((a) => a.action === 'erp.create_payment_draft');
  assert.ok(draft.approval.length > 0);
});

test('kind Agent and kind Policy', () => {
  const agent = buildModel(parse(example('invoice-extractor.agent.yaml')));
  assert.equal(agent.agents.length, 1);
  assert.equal(agent.steps.length, 0);
  const policy = buildModel(parse(example('no-production-autonomy.policy.yaml')));
  assert.ok(policy.rules.length > 0);
  assert.deepEqual(policy.actions, []);
});

test('permissions: deny wins, default deny, absent permissions allow, all levels must allow', () => {
  const groups = { 'git.merge': ['gh.merge'] };
  assert.equal(decide(undefined, 'gh.merge').allowed, true);
  assert.equal(decide({}, 'gh.merge').allowed, false);
  assert.equal(decide({ default: 'allow' }, 'gh.merge').allowed, true);
  assert.equal(decide({ tools: { 'gh.*': { allow: true }, 'git.merge': { allow: false } } }, 'gh.merge', groups).allowed, false);
  assert.equal(decide({ tools: { 'gh.*': { allow: true } } }, 'gh.read').reason, 'allowed by gh.*');
  const both = combine([{ scope: 'workflow', permissions: { tools: { 'gh.merge': { allow: true } } } }, { scope: 'agent a', permissions: { default: 'deny' } }], 'gh.merge');
  assert.equal(both.allowed, false);
  assert.match(both.reason, /^agent a: default: deny/);
  assert.deepEqual(shorthandDenials({ merge: { allow: false } }, 'gh.merge', groups), ['policies.merge.allow']);
  assert.deepEqual(shorthandDenials({ merge: { allow: true } }, 'gh.merge', groups), []);
});

test('extension fields are collected with their pointer', () => {
  const m = buildModel({ kind: 'Workflow', spec: { workflow: [{ id: 'a', 'x-example-tool': { call: 'x/y' } }] }, 'x-example-root': 1 });
  assert.deepEqual(m.extensions.map((x) => x.pointer).sort(), ['/spec/workflow/0/x-example-tool', '/x-example-root']);
  assert.deepEqual(m.steps[0].extensions, ['x-example-tool']);
});

test('layout: dependencies above dependents, cycles do not hang', () => {
  const g = layoutSteps([{ id: 'a', dependsOn: [] }, { id: 'b', dependsOn: ['a'] }, { id: 'c', dependsOn: ['a'] }, { id: 'd', dependsOn: ['b', 'c'] }]);
  assert.deepEqual(g.nodes.map((n) => [n.id, n.level]), [['a', 0], ['b', 1], ['c', 1], ['d', 2]]);
  assert.equal(g.edges.length, 4);
  const cyclic = layoutSteps([{ id: 'x', dependsOn: ['y'] }, { id: 'y', dependsOn: ['x'] }, { id: 'z', dependsOn: [] }]);
  assert.equal(cyclic.nodes.length, 3);
  assert.equal(layoutSteps([]).height, 0);
});

test('tolerates invalid input', () => {
  for (const v of [undefined, null, 42, 'text', [], { spec: 'x' }, { kind: 'Workflow', spec: { agents: 'x', workflow: [null, 1, { dependsOn: 'a' }] } }]) {
    assert.doesNotThrow(() => buildModel(v));
  }
});

test('source positions: pointer to line and offset to pointer, also in later documents', () => {
  const text = example('vulnerability-fixer.workflow.yaml');
  const source = parseSource(text);
  const fix = locate(source, 0, '/spec/workflow/1');
  assert.equal(text.split('\n')[fix.line - 1].trim(), '- id: fix');
  const agentLine = locate(source, 0, '/spec/agents/1/model/name');
  assert.equal(text.split('\n')[agentLine.line - 1].trim(), 'name: qwen3');
  const offset = text.indexOf('npm test');
  assert.deepEqual(pointerAt(source, offset), { document: 0, pointer: '/spec/workflow/2/command' });
  const multi = `a: 1\n---\nkind: Workflow\nspec:\n  workflow:\n    - id: s\n`;
  assert.deepEqual(pointerAt(parseSource(multi), multi.indexOf('id: s') + 1), { document: 1, pointer: '/spec/workflow/0/id' });
});

test('ticket-optimizer (v1alpha5): tool steps without a model, schemas between the steps', () => {
  const m = buildModel(parse(example('ticket-optimizer.workflow.yaml', examplesOf('v1alpha5'))));
  assert.equal(m.version, '0.1.0', 'v1alpha5 keeps the governance fields in spec');
  assert.deepEqual(m.steps.map((s) => [s.id, s.type, s.agent, s.tool?.action]), [['read', 'tool', undefined, 'jira.getTicket'], ['optimize', 'agent', 'optimizer', undefined], ['write', 'tool', undefined, 'jira.writeTicket']]);
  // The agent has no tools: only the tool steps expose the actions of the ticket server.
  assert.deepEqual(m.agents[0].tools, []);
  assert.deepEqual(m.actions.map((a) => [a.action, a.exposedTo, a.allowed]), [['jira.getTicket', ['step read'], true], ['jira.writeTicket', ['step write'], true]]);
  // Only the workflow permissions apply to a tool step.
  assert.deepEqual(m.actions[1].permission[0].levels.map((l) => l.scope), ['workflow']);
  assert.deepEqual(m.steps[0].outputs[0].schema, { ref: 'Ticket' });
  assert.equal(m.steps[0].outputs[0].onInvalid, 'fail');
  assert.equal(m.steps[1].outputs[0].onInvalid, 'retry');
  assert.deepEqual(m.steps[2].args, { id: '${{ steps.read.outputs.ticket.id }}', fields: '${{ steps.optimize.outputs.update }}' });
  assert.equal(m.steps[2].argsSchema.closed, true);
  assert.deepEqual(m.steps[2].argsSchema.fields.map((f) => [f.name, f.required, f.type]), [['id', true, 'string'], ['fields', true, 'TicketUpdate']]);
  assert.deepEqual(m.schemas.map((s) => [s.name, s.pointer, s.type, s.fields.length]), [['Ticket', '/spec/schemas/Ticket', 'object', 3], ['TicketUpdate', '/spec/schemas/TicketUpdate', 'object', 2]]);
  assert.deepEqual(m.agents[0].model.parameters, { temperature: 0.2 });
});

test('v1 HTTP APIs: operations, the request of a tool step, malformed entries are tolerated', () => {
  const doc = {
    apiVersion: 'awp.agenticworkflowprotocol.org/v1',
    kind: 'Workflow',
    metadata: { name: 'http' },
    spec: {
      httpApis: [
        { name: 'jira', baseUrl: 'https://tickets.example.com/rest/api/3/', auth: { secretRef: 'JIRA_TOKEN' }, headers: [{ name: 'Accept', value: 'application/json' }], operations: [
          { name: 'getTicket', method: 'GET', path: '/issue/{id}', query: ['fields'] },
          { name: 'writeTicket', method: 'PUT', path: '/issue/{id}', body: 'update' },
        ] },
        { name: 'keyed', baseUrl: 'https://api.example.com', auth: { secretRef: 'KEY', scheme: 'header', header: 'X-Api-Key' }, operations: 'none' },
        'broken',
      ],
      permissions: { default: 'deny', tools: { 'jira.getTicket': { allow: true } } },
      workflow: [
        { id: 'read', type: 'tool', tool: { server: 'jira', name: 'getTicket' }, args: { id: 'ABC-1' } },
        { id: 'write', type: 'tool', tool: { server: 'jira', name: 'writeTicket' } },
        { id: 'gone', type: 'tool', tool: { server: 'jira', name: 'deleteTicket' } },
        { id: 'mcp', type: 'tool', tool: { server: 'other', name: 'x' } },
      ],
    },
  };
  const m = buildModel(doc);
  assert.deepEqual(m.httpApis.map((a) => [a.name, a.auth?.scheme, a.auth?.header, a.operations.length]), [['jira', 'bearer', undefined, 2], ['keyed', 'header', 'X-Api-Key', 0]]);
  assert.deepEqual(m.httpApis[0].operations[0], { name: 'getTicket', description: undefined, method: 'GET', path: '/issue/{id}', query: ['fields'], body: undefined });
  assert.deepEqual(m.steps[0].tool.http, { api: 'jira', known: true, method: 'GET', url: 'https://tickets.example.com/rest/api/3/issue/{id}', query: ['fields'], body: undefined });
  assert.equal(m.steps[1].tool.http.body, 'update');
  assert.deepEqual(m.steps[2].tool.http, { api: 'jira', known: false });
  assert.equal('http' in m.steps[3].tool, false, 'a server that is not an HTTP API stays an MCP server');
  // The actions of HTTP operations are governed like every other tool step.
  assert.deepEqual(m.actions.map((a) => [a.action, a.allowed]), [['jira.deleteTicket', false], ['jira.getTicket', true], ['jira.writeTicket', false], ['other.x', false]]);
  assert.deepEqual(buildModel({ kind: 'Agent', spec: { httpApis: [{ name: 'x' }] } }).httpApis, []);
});

test('ticket-optimizer-http (v1): the tool steps send declared HTTP requests', () => {
  const m = buildModel(parse(example('ticket-optimizer-http.workflow.yaml', examplesOf('v1'))));
  assert.deepEqual(m.httpApis.map((a) => [a.name, a.baseUrl, a.auth.secretRef, a.auth.scheme]), [['jira', 'https://tickets.example.com/rest/api/3', 'JIRA_TOKEN', 'bearer']]);
  assert.deepEqual(m.steps.filter((s) => s.type === 'tool').map((s) => [s.id, s.tool.http.method, s.tool.http.url]), [
    ['read', 'GET', 'https://tickets.example.com/rest/api/3/issue/{id}'],
    ['write', 'PUT', 'https://tickets.example.com/rest/api/3/issue/{id}'],
  ]);
  assert.deepEqual(m.actions.map((a) => [a.action, a.allowed]), [['jira.getTicket', true], ['jira.writeTicket', true]]);
  assert.deepEqual(m.mcpServers, []);
});

test('v1alpha5: built-in tool step, denied tool step, malformed tool steps are tolerated', () => {
  const base = { apiVersion: 'awp.agenticworkflowprotocol.org/v1alpha5', kind: 'Workflow', metadata: { name: 'w' } };
  const m = buildModel({ ...base, spec: { permissions: { default: 'deny', tools: { 'crm.read': { allow: true } } }, workflow: [
    { id: 'a', type: 'tool', tool: { server: 'crm', name: 'read' } },
    { id: 'b', type: 'tool', tool: { server: 'crm', name: 'delete' } },
    { id: 'c', type: 'tool', tool: { name: 'http' } },
    { id: 'd', type: 'tool' },
    { id: 'e', type: 'tool', tool: 'crm.read', args: 'x', argsSchema: 5 },
  ] } });
  assert.deepEqual(m.actions.map((a) => [a.action, a.allowed]), [['crm.delete', false], ['crm.read', true], ['http', false]]);
  assert.equal(m.steps[2].tool.server, undefined);
  assert.equal(m.steps[3].tool, undefined);
  assert.deepEqual([m.steps[4].tool, m.steps[4].args, m.steps[4].argsSchema], [undefined, undefined, undefined]);
});

test('v1alpha5: model references, references by name, kind Model', () => {
  const dir = examplesOf('v1alpha5');
  const model = buildModel(parse(example('example-small.model.yaml', dir)));
  assert.equal(model.kind, 'Model');
  assert.ok(model.modelManifest.provider && model.modelManifest.name);
  assert.ok(model.modelManifest.profiles.length > 0);
  assert.deepEqual(model.agents, []);
  const m = buildModel({ apiVersion: 'awp.agenticworkflowprotocol.org/v1alpha5', kind: 'Workflow', metadata: { name: 'w' }, spec: { agents: [
    { id: 'a', model: { ref: { name: 'example-small', version: '1.2.0' }, profile: 'precise', parameters: { maxOutputTokens: 512 } }, promptRef: { name: 'triage' } },
    { id: 'b', ref: { name: 'shared-agent', digest: 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef' } },
  ] } });
  assert.deepEqual(m.agents[0].model.ref, { name: 'example-small', version: '1.2.0' });
  assert.equal(m.agents[0].model.profile, 'precise');
  assert.equal(m.agents[1].form, 'reference');
  assert.equal(referenceText(m.agents[0].model.ref), 'example-small@1.2.0');
  assert.equal(referenceText(m.agents[0].promptRef), 'triage');
  assert.equal(referenceText(m.agents[1].ref), 'shared-agent (sha256:0123456789ab…)');
  assert.equal(referenceText('legacy-ref'), 'legacy-ref');
});

test('v1alpha5: policy shorthands as enums and match expressions', () => {
  const policies = { git: { forcePush: 'deny', push: 'requireApproval' }, production: { deploy: 'deny' } };
  assert.deepEqual(shorthandDenials(policies, 'git.forcePush'), ['policies.git.forcePush']);
  assert.deepEqual(shorthandDenials(policies, 'git.push'), []);
  assert.deepEqual(shorthandApprovals(policies, 'git.push'), ['policies.git.push']);
  // The field names of older versions keep their meaning.
  assert.deepEqual(shorthandDenials({ git: { allowPush: false } }, 'git.push'), ['policies.git.allowPush']);
  assert.deepEqual(shorthandApprovals({ git: { allowPush: false } }, 'git.push'), []);
  const fixer = buildModel(parse(example('vulnerability-fixer.workflow.yaml', examplesOf('v1alpha5'))));
  assert.deepEqual(fixer.actions.find((a) => a.action === 'github.merge_pull_request').deniedByPolicy, ['policies.git.merge']);
  assert.equal(conditionText([{ key: 'action', operator: 'in', values: ['git.push', 'git.merge'] }, { key: 'risk.level', operator: 'gte', values: ['high'] }]), 'action in [git.push, git.merge] and risk.level gte high');
  assert.equal(conditionText({ action: { equals: 'git.push' } }), undefined, 'the map of older versions is shown as it is written');
});

test('v1: the stable version is read like v1alpha5', () => {
  const m = buildModel(parse(example('ticket-optimizer.workflow.yaml', examplesOf('v1'))));
  assert.equal(m.apiVersion, 'awp.agenticworkflowprotocol.org/v1');
  assert.equal(m.version, '0.1.0', 'v1 keeps the governance fields in spec');
  assert.deepEqual(m.steps.map((s) => s.type), ['tool', 'agent', 'tool']);
  assert.deepEqual(m.actions.map((a) => a.action), ['jira.getTicket', 'jira.writeTicket']);
  const alpha = buildModel(parse(example('ticket-optimizer.workflow.yaml', examplesOf('v1alpha5'))));
  assert.deepEqual({ ...m, apiVersion: alpha.apiVersion }, alpha);
});
