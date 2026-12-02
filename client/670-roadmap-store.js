    /* ── stored roadmap: source switch, import/export, editor (M12.3; docs/features/roadmap-store.md §8.4) ── */

    const roadmapStorePath = (projectId, rest = '') => `/projects/${encodeURIComponent(projectId)}/roadmap${rest}`
    const enc = id => encodeURIComponent(String(id))

    /** "M1.2, M1.3" → ['M1.2', 'M1.3']; blanks and repeats dropped. */
    function parseDepends(text) {
      return [...new Set(String(text ?? '').split(/[\s,]+/).map(id => id.trim()).filter(id => id !== '' && id !== '—'))]
    }

    /** The ids of `list` with the one at `index` moved by `delta`, or null when it cannot move. */
    function movedIds(list, index, delta) {
      const ids = list.map(item => item.id)
      const to = index + delta
      if (index < 0 || index >= ids.length || to < 0 || to >= ids.length) return null
      const [id] = ids.splice(index, 1)
      ids.splice(to, 0, id)
      return ids
    }

    /**
     * The request of one editor action: `{ method, path, body }` against
     * `/projects/:id/roadmap…`. Every body carries `baseVersion`, the document
     * version the human saw (409 roadmap-version-conflict when it moved).
     */
    function roadmapEditRequest(kind, { milestoneId, taskId, ids } = {}, values = {}, baseVersion) {
      const body = { baseVersion }
      const text = key => String(values[key] ?? '')
      switch (kind) {
        case 'meta': return { method: 'PUT', path: '/meta', body: { ...body, title: text('title').trim() === '' ? null : text('title'), preamble: text('preamble') } }
        case 'milestone-new': return { method: 'POST', path: '/milestones', body: { ...body, title: text('title'), description: text('description') } }
        case 'milestone-edit': return { method: 'PUT', path: `/milestones/${enc(milestoneId)}`, body: { ...body, title: text('title'), description: text('description') } }
        case 'milestone-drop': return { method: 'PUT', path: `/milestones/${enc(milestoneId)}`, body: { ...body, dropped: { reason: text('reason') } } }
        case 'milestone-restore': return { method: 'PUT', path: `/milestones/${enc(milestoneId)}`, body: { ...body, dropped: null } }
        case 'milestone-delete': return { method: 'DELETE', path: `/milestones/${enc(milestoneId)}`, body }
        case 'milestone-order': return { method: 'PUT', path: '/order/milestones', body: { ...body, milestoneIds: ids } }
        case 'task-new': return { method: 'POST', path: `/milestones/${enc(milestoneId)}/tasks`, body: { ...body, ...taskFields(values) } }
        case 'task-edit': return { method: 'PUT', path: `/tasks/${enc(taskId)}`, body: { ...body, ...taskFields(values) } }
        case 'task-delete': return { method: 'DELETE', path: `/tasks/${enc(taskId)}`, body }
        case 'task-order': return { method: 'PUT', path: `/order/milestones/${enc(milestoneId)}/tasks`, body: { ...body, taskIds: ids } }
        default: throw new BoardError('invalid-roadmap-edit', `Unknown roadmap edit ${String(kind)}.`)
      }
    }

    /** Task form values as the API takes them. */
    function taskFields(values) {
      const doneWhen = String(values.doneWhen ?? '')
      return { title: String(values.title ?? ''), description: String(values.description ?? ''), doneWhen: doneWhen.trim() === '' ? null : doneWhen, depends: parseDepends(values.depends) }
    }

    /** The item a form edits, found in a document: `{ title, description, … }`, or null. */
    function roadmapTarget(doc, kind, { milestoneId, taskId } = {}) {
      if (doc === null || doc === undefined) return null
      if (kind === 'meta') return { title: doc.title ?? '', preamble: doc.preamble ?? '' }
      if (kind === 'milestone-new') return {}
      const milestone = (doc.milestones ?? []).find(m => m.id === milestoneId)
      if (kind.startsWith('milestone')) return milestone === undefined ? null : { title: milestone.title, description: milestone.description, dropped: milestone.dropped }
      if (kind === 'task-new') return milestone === undefined ? null : {}
      const task = (doc.milestones ?? []).flatMap(m => m.tasks ?? []).find(item => item.id === taskId)
      return task === undefined ? null : { title: task.title, description: task.description, doneWhen: task.doneWhen ?? '', depends: (task.depends ?? []).join(', ') }
    }

    /**
     * What changed in the edited item between the version a form opened on
     * and the latest document of a 409: `['removed']`, or the field names.
     */
    function roadmapConflictChanges(original, latestDoc, kind, target) {
      const latest = roadmapTarget(latestDoc, kind, target)
      if (latest === null) return ['removed']
      return Object.keys(original ?? {}).filter(key => JSON.stringify(original[key] ?? null) !== JSON.stringify(latest[key] ?? null))
    }

    /** Form fields per kind (labels are `roadmapStore.field.<name>`). */
    const ROADMAP_FORM_FIELDS = {
      'meta': [['title', 'input'], ['preamble', 'area']],
      'milestone-new': [['title', 'input'], ['description', 'area']],
      'milestone-edit': [['title', 'input'], ['description', 'area']],
      'milestone-drop': [['reason', 'input']],
      'task-new': [['title', 'input'], ['description', 'area'], ['doneWhen', 'area'], ['depends', 'input']],
      'task-edit': [['title', 'input'], ['description', 'area'], ['doneWhen', 'area'], ['depends', 'input']],
    }

    /** One open editor form; the draft survives a 409 until the human applies it on the latest version or discards it. */
    function RoadmapForm({ form, busy, onChange, onSubmit, onCancel, t }) {
      const fields = ROADMAP_FORM_FIELDS[form.kind] ?? []
      const ready = fields.length === 0 || form.kind === 'meta' || String(form.values[fields[0][0]] ?? '').trim() !== ''
      const conflict = form.conflict
      return h('form', {
        className: 'rb-feedback-form rb-rs-form', 'data-roadmap-form': form.kind, 'aria-label': t(`roadmapStore.form.${form.kind}`),
        onSubmit: (event) => { event?.preventDefault?.(); if (ready && !busy) onSubmit() },
        // Escape closes this form only, never the whole dialog under it.
        onKeyDown: (event) => {
          if (event?.key !== 'Escape' || event.isComposing === true) return
          event.preventDefault?.()
          event.stopPropagation?.()
          if (!busy) onCancel()
        },
      },
      h('h5', { className: 'rb-section-title' }, t(`roadmapStore.form.${form.kind}`), form.targetId ? ` · ${form.targetId}` : ''),
      fields.map(([name, type]) => h('label', { key: name, className: 'rb-label' }, t(`roadmapStore.field.${name}`),
        h(type === 'area' ? 'textarea' : 'input', {
          className: `rb-input${name === 'depends' ? ' rb-mono' : ''}`, name, rows: type === 'area' ? 3 : undefined, autoComplete: 'off',
          value: String(form.values[name] ?? ''), disabled: busy, placeholder: name === 'depends' ? 'M1.1, M1.2' : undefined,
          onChange: event => onChange({ [name]: String(event.target.value ?? '') }),
        }))),
      conflict === null || conflict === undefined ? null : h('div', { className: 'rb-notice rb-notice-error rb-feedback-error', role: 'alert', 'data-roadmap-conflict': String(conflict.version) },
        h('span', null, t('roadmapStore.conflict.banner', { version: conflict.version })),
        h('span', null, conflict.changes.includes('removed') ? t('roadmapStore.conflict.removed')
          : conflict.changes.length === 0 ? t('roadmapStore.conflict.untouched')
            : t('roadmapStore.conflict.changed', { fields: conflict.changes.map(key => t(`roadmapStore.field.${key}`)).join(', ') }))),
      form.error ? h(ErrorLine, { error: form.error, t }) : null,
      h('div', { className: 'rb-row' },
        h('span', { className: 'rb-grow' }),
        h('button', { type: 'button', className: 'rb-btn', disabled: busy, onClick: onCancel }, conflict ? t('roadmapStore.conflict.discard') : t('roadmapStore.cancel')),
        h('button', { type: 'submit', className: 'rb-btn rb-btn-primary', disabled: busy || !ready || (conflict && conflict.changes.includes('removed') && form.kind !== 'milestone-new' && form.kind !== 'meta') },
          conflict ? t('roadmapStore.conflict.reapply') : t('roadmapStore.save'))))
    }

    /** A small icon-less action button. */
    const rsButton = (key, label, onClick, disabled, extra = {}) => h('button', { key, type: 'button', className: 'rb-btn', disabled, onClick, ...extra }, label)

    /** Delete with a second click to confirm. */
    function confirmable(armed, setArmed, key, label, run, disabled, t) {
      if (armed !== key) return rsButton(key, label, () => setArmed(key), disabled)
      return h('span', { key, className: 'rb-row' },
        rsButton('yes', t('roadmapStore.confirmDelete'), () => { setArmed(null); run() }, disabled, { className: 'rb-btn rb-btn-danger' }),
        rsButton('no', t('roadmapStore.cancel'), () => setArmed(null), disabled))
    }

    /**
     * The roadmap panel: source badge and switch (with the rollback
     * confirmation), import and export, and — in db mode — the editor.
     */
    function RoadmapStorePanel({ store, projectId, view, t, initialForm = null }) {
      const project = view?.project ?? {}
      const db = project.roadmapSource === 'db'
      const [doc, setDoc] = useState(null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const [notice, setNotice] = useState(null)
      const [form, setForm] = useState(null)
      const [armed, setArmed] = useState(null)
      const [rollback, setRollback] = useState(null)
      // In git mode `doc` is the stored (not shown) document, if any: the switch must say whether it imports or reuses it.
      const version = doc?.version ?? (db ? project.roadmapVersion ?? 0 : 0)
      // Every published version (this tab's or another's, via SSE) re-reads the document.
      useEffect(() => {
        let cancelled = false
        if (projectId === null) { setDoc(null); return undefined }
        request(roadmapStorePath(projectId)).then((answer) => { if (!cancelled) setDoc(answer?.roadmap ?? null) }, (failed) => {
          // Git mode only asks whether a stored copy exists; an unavailable store means "nothing stored".
          if (!cancelled && db) setError(failed)
        })
        return () => { cancelled = true }
      }, [projectId, db, project.roadmapVersion])
      // Opened by a quick action (the blank board's Add a milestone, or the
      // toolbar's Add): start in that form. A git board cannot edit, so the form
      // waits until the human switched to a database roadmap; the ids survive
      // the import, so the target milestone is still the one they picked.
      const pendingForm = useRef(initialForm)
      useEffect(() => {
        if (!db || pendingForm.current === null) return
        const pending = pendingForm.current
        const form = typeof pending === 'string' ? { form: pending } : pending
        const kind = form.form ?? form.kind
        // A task form needs its milestone in this document; wait for the document,
        // then say so instead of opening a form that would post to a missing id.
        if (kind === 'task-new' && form.milestoneId !== undefined) {
          // Wait for the document the view names: right after a switch, `doc` is still the
          // stored document the board no longer shows, and its milestones are not the target's.
          if (doc === null || (Number.isInteger(project.roadmapVersion) && doc.version !== project.roadmapVersion)) return
          if (!(Array.isArray(doc.milestones) ? doc.milestones : []).some(item => item.id === form.milestoneId)) {
            pendingForm.current = null
            setNotice(t('roadmapStore.taskMilestoneGone', { id: form.milestoneId }))
            return
          }
        }
        pendingForm.current = null
        openForm(kind, form.milestoneId === undefined ? {} : { milestoneId: form.milestoneId })
      }, [db, doc?.version, project.roadmapVersion])

      const run = (call, done) => {
        if (busy) return Promise.resolve()
        setBusy(true)
        setError(null)
        setNotice(null)
        return Promise.resolve().then(call).then((answer) => {
          if (answer?.roadmap !== undefined && answer.roadmap !== null) setDoc(answer.roadmap)
          done?.(answer)
        }, (failed) => {
          if (failed?.code === 'roadmap-version-conflict' && failed.details?.roadmap !== undefined) setDoc(failed.details.roadmap)
          setError(failed)
        }).finally(() => setBusy(false))
      }
      const edit = (kind, target, values, base) => {
        const { method, path, body } = roadmapEditRequest(kind, target, values, base)
        return mutate(store, projectId, roadmapStorePath(projectId, path), { method, body })
      }
      const quick = (kind, target) => run(() => edit(kind, target, {}, version))
      const openForm = (kind, target = {}) => {
        const original = roadmapTarget(doc, kind, target) ?? {}
        setArmed(null)
        setForm({ kind, target, targetId: target.taskId ?? target.milestoneId ?? null, values: { ...original }, original, baseVersion: version, conflict: null, error: null })
      }
      const submitForm = () => {
        const current = form
        if (current === null || busy) return
        const base = current.conflict?.version ?? current.baseVersion
        setBusy(true)
        edit(current.kind, current.target, current.values, base).then(() => {
          setForm(null)
          setNotice(t('roadmapStore.saved'))
        }, (failed) => {
          if (failed?.code === 'roadmap-version-conflict' && Number.isInteger(failed.details?.version)) {
            const latest = failed.details.roadmap ?? null
            setDoc(latest)
            setForm({ ...current, conflict: { version: failed.details.version, changes: roadmapConflictChanges(current.original, latest, current.kind, current.target) }, error: null })
          } else setForm({ ...current, error: failed })
        }).finally(() => setBusy(false))
      }
      const formFor = (kind, target = {}) => form !== null && form.kind === kind && (form.target.taskId ?? form.target.milestoneId ?? null) === (target.taskId ?? target.milestoneId ?? null)
        ? h(RoadmapForm, { key: `form:${kind}`, form, busy, t, onChange: patch => setForm(f => ({ ...f, values: { ...f.values, ...patch } })), onSubmit: submitForm, onCancel: () => setForm(null) })
        : null

      const copyMarkdown = () => run(async () => {
        const answer = await request(roadmapStorePath(projectId, '/export'))
        await globalThis.navigator?.clipboard?.writeText?.(String(answer?.markdown ?? ''))
        setNotice(t('roadmapStore.copied'))
      })
      const writeFile = () => run(async () => {
        const answer = await request(roadmapStorePath(projectId, '/export-file'), { method: 'POST', body: {} })
        setNotice(t('roadmapStore.written', { path: String(answer?.path ?? project.roadmapPath ?? '') }))
      })
      const switchSource = body => run(() => mutate(store, projectId, roadmapStorePath(projectId, '/source'), { body: { ...body, baseConfigVersion: project.configVersion ?? 1 } }), () => {
        setRollback(null)
        setNotice(t(body.source === 'db' ? 'roadmapStore.switchedDb' : 'roadmapStore.switchedGit'))
      })
      const importFile = () => run(() => mutate(store, projectId, roadmapStorePath(projectId, '/import'), { body: { baseVersion: version, from: 'git' } }),
        () => setNotice(t('roadmapStore.imported')))

      const path = String(project.roadmapPath ?? 'ROADMAP.md')
      const base = String(project.baseBranch ?? 'main')
      const sourcePart = h('section', { className: 'rb-card rb-rs-source', 'aria-label': t('roadmapStore.sourceTitle') },
        h('div', { className: 'rb-row rb-wrap' },
          h('strong', null, t('roadmapStore.sourceTitle')),
          h('span', { className: 'rb-chip rb-mono', 'data-roadmap-source': db ? 'db' : 'git' },
            db ? t('roadmapStore.source.db', { version }) : t('roadmapStore.source.git', { branch: base }))),
        h('p', { className: 'rb-caption' }, db ? t('roadmapStore.hint.db') : t('roadmapStore.hint.git', { path, base })),
        !db && version > 0 ? h('p', { className: 'rb-caption', 'data-roadmap-stored': String(version) }, t('roadmapStore.hint.stored', { version })) : null,
        h('div', { className: 'rb-row rb-wrap' },
          // An existing stored document is never silently reused: importing replaces it at its version, or the human picks it explicitly.
          db ? null : rsButton('to-db', t('roadmapStore.switchToDb'), () => switchSource({ source: 'db', mode: 'import', ...(version > 0 ? { baseVersion: version } : {}) }), busy, { className: 'rb-btn rb-btn-primary' }),
          db || version === 0 ? null : rsButton('to-db-existing', t('roadmapStore.switchExisting', { version }), () => switchSource({ source: 'db', mode: 'existing' }), busy),
          db && rollback === null ? rsButton('to-git', t('roadmapStore.switchToGit'), () => setRollback({ exportToFile: true, commitToBase: false }), busy) : null,
          db ? confirmable(armed, setArmed, 'import', t('roadmapStore.import'), importFile, busy, t) : null,
          rsButton('copy', t('roadmapStore.export'), copyMarkdown, busy),
          db ? rsButton('write', t('roadmapStore.exportFile', { path }), writeFile, busy) : null),
        rollback === null ? null : h('div', { className: 'rb-card rb-rs-rollback', role: 'group', 'aria-label': t('roadmapStore.rollback.title') },
          h('h5', { className: 'rb-section-title' }, t('roadmapStore.rollback.title')),
          h('p', { className: 'rb-caption' }, t('roadmapStore.rollback.body', { base, path })),
          h('label', { className: 'rb-row' }, h('input', { type: 'checkbox', checked: rollback.exportToFile || rollback.commitToBase, disabled: busy || rollback.commitToBase,
            onChange: event => setRollback(r => ({ ...r, exportToFile: event.target.checked === true })) }), h('span', null, t('roadmapStore.rollback.export', { path }))),
          h('label', { className: 'rb-row' }, h('input', { type: 'checkbox', checked: rollback.commitToBase, disabled: busy,
            onChange: event => setRollback(r => ({ ...r, commitToBase: event.target.checked === true })) }), h('span', null, t('roadmapStore.rollback.commit', { base }))),
          h('div', { className: 'rb-row' }, h('span', { className: 'rb-grow' }),
            rsButton('cancel', t('roadmapStore.cancel'), () => setRollback(null), busy),
            rsButton('confirm', t('roadmapStore.rollback.confirm'), () => switchSource({ source: 'git', exportToFile: rollback.exportToFile || rollback.commitToBase, commitToBase: rollback.commitToBase }), busy, { className: 'rb-btn rb-btn-primary' }))))

      const milestones = Array.isArray(doc?.milestones) ? doc.milestones : []
      const editor = !db ? null : h('section', { className: 'rb-rs-editor', 'aria-label': t('roadmapStore.editorTitle') },
        h('div', { className: 'rb-row rb-wrap' },
          h('h4', { className: 'rb-section-title rb-grow' }, String(doc?.title ?? t('header.untitled'))),
          rsButton('meta', t('roadmapStore.meta.edit'), () => openForm('meta'), busy),
          rsButton('new-ms', t('roadmapStore.milestone.new'), () => openForm('milestone-new'), busy, { className: 'rb-btn rb-btn-primary' })),
        formFor('meta'), formFor('milestone-new'),
        milestones.length === 0 ? h('p', { className: 'rb-notice' }, t('roadmapStore.empty')) : null,
        h('ol', { className: 'rb-rs-list' }, milestones.map((milestone, mi) => {
          const target = { milestoneId: milestone.id }
          const tasks = Array.isArray(milestone.tasks) ? milestone.tasks : []
          return h('li', { key: milestone.id, className: 'rb-rs-milestone', 'data-roadmap-milestone': milestone.id },
            h('div', { className: 'rb-row rb-wrap' },
              h('span', { className: 'rb-mono rb-caption' }, milestone.id),
              h('strong', { className: 'rb-grow' }, String(milestone.title ?? '')),
              milestone.dropped ? h('span', { className: 'rb-badge rb-st-dropped' }, t('status.dropped')) : null,
              rsButton('up', '↑', () => quick('milestone-order', { ids: movedIds(milestones, mi, -1) }), busy || mi === 0, { 'aria-label': t('roadmapStore.order.up', { id: milestone.id }), title: t('roadmapStore.order.up', { id: milestone.id }) }),
              rsButton('down', '↓', () => quick('milestone-order', { ids: movedIds(milestones, mi, 1) }), busy || mi === milestones.length - 1, { 'aria-label': t('roadmapStore.order.down', { id: milestone.id }), title: t('roadmapStore.order.down', { id: milestone.id }) }),
              rsButton('edit', t('roadmapStore.milestone.edit'), () => openForm('milestone-edit', target), busy),
              milestone.dropped
                ? rsButton('restore', t('roadmapStore.milestone.restore'), () => quick('milestone-restore', target), busy)
                : rsButton('drop', t('roadmapStore.milestone.drop'), () => openForm('milestone-drop', target), busy),
              confirmable(armed, setArmed, `del:${milestone.id}`, t('roadmapStore.milestone.delete'), () => quick('milestone-delete', target), busy, t),
              rsButton('new-task', t('roadmapStore.task.new'), () => openForm('task-new', target), busy)),
            formFor('milestone-edit', target), formFor('milestone-drop', target), formFor('task-new', target),
            h('ol', { className: 'rb-rs-tasks' }, tasks.map((task, ti) => {
              const taskTarget = { milestoneId: milestone.id, taskId: task.id }
              return h('li', { key: task.id, className: 'rb-rs-task', 'data-roadmap-task': task.id },
                h('div', { className: 'rb-row rb-wrap' },
                  h('span', { className: 'rb-mono rb-caption' }, task.id),
                  h('span', { className: 'rb-grow' }, String(task.title ?? '')),
                  rsButton('up', '↑', () => quick('task-order', { milestoneId: milestone.id, ids: movedIds(tasks, ti, -1) }), busy || ti === 0, { 'aria-label': t('roadmapStore.order.up', { id: task.id }), title: t('roadmapStore.order.up', { id: task.id }) }),
                  rsButton('down', '↓', () => quick('task-order', { milestoneId: milestone.id, ids: movedIds(tasks, ti, 1) }), busy || ti === tasks.length - 1, { 'aria-label': t('roadmapStore.order.down', { id: task.id }), title: t('roadmapStore.order.down', { id: task.id }) }),
                  rsButton('edit', t('roadmapStore.task.edit'), () => openForm('task-edit', taskTarget), busy),
                  confirmable(armed, setArmed, `del:${task.id}`, t('roadmapStore.task.delete'), () => quick('task-delete', taskTarget), busy, t)),
                formFor('task-edit', taskTarget))
            })))
        })))

      return h('div', { className: 'rb-rs', 'data-roadmap-store': db ? 'db' : 'git' },
        h(ErrorLine, { error, t }),
        notice === null ? null : h('p', { className: 'rb-notice rb-notice-ok', role: 'status' }, notice),
        sourcePart, editor)
    }

    /**
     * Toolbar button + modal dialog for the roadmap source and editor. Escape
     * inside a form closes that form; elsewhere it closes the dialog.
     */
    function RoadmapStoreTool({ store, projectId, view, t, openRequest = null }) {
      const [openFor, setOpenFor] = useState(null)
      const [initialForm, setInitialForm] = useState(null)
      const buttonRef = useRef(null)
      const open = projectId !== null && openFor === projectId
      // Each new request (`{ nonce, form }`) opens the dialog on that form.
      useEffect(() => {
        if (openRequest === null || projectId === null) return
        setInitialForm(openRequest)
        setOpenFor(projectId)
      }, [openRequest?.nonce])
      const bind = useCallback((dialog) => { if (dialog !== null && !dialog.open) dialog.showModal?.() }, [])
      const label = view?.project?.roadmapSource === 'db' ? t('roadmapStore.openDb', { version: view.project.roadmapVersion ?? 0 }) : t('roadmapStore.open')
      return [
        h('button', {
          key: 'rs-button', type: 'button', ref: buttonRef, className: `rb-btn rb-kb-tool${open ? ' rb-kb-tool-active' : ''}`, disabled: projectId === null || view === null,
          'aria-label': label, title: label, 'aria-haspopup': 'dialog', 'data-roadmap-store-open': '', onClick: () => { setInitialForm(null); setOpenFor(projectId) },
        }, h(Glyph, { name: 'doc', size: 16 })),
        !open ? null : h('dialog', {
          key: `rs:${projectId}`, ref: bind, className: 'rb-kb-agents-dialog rb-rs-dialog', 'aria-labelledby': 'rb-rs-title',
          onKeyDown: event => event.stopPropagation?.(),
          onClose: () => { setOpenFor(null); buttonRef.current?.focus?.() },
        },
        h('div', { className: 'rb-kb-drawerhead' },
          h('h2', { id: 'rb-rs-title', className: 'rb-section-title' }, t('roadmapStore.title')),
          h('span', { className: 'rb-grow' }),
          h('button', { type: 'button', className: 'rb-btn rb-btn-icon', 'aria-label': t('roadmapStore.close'), title: t('roadmapStore.close'), onClick: () => setOpenFor(null) },
            h(Glyph, { name: 'x', size: 14 }))),
        h('div', { className: 'rb-kb-drawerbody' }, h(RoadmapStorePanel, { store, projectId, view, t, initialForm }))),
      ]
    }
