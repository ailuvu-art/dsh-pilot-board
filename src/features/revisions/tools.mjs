/** Agent tools of the revisions feature: submit a revision, attach an artifact (M3.1, M4.1). */

import { BASE_PATH } from '../../core/http.mjs'

/**
 * A stored revision as bounded text: its identity and where to read it, never
 * the content itself (SPEC §6: plain text, no raw JSON; a long body would only
 * echo back what the agent just sent).
 * @param {import('../../core/service.mjs').StoredRevision} revision
 * @returns {string}
 */
export function renderRevision(revision) {
  const version = Number.isSafeInteger(revision.number) ? ` (v${revision.number})` : ''
  return [
    `Stored ${revision.type} revision ${revision.id}${version} on ${revision.taskId} by ${revision.author} (${revision.content.length} characters, stored exactly as sent).`,
    'Revisions are immutable: to change it, submit a new revision; this one stays readable by its ID.',
    `Board HTTP read route (needs the board's connection, not for agent calls): GET ${BASE_PATH}/projects/${revision.projectId}/revisions/${revision.id}`,
  ].join('\n')
}

/**
 * A stored artifact as bounded text: its identity, the revision it is on, and
 * where to read it; never the content itself (M4.1).
 * @param {import('../../core/service.mjs').Artifact} artifact
 * @returns {string}
 */
export function renderArtifact(artifact) {
  return [
    `Attached ${artifact.kind} artifact ${artifact.id} "${artifact.title}" to revision ${artifact.revisionId} on ${artifact.taskId} by ${artifact.author} (${artifact.content.length} characters, stored exactly as sent).`,
    'It stays on that revision only: a later revision does not inherit it. Attach again to a newer revision if it should show there too.',
    `Board HTTP read route (needs the board's connection, not for agent calls): GET ${BASE_PATH}/projects/${artifact.projectId}/artifacts/${artifact.id}`,
  ].join('\n')
}

/**
 * @param {import('../../core/tool-kit.mjs').ToolKit} kit
 * @returns {import('../../core/tool-kit.mjs').ToolDefinition[]}
 */
export function tools({ service, run, output }) {
  return [
    {
      name: 'roadmap_submit_revision',
      description:
        'Submit an immutable spec or plan revision for the task this session holds in progress. Each call stores a new revision with its own ID; '
        + 'earlier revisions are never changed. The author and task come from this session\'s claim. Returns the new revision ID and where to read it.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['type', 'content'],
        properties: {
          type: { type: 'string', enum: ['spec', 'plan'], description: 'Revision type.' },
          content: { type: 'string', description: 'Full Markdown content, stored exactly as given.' },
        },
      },
      output,
      presentCall: (args) => `Submit ${String(args?.type ?? '')} revision`,
      async execute(args, exec) {
        return run(exec, async (caller) => {
          const revision = await service.submitRevision(caller, { type: args?.type, content: args?.content })
          return renderRevision(revision)
        }, true)
      },
    },
    {
      name: 'roadmap_attach_artifact',
      description:
        'Attach a visual design artifact (an HTML mockup or a Mermaid diagram) to one exact revision of the task this session holds in progress. '
        + 'The artifact stays on that revision only and is immutable; a newer revision does not inherit it. The human sees it on the board with any feedback. '
        + 'Returns the artifact ID and where to read it.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['revision_id', 'kind', 'title', 'content'],
        properties: {
          revision_id: { type: 'string', description: 'ID of the revision, as returned by roadmap_submit_revision.' },
          kind: { type: 'string', enum: ['html', 'mermaid'], description: 'Artifact kind: a self-contained HTML mockup or Mermaid diagram source.' },
          title: { type: 'string', description: 'Short one-line title shown on the board.' },
          content: { type: 'string', description: 'Full artifact source, stored exactly as given.' },
        },
      },
      output,
      presentCall: (args) => `Attach ${String(args?.kind ?? '')} artifact`,
      async execute(args, exec) {
        return run(exec, async (caller) => {
          const artifact = await service.attachArtifact(caller, {
            revisionId: args?.revision_id, kind: args?.kind, title: args?.title, content: args?.content,
          })
          return renderArtifact(artifact)
        }, true)
      },
    },
  ]
}
