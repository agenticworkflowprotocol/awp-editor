// View model of an AWP manifest: everything the viewer shows, computed from the parsed manifest
// without any DOM. Tolerant of invalid input: missing or wrongly typed fields become empty values,
// so a manifest can be shown while it is being written.
import { layoutSteps } from './graph.js';
import { approvalKeys, combine, groupsOf, shorthandApprovals, shorthandDenials } from './permissions.js';

export { layoutSteps, NODE } from './graph.js';
export { SHORTHANDS, SHORTHANDS_V1ALPHA5, approvalKeys, combine, decide, groupsOf, keyMatches, shorthandApprovals, shorthandDenials } from './permissions.js';
export { documentAt, locate, parseSource, pointerAt } from './source.js';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const list = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (typeof v === 'string' ? v : undefined);
const escape = (s) => String(s).replace(/~/g, '~0').replace(/\//g, '~1');

function owner(meta) {
  if (typeof meta.owner === 'string') return { team: meta.owner };
  return isObj(meta.owner) ? { team: str(meta.owner.team), contact: str(meta.owner.contact) } : {};
}

function toolSources(tools) {
  return list(tools).filter(isObj).map((t) => ({
    type: str(t.type) ?? 'mcp',
    ...(t.server !== undefined ? { server: String(t.server) } : {}),
    ...(t.name !== undefined ? { name: String(t.name) } : {}),
    // null: every tool of the server (spec 5.5.2 default)
    tools: Array.isArray(t.tools) ? t.tools.map(String) : null,
  }));
}

/** Text of a reference by name (v1alpha5 spec 3.13): `name@version`, with the digest when pinned by it. */
export function referenceText(ref) {
  if (typeof ref === 'string') return ref;
  if (!isObj(ref)) return undefined;
  return `${ref.name ?? '?'}${ref.version !== undefined ? `@${ref.version}` : ''}${typeof ref.digest === 'string' ? ` (${ref.digest.slice(0, 19)}…)` : ''}`;
}

/** Model object of an agent: inline, or from v1alpha5 on a reference to a `Model` (spec 5.4.3). */
function modelOf(m) {
  if (!isObj(m)) return undefined;
  return {
    provider: str(m.provider), name: str(m.name), version: str(m.version), region: str(m.region),
    ...(isObj(m.ref) ? { ref: m.ref } : {}),
    ...(str(m.profile) ? { profile: m.profile } : {}),
    ...(isObj(m.parameters) ? { parameters: m.parameters } : {}),
  };
}

/** A schema as the viewer shows it: a reference to a named schema, or its type and fields (spec 5.9). */
export function schemaSummary(schema) {
  if (!isObj(schema)) return undefined;
  if (typeof schema.$ref === 'string') return { ref: schema.$ref.replace(/^#\/spec\/schemas\//, '') };
  const properties = isObj(schema.properties) ? schema.properties : {};
  const required = new Set(list(schema.required).map(String));
  return {
    type: Array.isArray(schema.type) ? schema.type.join(' | ') : str(schema.type),
    closed: schema.additionalProperties === false,
    fields: Object.entries(properties).map(([name, p]) => ({
      name,
      required: required.has(name),
      type: !isObj(p) ? undefined : typeof p.$ref === 'string' ? p.$ref.replace(/^#\/spec\/schemas\//, '') : Array.isArray(p.enum) ? `one of ${p.enum.map((v) => JSON.stringify(v)).join(', ')}` : Array.isArray(p.type) ? p.type.join(' | ') : str(p.type),
    })),
  };
}

function agentOf(a, i, base = '/spec/agents') {
  return {
    id: str(a.id) ?? `#${i}`,
    pointer: `${base}/${i}`,
    form: a.protocol === 'a2a' ? 'remote' : a.ref ? 'reference' : 'inline',
    model: modelOf(a.model),
    instructions: str(a.instructions),
    promptRef: isObj(a.promptRef) ? a.promptRef : undefined,
    ref: isObj(a.ref) ? a.ref : str(a.ref),
    url: str(a.url),
    tools: toolSources(a.tools),
    permissions: isObj(a.permissions) ? a.permissions : undefined,
    budget: isObj(a.budget) ? a.budget : undefined,
  };
}

/** HTTP APIs of a workflow (v1 spec 5.5.5): a base URL and operations with a fixed method and path. */
function httpApisOf(spec) {
  return list(spec.httpApis).filter(isObj).map((a) => ({
    name: str(a.name),
    baseUrl: str(a.baseUrl),
    auth: isObj(a.auth) ? { secretRef: str(a.auth.secretRef), scheme: str(a.auth.scheme) ?? 'bearer', header: str(a.auth.header) } : undefined,
    headers: list(a.headers).filter(isObj).map((x) => ({ name: str(x.name), value: str(x.value) })),
    operations: list(a.operations).filter(isObj).map((o) => ({
      name: str(o.name),
      description: str(o.description),
      method: str(o.method),
      path: str(o.path),
      query: list(o.query).map(String),
      body: str(o.body),
    })),
  }));
}

/** The request of a tool step on an HTTP API, or undefined when the server is not an HTTP API. */
function httpRequestOf(tool, httpApis) {
  const api = httpApis.find((a) => a.name !== undefined && a.name === str(tool.server));
  if (!api) return undefined;
  const op = api.operations.find((o) => o.name !== undefined && o.name === str(tool.name));
  if (!op) return { api: api.name, known: false };
  return { api: api.name, known: true, method: op.method, url: `${(api.baseUrl ?? '').replace(/\/$/, '')}${op.path ?? ''}`, query: op.query, body: op.body };
}

/** The tool of a tool step; `http` is present only when the server is an HTTP API. */
function toolOf(tool, httpApis) {
  const http = httpRequestOf(tool, httpApis);
  return { server: str(tool.server), name: str(tool.name), action: [str(tool.server), str(tool.name) ?? '?'].filter(Boolean).join('.'), ...(http ? { http } : {}) };
}

function stepOf(s, i, httpApis = []) {
  const type = str(s.type) ?? 'agent';
  return {
    id: str(s.id) ?? `#${i}`,
    pointer: `/spec/workflow/${i}`,
    type,
    agent: str(s.agent),
    task: str(s.task),
    dependsOn: list(s.dependsOn).map(String),
    outputs: list(s.outputs).filter(isObj).map((o) => ({
      name: String(o.name ?? ''), classification: str(o.classification), description: str(o.description),
      ...(isObj(o.schema) ? { schema: schemaSummary(o.schema), onInvalid: str(o.onInvalid) ?? 'fail' } : {}),
    })),
    timeout: str(s.timeout),
    retries: typeof s.retries === 'number' ? s.retries : undefined,
    budget: isObj(s.budget) ? s.budget : undefined,
    command: str(s.command),
    image: str(s.image),
    env: isObj(s.env) ? s.env : undefined,
    approval: isObj(s.approval) ? s.approval : undefined,
    input: isObj(s.input) ? s.input : undefined,
    forEach: forEachOf(s.forEach),
    when: str(s.when),
    workflow: workflowCallOf(s.workflow),
    // v1alpha5 spec 5.6.7: one tool call with declared arguments, no model and no agent.
    tool: isObj(s.tool) ? toolOf(s.tool, httpApis) : undefined,
    args: isObj(s.args) ? s.args : undefined,
    argsSchema: schemaSummary(s.argsSchema),
    // v1alpha1/v1alpha2: x- keys on the step; v1alpha3: keys of the step's `extensions` object.
    extensions: [...Object.keys(s).filter((k) => k.startsWith('x-')), ...Object.keys(isObj(s.extensions) ? s.extensions : {})],
  };
}
/** Iteration of a step (v1alpha2 spec 5.6.4, v1alpha3 spec 5.6.5): what the list is, its bound and the concurrency. */
function forEachOf(f) {
  if (!isObj(f)) return undefined;
  // `${{ steps.images.outputs.refs }}` -> `steps.images.outputs.refs`
  const items = str(f.items)?.replace(/^\$\{\{\s*|\s*\}\}$/g, '');
  return {
    items: items ?? '?',
    maxItems: typeof f.maxItems === 'number' ? f.maxItems : undefined,
    concurrency: typeof f.concurrency === 'number' ? f.concurrency : 1,
  };
}

/** Child workflow of a `type: workflow` step (v1alpha4 spec 5.6.6); `wait` defaults to true. */
function workflowCallOf(w) {
  if (!isObj(w)) return undefined;
  return {
    ref: str(w.ref),
    version: str(w.version),
    ...(str(w.digest) ? { digest: w.digest } : {}),
    inputs: isObj(w.inputs) ? w.inputs : undefined,
    wait: w.wait !== false,
  };
}

/** Every `x-` field with its JSON Pointer (spec 3.3). */
export function extensionFields(value, pointer = '') {
  if (Array.isArray(value)) return value.flatMap((v, i) => extensionFields(v, `${pointer}/${i}`));
  if (!isObj(value)) return [];
  return Object.entries(value).flatMap(([k, v]) => {
    const p = `${pointer}/${escape(k)}`;
    return k.startsWith('x-') ? [{ name: k, pointer: p, value: v }] : extensionFields(v, p);
  });
}

/**
 * Actions the manifest exposes, with the static decision of `permissions` and `approval`.
 * Tool sources without a `tools` list expose every tool of the server; the tools known for such a
 * server (from other agents, action groups and permission keys) are listed with `known: false`.
 */
export function actionsOf({ agents, steps, spec }) {
  const groups = isObj(spec.actionGroups) ? spec.actionGroups : {};
  const rows = new Map();
  const add = (action, by, exposure) => {
    const row = rows.get(action) ?? { action, exposedTo: [], exposure };
    if (!row.exposedTo.includes(by)) row.exposedTo.push(by);
    if (exposure === 'listed') row.exposure = 'listed';
    rows.set(action, row);
  };
  const knownTools = (server) => {
    const names = new Set();
    for (const a of agents) for (const t of a.tools) if (t.server === server && t.tools) t.tools.forEach((n) => names.add(n));
    const candidates = [...Object.values(groups).flat(), ...Object.keys(spec.permissions?.tools ?? {}), ...list(spec.approval?.requiredFor)];
    for (const c of candidates) {
      // Group names (for example github.read) are not tools.
      if (typeof c === 'string' && c.startsWith(`${server}.`) && !c.endsWith('.*') && !(c in groups)) names.add(c.slice(server.length + 1));
    }
    return [...names].sort();
  };
  for (const a of agents) {
    for (const t of a.tools) {
      if (t.type === 'builtin') { add(t.name === 'shell' ? 'shell.execute' : `${t.name}`, a.id, 'listed'); continue; }
      if (!t.server) continue;
      if (t.tools) t.tools.forEach((n) => add(`${t.server}.${n}`, a.id, 'listed'));
      else {
        const known = knownTools(t.server);
        if (known.length) known.forEach((n) => add(`${t.server}.${n}`, a.id, 'all-tools'));
        else add(`${t.server}.*`, a.id, 'all-tools');
      }
    }
    if (a.form === 'remote') add(`a2a.${a.id}.send`, a.id, 'listed');
  }
  for (const s of steps) if (s.type === 'command') add('shell.execute', `step ${s.id}`, 'listed');
  // Starting the child execution of a workflow step is an action (v1alpha4 spec 5.6.6).
  for (const s of steps) if (s.type === 'workflow') add('workflow.start', `step ${s.id}`, 'listed');
  // A tool step calls its tool itself; only the workflow permissions apply to it (v1alpha5 spec 5.6.7).
  for (const s of steps) if (s.type === 'tool' && s.tool?.name) add(s.tool.action, `step ${s.id}`, 'listed');

  return [...rows.values()].sort((x, y) => x.action.localeCompare(y.action)).map((row) => {
    const perAgent = row.exposedTo.map((by) => {
      const agent = agents.find((a) => a.id === by);
      const levels = [{ scope: 'workflow', permissions: spec.permissions }, ...(agent ? [{ scope: `agent ${agent.id}`, permissions: agent.permissions }] : [])];
      return { by, ...combine(levels, row.action, groups) };
    });
    return {
      ...row,
      groups: groupsOf(row.action, groups),
      permission: perAgent,
      // Allowed by permissions for at least one agent or step that has it.
      allowed: perAgent.some((p) => p.allowed),
      deniedByPolicy: shorthandDenials(spec.policies, row.action, groups),
      approval: [...approvalKeys(spec.approval, row.action, groups), ...shorthandApprovals(spec.policies, row.action, groups)],
    };
  });
}

/** Budgets of workflow, agents and steps (spec 5.7). */
function budgetsOf(spec, agents, steps) {
  const out = [];
  if (isObj(spec.budget)) out.push({ scope: 'workflow', pointer: '/spec/budget', budget: spec.budget });
  for (const a of agents) if (a.budget) out.push({ scope: `agent ${a.id}`, pointer: `${a.pointer}/budget`, budget: a.budget });
  for (const s of steps) if (s.budget) out.push({ scope: `step ${s.id}`, pointer: `${s.pointer}/budget`, budget: s.budget });
  return out;
}

/** Governance blocks that are present, for the governance section (spec 7, 8, 10.2). */
function governanceOf(spec) {
  const keys = ['approval', 'policies', 'dataPolicy', 'modelPolicy', 'environment', 'environments', 'audit'];
  return keys.filter((k) => spec[k] !== undefined).map((k) => ({ key: k, pointer: `/spec/${k}`, value: spec[k] }));
}

const KRM_VERSIONS = ['v1alpha3', 'v1alpha4', 'v1alpha5', 'v1'];

/** Whether the governance fields of a document are in spec (v1alpha3 and later). */
function usesSpecGovernance(doc) {
  return typeof doc.apiVersion === 'string' && KRM_VERSIONS.some((v) => doc.apiVersion.endsWith(`/${v}`));
}

/** A rule condition as text: a list of match expressions (v1alpha5 spec 8.3) or the map of older versions. */
export function conditionText(when) {
  if (Array.isArray(when)) {
    return when.filter(isObj).map((e) => `${e.key ?? '?'} ${e.operator ?? '?'} ${list(e.values).length === 1 ? e.values[0] : `[${list(e.values).join(', ')}]`}`).join(' and ');
  }
  return undefined;
}

/** Fields of a manifest of kind `Model` (v1alpha5 spec 6.1). */
function modelManifestOf(spec) {
  return {
    provider: str(spec.provider), name: str(spec.name), versions: spec.versions, region: str(spec.region),
    limits: isObj(spec.limits) ? spec.limits : undefined,
    price: isObj(spec.price) ? spec.price : undefined,
    approval: isObj(spec.approval) ? spec.approval : undefined,
    defaults: isObj(spec.defaults) ? spec.defaults : undefined,
    profiles: Object.entries(isObj(spec.profiles) ? spec.profiles : {}).map(([name, parameters]) => ({ name, parameters })),
  };
}

/**
 * Build the view model of one manifest.
 * @param {unknown} manifest parsed manifest
 */
export function buildModel(manifest) {
  const doc = isObj(manifest) ? manifest : {};
  const meta = isObj(doc.metadata) ? doc.metadata : {};
  const spec = isObj(doc.spec) ? doc.spec : {};
  const kind = str(doc.kind);
  // From v1alpha3 on (Kubernetes resource model) version, owner, classification and the other
  // governance fields are in spec; metadata holds only name, namespace, labels and annotations.
  const gov = usesSpecGovernance(doc) ? spec : meta;

  // kind: Agent is one agent whose fields are in spec (spec 6).
  const agents = kind === 'Agent' ? [{ ...agentOf({ id: meta.name, ...spec }, 0), pointer: '/spec' }] : list(spec.agents).filter(isObj).map((a, i) => agentOf(a, i));
  const httpApis = kind === 'Workflow' ? httpApisOf(spec) : [];
  const steps = kind === 'Workflow' ? list(spec.workflow).filter(isObj).map((s, i) => stepOf(s, i, httpApis)) : [];
  const graph = layoutSteps(steps);

  return {
    apiVersion: str(doc.apiVersion),
    kind,
    name: str(meta.name),
    version: str(gov.version),
    description: str(gov.description),
    purpose: str(gov.purpose),
    owner: owner(gov),
    classification: str(gov.classification),
    risk: isObj(gov.risk) ? { level: str(gov.risk.level), category: list(gov.risk.category).map(String) } : undefined,
    namespace: str(meta.namespace),
    labels: isObj(meta.labels) ? meta.labels : undefined,
    integrity: isObj(gov.integrity) ? gov.integrity : undefined,
    governancePointer: gov === spec ? '/spec' : '/metadata',
    workflowRef: kind === 'WorkflowRun' && isObj(spec.workflowRef) ? spec.workflowRef : undefined,
    triggers: list(spec.triggers).filter(isObj),
    inputs: list(spec.inputs).filter(isObj),
    agents,
    steps,
    graph,
    mcpServers: list(spec.mcpServers).filter(isObj),
    httpApis,
    secrets: list(spec.secrets).filter(isObj).map((s) => ({ name: str(s.name), source: str(s.source), scope: list(s.scope).map(String) })),
    actionGroups: isObj(spec.actionGroups) ? spec.actionGroups : {},
    permissions: isObj(spec.permissions) ? spec.permissions : undefined,
    actions: kind === 'Policy' ? [] : actionsOf({ agents, steps, spec }),
    budgets: budgetsOf(spec, agents, steps),
    governance: governanceOf(spec),
    rules: kind === 'Policy' ? list(spec.rules).filter(isObj) : [],
    schemas: Object.entries(isObj(spec.schemas) ? spec.schemas : {}).map(([name, schema]) => ({ name, pointer: `/spec/schemas/${escape(name)}`, ...schemaSummary(schema) })),
    modelManifest: kind === 'Model' ? modelManifestOf(spec) : undefined,
    extensions: extensionFields(doc),
  };
}
