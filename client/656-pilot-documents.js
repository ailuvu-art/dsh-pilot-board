    /* ── spec and plan in DSH Preview (M18.1; docs/features/pilot.md) ─────── */

    /** The DSH tab type that renders a file as Markdown: the sidebar's Document Preview. */
    const PILOT_PREVIEW_KIND = 'text'
    /** Bound once by `install`; a test may pass its own `preview` prop instead. */
    let pilotPreviewPort = null

    /** Component-encode one address segment, keeping `:` literal for drive letters. */
    const encodePilotSegment = value => encodeURIComponent(value).replace(/%3A/gi, ':')

    function setPilotPreview(port) {
      pilotPreviewPort = port ?? null
    }

    /**
     * The address DSH Preview opens for a file: the pilot Session (it authorizes
     * the Host read) and a path relative to that Session's directory, which is
     * the pilot worktree. Every segment is component-encoded; `:` stays literal
     * for drive letters.
     */
    function pilotPreviewAddress(sessionId, path) {
      const encoded = String(path ?? '').replace(/\\/g, '/').replace(/^(\.\/)+/, '')
        .split('/').map(segment => encodePilotSegment(segment)).join('/')
      return `dsh-resource://file/session/${encodePilotSegment(String(sessionId ?? ''))}/${encoded}`
    }

    /**
     * The board's side of DSH Preview, resolved per click (never injected): a
     * shell without the Preview plugin simply has nothing that claims the file.
     * Both services are read through `ctx.get`, so a plugin enabled later is
     * still found, and nothing here throws at the user.
     * @param {any} ctx client root context
     */
    function bindPilotPreview(ctx) {
      const tabs = () => ctx?.sidebarRightTabs ?? (typeof ctx?.get === 'function' ? ctx.get('sidebarRightTabs') : undefined)
      const sidebar = () => (typeof ctx?.get === 'function' ? ctx.get('sidebarRight') : undefined)
      const available = () => {
        try {
          const right = sidebar()
          return tabs()?.get?.(PILOT_PREVIEW_KIND) !== undefined
            && typeof right?.openResource === 'function'
            // A main panel fills the column without a Session surface; opening
            // there throws, so the gate keeps its plain-text disclosure instead.
            && right.mounted?.getSnapshot?.() !== undefined
        } catch {
          return false
        }
      }
      const open = (sessionId, path) => {
        try {
          if (typeof sessionId !== 'string' || sessionId === '' || typeof path !== 'string' || path === '') return false
          const right = sidebar()
          if (typeof right?.openResource !== 'function' || !available()) return false
          // Naming the kind skips the registry's ranking: the Markdown document
          // preview opens the file even when another type also claims it.
          right.openResource(pilotPreviewAddress(sessionId, path), { kind: PILOT_PREVIEW_KIND })
          return true
        } catch {
          return false
        }
      }
      return { available, open }
    }

    /**
     * One document row of the pilot plan gate: the Preview button when the plugin is
     * registered and the Host named a committed file, otherwise the disclosure
     * that renders the submitted revision as plain text.
     */
    function PilotDocumentRow({ kind, label, text, sessionId, path, open, onToggle, preview, t }) {
      let previewReady = false
      try {
        previewReady = preview?.available?.() === true && typeof preview.open === 'function'
          && typeof path === 'string' && path !== ''
          && typeof sessionId === 'string' && sessionId !== ''
      } catch {
        previewReady = false
      }
      if (previewReady) {
        return h('button', {
          type: 'button', className: 'rb-btn rb-pilot-preview', 'data-pilot-preview': kind,
          title: path, 'aria-label': `${t(kind === 'spec' ? 'pilot.gate.openSpec' : 'pilot.gate.openPlan')} · ${path}`,
          onClick: () => preview.open(sessionId, path),
        }, h(Glyph, { name: 'doc', size: 12 }), t(kind === 'spec' ? 'pilot.gate.openSpec' : 'pilot.gate.openPlan'))
      }
      return [
        h(PilotDisclosure, { key: 'toggle', label, open, onToggle }),
        open ? h('pre', { key: 'document', className: 'rb-pre rb-pilot-doc', 'data-pilot-doc': kind }, text) : null,
      ]
    }

    /** The spec approval gate: documents, the inline change diff, two decisions. */
    function PilotPlanGate({ pilot, busy, onAction, footer, t, preview = pilotPreviewPort }) {
      const [reason, setReason] = useState('')
      const [showSpec, setShowSpec] = useState(false)
      const [showOutline, setShowOutline] = useState(false)
      const revisions = Array.isArray(pilot.revisions) ? pilot.revisions : []
      const latest = revisions.at(-1)
      const previous = revisions.length > 1 ? revisions[revisions.length - 2] : null
      const changes = useMemo(() => previous === null || latest === undefined ? [] : pilotRevisionDiff(previous[PILOT_GATE_PLAN], latest[PILOT_GATE_PLAN]), [previous?.[PILOT_GATE_PLAN], latest?.[PILOT_GATE_PLAN]])
      const specChanges = useMemo(() => previous === null || latest === undefined ? [] : pilotRevisionDiff(previous.spec, latest.spec), [previous?.spec, latest?.spec])
      if (latest === undefined) return null
      const specLines = String(latest.spec ?? '').split('\n').length
      const outlineLines = String(latest[PILOT_GATE_PLAN] ?? '').split('\n').length
      const documents = pilot.documents ?? {}
      const decide = decision => onAction.run('decide', pilot.id, {
        gate: PILOT_GATE_PLAN, revision: latest.number, decision, text: decision === 'changes' ? reason.trim() : null,
      })
      const block = (label, { lines, header }) => h('div', { key: `${label} ${header}`, className: 'rb-pilot-diff' },
        h('div', { className: 'rb-pilot-hunk' }, `${label} · ${header}`),
        lines.map((line, position) => h('div', {
          key: `l${position}`, className: `rb-pilot-line rb-pilot-${line.kind}`,
        }, h('span', { className: 'rb-pilot-sign' }, line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ' '),
        h('span', null, line.text === '' ? ' ' : line.text))))
      return h('section', { className: 'rb-card rb-pilot-gate', 'data-pilot-gate': 'plan' },
        h('h3', { className: 'rb-section-title' }, t('pilot.gate.plan')),
        h('p', { className: 'rb-caption' }, t('pilot.gate.revision', { number: latest.number })),
        h(PilotDocumentRow, {
          key: 'spec', kind: 'spec',
          label: t(specLines === 1 ? 'pilot.gate.showSpecOne' : 'pilot.gate.showSpec', { count: specLines }),
          text: String(latest.spec ?? ''), sessionId: pilot.sessionId, path: documents.spec,
          open: showSpec, onToggle: () => setShowSpec(value => !value), preview, t,
        }),
        h(PilotDocumentRow, {
          key: 'pilot-plan', kind: 'plan',
          label: t(outlineLines === 1 ? 'pilot.gate.showPlanOne' : 'pilot.gate.showPlan', { count: outlineLines }),
          text: String(latest[PILOT_GATE_PLAN] ?? ''), sessionId: pilot.sessionId, path: documents.plan,
          open: showOutline, onToggle: () => setShowOutline(value => !value), preview, t,
        }),
        previous === null ? null : h('div', { className: 'rb-pilot-diffs' },
          h('h4', { className: 'rb-pilot-changes-title' }, t('pilot.gate.changesSince', { number: previous.number })),
          (specChanges?.length ?? 1) + (changes?.length ?? 1) === 0 ? h('p', { className: 'rb-caption' }, t('pilot.gate.noDiff')) : null,
          // A rewrite too large to diff is said so plainly; the document stays one click away.
          specChanges === null ? h('p', { className: 'rb-caption', 'data-pilot-diff-too-large': 'spec' }, t('pilot.gate.diffTooLarge', { label: t('pilot.gate.specTitle') }))
            : specChanges.map(hunk => block(t('pilot.gate.specTitle'), hunk)),
          changes === null ? h('p', { className: 'rb-caption', 'data-pilot-diff-too-large': 'plan' }, t('pilot.gate.diffTooLarge', { label: t('pilot.gate.planTitle') }))
            : changes.map(hunk => block(t('pilot.gate.planTitle'), hunk))),
        h('label', { className: 'rb-pilot-field' },
          h('span', { className: 'rb-caption' }, t('pilot.gate.changesPlaceholder')),
          h('textarea', {
            className: 'rb-pilot-textarea', rows: 2, value: reason,
            onChange: event => setReason(String(event?.target?.value ?? '')),
          })),
        pilotFooter(h('div', { className: 'rb-row rb-wrap' },
          h('button', { type: 'button', className: 'rb-btn rb-btn-primary', disabled: busy, 'data-pilot-approve': pilot.id, onClick: () => decide('approve') },
            t('pilot.gate.approve')),
          h('button', {
            type: 'button', className: 'rb-btn', disabled: busy || reason.trim() === '', 'data-pilot-changes': pilot.id,
            onClick: () => decide('changes'),
          }, t('pilot.gate.changes'))), footer))
    }
