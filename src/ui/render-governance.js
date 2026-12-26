// Budgets, governance blocks, Policy rules and extension fields.
import { conditionText } from '../model/index.js';
import { cell, facts, h, section, table, yamlText } from './dom.js';

const LIMITS = [
  ['maxCostUsd', (b) => b.maxCostUsd !== undefined ? `$${b.maxCostUsd}` : undefined],
  ['maxSteps', (b) => b.maxSteps],
  ['maxDuration', (b) => b.maxDuration],
  ['maxTokens', (b) => b.resources?.maxTokens],
  ['maxToolCalls', (b) => b.resources?.maxToolCalls],
  ['maxRetries', (b) => b.resources?.maxRetries],
  ['maxConcurrency', (b) => b.resources?.maxConcurrency],
];

export function renderBudgets(model) {
  if (!model.budgets.length) return null;
  const used = LIMITS.filter(([, get]) => model.budgets.some((b) => get(b.budget) !== undefined));
  const rows = model.budgets.map((b) => [b.scope, ...used.map(([, get]) => cell(get(b.budget)))]);
  const note = h('p', { class: 'muted' }, 'Limits are nested: a step counts against its agent and the workflow; the effective limit is the minimum (spec 5.7).');
  return section('budgets', 'Budgets', [note, table('Budgets', ['Scope', ...used.map(([k]) => k)], rows, { rowAttrs: (i) => ({ 'data-pointer': model.budgets[i].pointer }) })]);
}

const GOVERNANCE_TITLES = {
  approval: 'Human approval (spec 7.6)',
  policies: 'Policies (spec 8.1)',
  dataPolicy: 'Data policy (spec 7.2, 7.3)',
  modelPolicy: 'Model policy (spec 7.4)',
  environment: 'Environment (spec 7.10)',
  environments: 'Environments (spec 7.10)',
  audit: 'Audit (spec 10.2)',
};

export function renderGovernance(model) {
  const blocks = [];
  if (model.permissions) {
    const { tools, ...rest } = model.permissions;
    blocks.push({ key: 'permissions', pointer: '/spec/permissions', title: 'Workflow permissions (spec 7.5)', value: { ...rest, tools: tools ? Object.keys(tools).length + ' rules (see Tools and permissions)' : undefined } });
  }
  for (const g of model.governance) blocks.push({ ...g, title: GOVERNANCE_TITLES[g.key] ?? g.key });
  if (!blocks.length) return null;
  return section('governance', 'Governance', h('div', { class: 'cards' }, blocks.map((b) => h('article', { class: 'card', 'data-pointer': b.pointer },
    h('h3', {}, b.title), h('pre', { class: 'yaml', tabindex: 0 }, yamlText(b.value))))));
}

export function renderPolicyRules(model) {
  if (model.kind !== 'Policy') return null;
  const rows = model.rules.map((r) => [r.id ?? '–', conditionText(r.when) ?? cell(r.when), r.effect ?? '–', r.approval ? cell(r.approval) : '–', r.message ?? r.description ?? '–']);
  return section('rules', 'Policy rules', table('Policy rules', ['Rule', 'When', 'Effect', 'Approval', 'Message'], rows, { rowAttrs: (i) => ({ 'data-pointer': `/spec/rules/${i}` }) }), { count: model.rules.length });
}

/** Named schemas of a workflow (v1alpha5 spec 5.9): what step outputs and tool arguments must look like. */
export function renderSchemas(model) {
  if (!model.schemas.length) return null;
  const rows = model.schemas.map((x) => [
    h('code', {}, x.name),
    x.ref ? `schema ${x.ref}` : x.type ?? '–',
    x.fields?.length ? h('ul', { class: 'plain' }, x.fields.map((f) => h('li', {}, h('code', {}, f.name), f.required ? ' (required)' : ' (optional)', f.type ? `: ${f.type}` : ''))) : '–',
    x.closed ? 'no' : 'yes',
  ]);
  const note = h('p', { class: 'muted' }, 'The runtime validates a step output or the arguments of a tool step against its schema before the value is passed on (spec 5.9).');
  return section('schemas', 'Schemas', [note, table('Schemas', ['Schema', 'Type', 'Fields', 'Other fields allowed'], rows, { rowAttrs: (i) => ({ 'data-pointer': model.schemas[i].pointer }) })], { count: model.schemas.length });
}

/** A manifest of kind Model (v1alpha5 spec 6.1): one model with limits, price, defaults and profiles. */
export function renderModelManifest(model) {
  const m = model.modelManifest;
  if (!m) return null;
  const profiles = table('Profiles', ['Profile', 'Parameters'], m.profiles.map((p) => [h('code', {}, p.name), cell(p.parameters)]), { rowAttrs: (i) => ({ 'data-pointer': `/spec/profiles/${m.profiles[i].name}` }) });
  return section('model', 'Model', [facts([
    ['Provider', m.provider],
    ['Name', m.name],
    ['Versions', m.versions !== undefined ? cell(m.versions) : undefined],
    ['Region', m.region],
    ['Limits', m.limits ? cell(m.limits) : undefined],
    ['Price', m.price ? cell(m.price) : undefined],
    ['Approval', m.approval ? cell(m.approval) : undefined],
    ['Default parameters', m.defaults ? cell(m.defaults) : undefined],
  ]), profiles]);
}

export function renderExtensions(model, ctx) {
  if (!model.extensions.length) return null;
  const rows = model.extensions.map((x) => [
    h('code', {}, x.name),
    h('button', { type: 'button', class: 'link', onclick: () => ctx.navigate(x.pointer) }, x.pointer),
    cell(x.value),
  ]);
  const note = h('p', { class: 'muted' }, 'Implementation-specific fields. Runtimes that do not understand them ignore them (spec 3.3); a field that restricts behaviour makes the manifest less portable.');
  return section('extensions', 'Extension fields', [note, table('Extension fields', ['Field', 'Location', 'Value'], rows)], { count: model.extensions.length });
}
