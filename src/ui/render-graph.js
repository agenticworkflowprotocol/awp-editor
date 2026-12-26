// Step graph (SVG) and step details.
import { NODE } from '../model/index.js';
import { badge, cell, facts, h, s, section } from './dom.js';

const TYPE_LABEL = { agent: 'agent', command: 'command', approval: 'approval', input: 'human input', workflow: 'workflow', tool: 'tool' };

function edgePath(from, to) {
  const x1 = from.x + NODE.width / 2;
  const y1 = from.y + NODE.height;
  const x2 = to.x + NODE.width / 2;
  const y2 = to.y;
  const mid = (y1 + y2) / 2;
  return `M${x1} ${y1} C${x1} ${mid} ${x2} ${mid} ${x2} ${y2 - 6}`;
}

const truncate = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

function stepLabel(step) {
  if (step.type === 'command') return step.command ? `$ ${step.command}` : 'command';
  if (step.type === 'approval') return 'human approval';
  if (step.type === 'input') return 'human input';
  if (step.type === 'workflow') return step.workflow?.ref ? `workflow ${step.workflow.ref}` : 'workflow';
  if (step.type === 'tool') return step.tool ? `tool ${step.tool.action}` : 'tool';
  return step.agent ? `agent ${step.agent}` : 'agent';
}

/** Short marker of an iterating step (spec 5.6.4), for example `each ≤20`. */
const forEachMark = (f) => `each ≤${f.maxItems ?? '?'}`;

/** Spoken and written description of an iteration, for labels, titles and the step card. */
function forEachText(f) {
  return `runs once per item of ${f.items}, at most ${f.maxItems ?? '?'} items, ${f.concurrency} at a time`;
}

/** Spoken and written description of a child workflow call (v1alpha4 spec 5.6.6). */
function workflowText(w) {
  return `starts workflow ${w.ref ?? '?'}${w.version ? ` ${w.version}` : ''}${w.digest ? ', pinned by digest' : ''}, ${w.wait ? 'waits for it to finish' : 'does not wait'}`;
}

/** Description of a tool step (v1alpha5 spec 5.6.7): which tool, and that no model is involved. */
function toolText(t) {
  if (t.http) {
    if (!t.http.known) return `calls ${t.name ?? '?'} of HTTP API ${t.http.api}, which declares no such operation`;
    const parts = [t.http.query?.length ? `query: ${t.http.query.join(', ')}` : null, t.http.body ? `JSON body: ${t.http.body}` : null].filter(Boolean);
    return `sends ${t.http.method ?? '?'} ${t.http.url} (operation ${t.name} of HTTP API ${t.http.api}${parts.length ? `; ${parts.join('; ')}` : ''}) directly, without a model`;
  }
  return `calls ${t.name ?? '?'}${t.server ? ` of MCP server ${t.server}` : ' (built-in tool)'} directly, without a model`;
}

/** A schema summary as text: the name of a referenced schema, or the fields of an inline one (spec 5.9). */
export function schemaText(schema) {
  if (!schema) return undefined;
  if (schema.ref) return `schema ${schema.ref}`;
  const fields = schema.fields.map((f) => `${f.name}${f.required ? '' : '?'}${f.type ? `: ${f.type}` : ''}`);
  return `${schema.type ?? 'schema'}${fields.length ? ` { ${fields.join(', ')} }` : ''}${schema.closed ? ', no other fields' : ''}`;
}

function outputText(o) {
  const schema = o.schema ? `${schemaText(o.schema)}${o.onInvalid === 'retry' ? ', retried when invalid' : ''}` : undefined;
  const notes = [o.classification, schema].filter(Boolean);
  return `${o.name}${notes.length ? ` (${notes.join('; ')})` : ''}`;
}

/** Two offset cards behind the node box: the step runs several times. */
function stackOf(step) {
  if (!step.forEach) return [];
  return [6, 3].map((d) => s('rect', { class: 'node-stack', x: d, y: d, width: NODE.width, height: NODE.height, rx: 8 }));
}

/**
 * @param {object} model
 * @param {{ problemsAt: (pointer: string) => number, select: (pointer: string) => void }} ctx
 */
export function renderGraph(model, ctx) {
  if (!model.steps.length) return null;
  const byId = new Map(model.graph.nodes.map((n) => [n.id, n]));
  const steps = new Map(model.steps.map((st) => [st.id, st]));
  const edges = model.graph.edges.map((e) => {
    const from = byId.get(e.from);
    const to = byId.get(e.to);
    return from && to ? s('path', { class: 'edge', d: edgePath(from, to), 'marker-end': 'url(#awp-arrow)' }) : null;
  });
  const nodes = model.graph.nodes.map((n) => {
    const step = steps.get(n.id);
    const problems = ctx.problemsAt(step.pointer);
    const iteration = step.forEach ? `, ${forEachText(step.forEach)}` : '';
    const condition = step.when ? `, only when ${step.when}` : '';
    const label = `Step ${step.id}, ${stepLabel(step)}${iteration}${condition}${step.dependsOn.length ? `, after ${step.dependsOn.join(', ')}` : ''}${problems ? `, ${problems} problem${problems === 1 ? '' : 's'}` : ''}`;
    const activate = () => ctx.select(step.pointer);
    return s('g', {
      class: ['node', `type-${step.type}`, step.forEach ? 'for-each' : null, step.when ? 'conditional' : null, problems ? 'has-problems' : null], 'data-pointer': step.pointer, tabindex: 0, role: 'button', 'aria-label': label,
      transform: `translate(${n.x} ${n.y})`, onclick: activate, onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(); } },
    },
    stackOf(step),
    s('rect', { class: 'node-box', width: NODE.width, height: NODE.height, rx: 8 }),
    s('text', { class: 'node-title', x: 12, y: 22 }, truncate(step.id, step.when ? 19 : 22)),
    s('text', { class: 'node-sub', x: 12, y: 41 }, truncate(stepLabel(step), step.forEach ? 17 : 26)),
    step.forEach ? s('text', { class: 'node-each', x: NODE.width - 10, y: 41, 'text-anchor': 'end' }, forEachMark(step.forEach)) : null,
    step.when ? s('text', { class: 'node-when', x: NODE.width - 10, y: 22, 'text-anchor': 'end' }, 'if') : null,
    problems ? s('circle', { class: 'node-alert', cx: NODE.width - 12, cy: 12, r: 6 }) : null,
    s('title', {}, label));
  });
  const svgEl = s('svg', { class: 'graph', viewBox: `0 0 ${model.graph.width} ${model.graph.height}`, width: model.graph.width, height: model.graph.height, role: 'group', 'aria-label': `Step graph with ${model.steps.length} steps` },
    s('defs', {}, s('marker', { id: 'awp-arrow', viewBox: '0 0 10 10', refX: 8, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, s('path', { d: 'M0 0L10 5L0 10z', class: 'arrow' }))),
    s('g', {}, edges), s('g', {}, nodes));
  return section('graph', 'Workflow', h('div', { class: 'graph-wrap', tabindex: 0, role: 'region', 'aria-label': 'Step graph, scrollable' }, svgEl), { count: model.steps.length });
}

export function renderSteps(model, ctx) {
  if (!model.steps.length) return null;
  const cards = model.steps.map((st) => h('article', { class: ['card', ctx.problemsAt(st.pointer) ? 'has-problems' : null], 'data-pointer': st.pointer },
    h('h3', {}, h('button', { type: 'button', class: 'link', onclick: () => ctx.navigate(st.pointer) }, st.id), ' ', badge(TYPE_LABEL[st.type] ?? st.type, `type-${st.type}`),
      st.forEach ? [' ', badge('for each', 'for-each', 'iteration over a list (spec 5.6.4)')] : null,
      st.when ? [' ', badge('conditional', 'when', 'runs only when its condition is true (spec 3.12)')] : null,
      st.type === 'tool' ? [' ', badge('no model', 'ok', 'a tool step calls one tool with declared arguments and invokes no model (spec 5.6.7)')] : null,
      st.extensions.map((x) => badge(x, 'ext', 'extension field (spec 3.3)'))),
    facts([
      ['When', st.when ? h('code', {}, st.when) : undefined],
      ['For each', st.forEach ? forEachText(st.forEach) : undefined],
      ['Workflow', st.workflow ? workflowText(st.workflow) : undefined],
      ['Workflow inputs', st.workflow?.inputs],
      ['Tool', st.tool ? toolText(st.tool) : undefined],
      ['Arguments', st.args],
      ['Arguments schema', schemaText(st.argsSchema)],
      ['Agent', st.agent],
      ['Task', st.task],
      ['Command', st.command ? h('code', {}, st.command) : undefined],
      ['Image', st.image],
      ['Environment', st.env],
      ['Approval', st.approval],
      ['Human input', st.input],
      ['After', st.dependsOn],
      ['Outputs', st.outputs.map(outputText)],
      ['Timeout', st.timeout],
      ['Retries', st.retries],
      ['Budget', st.budget ? cell(st.budget) : undefined],
    ])));
  return section('steps', 'Steps', h('div', { class: 'cards' }, cards), { level: 2 });
}
