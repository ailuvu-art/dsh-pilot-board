    /* ── milestone feedback inbox ─────────────────────────────────────────── */

    /** An inline error: our copy, the Host's own message, and Try again when the failure is retryable. */
    function FeedbackError({ error, onRetry, t }) {
      if (error === null || error === undefined) return null
      const code = errorCode(error)
      const key = `error.${code}`
      const message = String(error.message ?? '')
      return h('div', { className: 'rb-notice rb-notice-error rb-feedback-error', role: 'alert' },
        h('span', null, hasCopy(t, key) ? t(key) : t('error.unknown', { code })),
        message === '' ? null : h('span', { className: 'rb-caption rb-feedback-text' }, message),
        isRetryable(error) && typeof onRetry === 'function'
          ? h('button', { type: 'button', className: 'rb-btn', onClick: onRetry }, t('retry'))
          : null)
    }

    /** Pending / Linked / Closed, as a badge (not a roadmap task state). */
    function FeedbackStatus({ status, t }) {
      const known = ['pending', 'linked', 'closed'].includes(status) ? status : 'pending'
      const tone = { pending: 'review', linked: 'done', closed: 'todo' }[known]
      return h('span', { className: `rb-badge rb-st-${tone}` }, h('span', { className: 'rb-dot', 'aria-hidden': 'true' }), t(`feedback.status.${known}`))
    }

    /**
     * The capture form: text (required), optional category, optional done
     * source task, and (while sessions can open) Open an agent session, on by
     * default, so one Send both saves the item and opens its session.
     */
    function CaptureForm({ milestone, state, controls, captureRef, sessions = false, t }) {
      const values = state.drafts.get('capture')
      const busy = state.busy === 'capture'
      const locked = state.busy !== null
      const done = (Array.isArray(milestone.tasks) ? milestone.tasks : []).filter(task => task?.status === 'done')
      const source = typeof values.sourceTaskId === 'string' ? values.sourceTaskId : ''
      const opening = sessions && values.openSession !== false
      return h('form', {
        className: 'rb-feedback-form', 'aria-label': t('feedback.add'),
        onSubmit: (event) => {
          event?.preventDefault?.()
          void controls?.submit('add')
        },
      },
      h('label', { className: 'rb-label' }, t('feedback.sourceLabel'),
        h('select', {
          className: 'rb-select', name: 'sourceTaskId', value: source, disabled: busy,
          onChange: (event) => controls?.draft('capture', { sourceTaskId: String(event.target.value ?? '') }),
        },
        h('option', { value: '' }, t('feedback.sourceNone')),
        done.map(task => h('option', { key: task.id, value: task.id }, `${task.id}: ${String(task.title ?? '')}`)))),
      h('label', { className: 'rb-label' }, t('feedback.categoryLabel'),
        h('select', {
          className: 'rb-select', name: 'category', value: FEEDBACK_CATEGORIES.includes(values.category) ? values.category : '', disabled: busy,
          onChange: (event) => controls?.draft('capture', { category: String(event.target.value ?? '') }),
        },
        h('option', { value: '' }, t('feedback.categoryNone')),
        FEEDBACK_CATEGORIES.map(category => h('option', { key: category, value: category }, t(`feedback.category.${category}`))))),
      h('label', { className: 'rb-label' }, t('feedback.textLabel'),
        h('textarea', {
          className: 'rb-input', name: 'text', rows: 3, value: String(values.text ?? ''), disabled: busy, ref: captureRef,
          placeholder: t('feedback.textPlaceholder'), 'aria-label': t('feedback.textLabel'),
          onChange: (event) => controls?.draft('capture', { text: String(event.target.value ?? '') }),
        })),
      sessions
        ? h('label', { className: 'rb-row rb-feedback-check' },
            h('input', {
              type: 'checkbox', name: 'openSession', checked: opening, disabled: busy,
              onChange: (event) => controls?.draft('capture', { openSession: event.target.checked === true }),
            }),
            h('span', null, t('feedback.openSession')))
        : null,
      h(FeedbackError, { error: state.errors.get('capture') ?? null, t, onRetry: () => { void controls?.retry('capture') } }),
      h('div', { className: 'rb-row' },
        h('span', { className: 'rb-grow' }),
        h('button', { type: 'button', className: 'rb-btn', disabled: busy, onClick: () => controls?.cancelCapture() }, t('feedback.cancelForm')),
        h('button', { type: 'submit', className: 'rb-btn rb-btn-primary', disabled: locked || !nonBlank(values.text) },
          busy ? t('feedback.saving') : (opening ? t('feedback.saveAndOpen') : t('feedback.save')))))
    }

    /** Link / close / create-follow-up form of one pending item. */
    function ItemForm({ item, kind, milestones, index, state, controls, t }) {
      const key = `${kind}:${item.id}`
      const values = state.drafts.get(key) ?? {}
      const busy = state.busy === item.id
      const locked = state.busy !== null
      const field = (patch) => controls?.draft(key, patch)
      const fields = []
      let ready = false
      let submitLabel = ''
      if (kind === 'link') {
        const tasks = [...index.values()].filter(task => task.removed !== true)
        fields.push(h('label', { key: 'target', className: 'rb-label' }, t('feedback.linkLabel'),
          h('select', {
            className: 'rb-select', name: 'targetTaskId', value: String(values.targetTaskId ?? ''), disabled: busy,
            onChange: (event) => field({ targetTaskId: String(event.target.value ?? '') }),
          },
          h('option', { value: '' }, t('feedback.linkPick')),
          tasks.map(task => h('option', { key: task.id, value: task.id }, t('feedback.linkOption', {
            id: task.id, title: String(task.title ?? ''), status: hasCopy(t, `status.${task.status}`) ? t(`status.${task.status}`) : String(task.status ?? ''),
          }))))))
        ready = nonBlank(values.targetTaskId)
        submitLabel = t('feedback.linkSubmit')
      } else if (kind === 'close') {
        fields.push(h('label', { key: 'reason', className: 'rb-label' }, t('feedback.closeLabel'),
          h('textarea', {
            className: 'rb-input', name: 'reason', rows: 2, value: String(values.reason ?? ''), disabled: busy,
            'aria-label': t('feedback.closeLabel'), onChange: (event) => field({ reason: String(event.target.value ?? '') }),
          })))
        ready = nonBlank(values.reason)
        submitLabel = t('feedback.closeSubmit')
      } else {
        fields.push(
          h('p', { key: 'hint', className: 'rb-caption rb-feedback-text' }, t('feedback.convertHint')),
          h('label', { key: 'title', className: 'rb-label' }, t('feedback.convertTitle'),
            h('input', {
              className: 'rb-input', name: 'title', value: String(values.title ?? ''), disabled: busy, autoComplete: 'off',
              onChange: (event) => field({ title: String(event.target.value ?? '') }),
            })),
          h('label', { key: 'criteria', className: 'rb-label' }, t('feedback.convertCriteria'),
            h('textarea', {
              className: 'rb-input', name: 'criteria', rows: 3, value: String(values.criteria ?? ''), disabled: busy,
              onChange: (event) => field({ criteria: String(event.target.value ?? '') }),
            })),
          h('label', { key: 'destination', className: 'rb-label' }, t('feedback.convertDestination'),
            h('select', {
              className: 'rb-select', name: 'destinationMilestoneId', value: String(values.destinationMilestoneId ?? item.milestoneId), disabled: busy,
              onChange: (event) => field({ destinationMilestoneId: String(event.target.value ?? '') }),
            }, milestones.map(milestone => h('option', { key: milestone.id, value: milestone.id }, `${milestone.id}: ${String(milestone.title ?? '')}`)))))
        ready = convertReady(values)
        submitLabel = t('feedback.convertSubmit')
      }
      return h('form', {
        className: 'rb-feedback-form',
        onSubmit: (event) => {
          event?.preventDefault?.()
          void controls?.submit(kind, item.id)
        },
      },
      fields,
      h('div', { className: 'rb-row' },
        h('span', { className: 'rb-grow' }),
        h('button', { type: 'button', className: 'rb-btn', disabled: busy, onClick: () => controls?.closeForm(item.id) }, t('feedback.cancelForm')),
        h('button', { type: 'submit', className: 'rb-btn rb-btn-primary', disabled: locked || !ready },
          busy ? t('feedback.working') : submitLabel)))
    }

    /** A prepared follow-up task: what to publish, how, and where publication stands. */
    function DraftPanel({ item, milestones, baseBranch, roadmapPath, state, controls, t }) {
      const preview = item.preview ?? {}
      const conversion = item.conversion ?? {}
      const taskId = String(preview.taskId ?? conversion.taskId ?? '')
      const destinationId = String(preview.destinationMilestoneId ?? conversion.destinationMilestoneId ?? item.milestoneId)
      const destination = milestones.find(milestone => milestone.id === destinationId)
      const milestoneLabel = destination === undefined ? destinationId : `${destinationId}: ${String(destination.title ?? '')}`
      const commit = shortCommit(preview.baseCommit ?? conversion.baseCommit)
      const markdown = typeof preview.markdown === 'string' ? preview.markdown : ''
      const publication = item.publication ?? { state: 'awaiting-publication' }
      const conflict = publication.conflict ?? null
      const locked = state.busy !== null
      const busy = state.busy === item.id
      const base = String(baseBranch ?? 'main')
      const notice = state.notices.get(item.id)
      const status = []
      if (publication.state === 'awaiting-publication') {
        status.push(h('p', { key: 'awaiting', className: 'rb-notice', role: 'status' }, t('feedback.awaiting', { base })))
      } else if (publication.state === 'conflict' && conflict !== null) {
        status.push(h('div', { key: 'conflict', className: 'rb-notice rb-notice-error rb-feedback-error', role: 'status' },
          h('span', null, t('feedback.conflict', {
            kind: hasCopy(t, `feedback.kind.${conflict.kind}`) ? t(`feedback.kind.${conflict.kind}`) : String(conflict.kind ?? ''),
          })),
          h('span', { className: 'rb-feedback-text' }, String(conflict.message ?? '')),
          conflict.kind === 'collision' ? h('span', null, t('feedback.collision', { id: taskId, base })) : null,
          typeof conflict.marker === 'string' && conflict.marker !== ''
            ? h('span', null, t('feedback.marker'), ' ', h('code', { className: 'rb-mono' }, conflict.marker))
            : null,
          conflict.likelySame === true ? h('span', null, t('feedback.likelySame', { base })) : null))
      } else if (publication.state === 'error') {
        status.push(h('div', { key: 'error', className: 'rb-notice rb-notice-error rb-feedback-error', role: 'status' },
          h('span', null, t('feedback.publicationError', { code: String(publication.error?.code ?? 'error') })),
          h('span', { className: 'rb-feedback-text' }, String(publication.error?.message ?? ''))))
      }
      return h('div', { className: 'rb-feedback-draft' },
        h('h5', { className: 'rb-section-title' }, t('feedback.draftTitle', { id: taskId, milestone: milestoneLabel })),
        h('span', { className: 'rb-caption rb-mono' }, commit === null ? t('feedback.draftNoBase') : t('feedback.draftBase', { commit })),
        h('p', { className: 'rb-feedback-text' }, t('feedback.draftSteps', { base, milestone: destinationId, path: String(roadmapPath ?? 'ROADMAP.md') })),
        h('pre', { className: 'rb-pre rb-mono rb-feedback-markdown' }, markdown),
        status,
        notice === undefined ? null : h('p', { className: 'rb-caption', role: 'status' }, t(`feedback.${notice}`)),
        h('div', { className: 'rb-row rb-wrap' },
          h('button', { type: 'button', className: 'rb-btn', disabled: markdown === '', onClick: () => { void controls?.copy(item.id, markdown) } }, t('feedback.copy')),
          h('button', { type: 'button', className: 'rb-btn rb-btn-primary', disabled: locked, onClick: () => { void controls?.submit('reconcile', item.id) } },
            busy ? t('feedback.working') : t('feedback.check')),
          publication.state === 'conflict' && conflict?.kind === 'collision'
            ? h('button', { type: 'button', className: 'rb-btn', disabled: locked, onClick: () => { void controls?.submit('regenerate', item.id) } }, t('feedback.regenerate'))
            : null,
          h('button', { type: 'button', className: 'rb-btn', disabled: locked, onClick: () => { void controls?.submit('cancel', item.id) } }, t('feedback.cancelDraft'))))
    }

    /** A linked item's target, read from the board's canonical state first. */
    function LinkedTarget({ item, index, t }) {
      const id = String(item.resolution?.targetTaskId ?? item.target?.taskId ?? '')
      if (item.targetAvailable === false) return h('p', { className: 'rb-notice rb-feedback-text' }, t('feedback.targetGone', { id }))
      if (item.targetAvailable === null) return h('p', { className: 'rb-notice rb-feedback-text' }, t('feedback.targetUnknown', { id }))
      const task = index.get(id) ?? (item.target ? { id, title: item.target.title, status: item.target.status } : null)
      return h('div', { className: 'rb-row rb-wrap' },
        h('span', { className: 'rb-caption' }, t('feedback.linkedTo', { id })),
        task === null ? null : h('span', { className: 'rb-task-title' }, String(task.title ?? '')),
        task === null ? null : h(StatusBadge, { status: task.status, t }))
    }

    /** Text the user typed into a form that can no longer be shown (the item moved on): kept, copyable. */
    function unsentText(item, state) {
      if (item.status === 'pending' && !isConverting(item)) return ''
      const close = state.drafts.get(`close:${item.id}`)
      const convert = state.drafts.get(`convert:${item.id}`)
      return [close?.reason, convert?.title, convert?.criteria].filter(nonBlank).join('\n')
    }

    /** The sessions opened from an item (M6.4), newest last; each opens its session when the board can. */
    function FeedbackSessions({ item, openSession, t }) {
      const list = (Array.isArray(item.sessions) ? item.sessions : []).filter(entry => nonBlank(entry?.sessionId))
      if (list.length === 0) return null
      return h('div', { className: 'rb-row rb-wrap rb-feedback-sessions' }, list.map((entry, at) => {
        const label = t('feedback.sessionChip', { session: shortSession(entry.sessionId) })
        return typeof openSession === 'function'
          ? h('button', {
              key: `${entry.sessionId}:${at}`, type: 'button', className: 'rb-chip rb-mono', title: entry.sessionId,
              'data-feedback-session': entry.sessionId, onClick: () => { void openWithRetry(openSession, entry.sessionId) },
            }, label)
          : h('span', { key: `${entry.sessionId}:${at}`, className: 'rb-chip rb-mono', title: entry.sessionId, 'data-feedback-session': entry.sessionId }, label)
      }))
    }

    /** One feedback item card. */
    function FeedbackItem({ item, milestones, index, baseBranch, roadmapPath, state, controls, sessions = false, openSession, t }) {
      const locked = state.busy !== null
      const form = state.forms.get(item.id)
      const converting = isConverting(item)
      const unsent = unsentText(item, state)
      const category = FEEDBACK_CATEGORIES.includes(item.category) ? item.category : null
      const parts = [
        h('div', { key: 'head', className: 'rb-row rb-wrap' },
          h(FeedbackStatus, { status: item.status, t }),
          category === null ? null : h('span', { className: 'rb-chip' }, t(`feedback.category.${category}`)),
          nonBlank(item.sourceTaskId) ? h('span', { className: 'rb-chip' }, t('feedback.fromTask', { id: item.sourceTaskId })) : null,
          h('span', { className: 'rb-grow' }),
          h('span', { className: 'rb-caption' }, t('feedback.created', { time: relativeTime(item.createdAt, Date.now(), t) }))),
        h('p', { key: 'text', className: 'rb-feedback-text' }, String(item.text ?? '')),
        h(FeedbackSessions, { key: 'sessions', item, openSession, t }),
      ]
      const sessionNotice = state.notices.get(`session:${item.id}`)
      if (sessionNotice !== undefined && sessionNotice !== null && typeof sessionNotice === 'object') {
        parts.push(h('p', { key: 'session-notice', className: `rb-notice${sessionNotice.key === 'sessionOpened' ? ' rb-notice-ok' : ''}`, role: 'status' },
          t(`feedback.${sessionNotice.key}`, { session: shortSession(String(sessionNotice.session ?? '')), code: String(sessionNotice.code ?? '') })))
      }
      if (item.status === 'closed') {
        parts.push(h('p', { key: 'reason', className: 'rb-feedback-text' },
          h('span', { className: 'rb-caption' }, `${t('feedback.reason')} `), String(item.resolution?.reason ?? '')))
      }
      if (item.status === 'linked') parts.push(h(LinkedTarget, { key: 'target', item, index, t }))
      if (converting) parts.push(h(DraftPanel, { key: 'draft', item, milestones, baseBranch, roadmapPath, state, controls, t }))
      if (item.status === 'pending' && !converting) {
        if (form === undefined) {
          parts.push(h('div', { key: 'actions', className: 'rb-row rb-wrap' },
            h('button', { type: 'button', className: 'rb-btn rb-btn-primary', disabled: locked, onClick: () => controls?.openForm(item.id, 'convert') }, t('feedback.convert')),
            h('button', { type: 'button', className: 'rb-btn', disabled: locked, onClick: () => controls?.openForm(item.id, 'link') }, t('feedback.link')),
            h('button', { type: 'button', className: 'rb-btn', disabled: locked, onClick: () => controls?.openForm(item.id, 'close') }, t('feedback.close')),
            sessions
              ? h('button', { type: 'button', className: 'rb-btn', disabled: locked, onClick: () => { void controls?.submit('session', item.id) } },
                  state.busy === item.id ? t('feedback.working') : t('feedback.sessionOpen'))
              : null))
        } else {
          parts.push(h(ItemForm, { key: 'form', item, kind: form, milestones, index, state, controls, t }))
        }
      }
      if (unsent !== '') {
        parts.push(h('label', { key: 'unsent', className: 'rb-label' }, t('feedback.unsent'),
          h('textarea', { className: 'rb-input', rows: 2, readOnly: true, value: unsent })))
      }
      parts.push(h(FeedbackError, { key: 'error', error: state.errors.get(item.id) ?? null, t, onRetry: () => { void controls?.retry(item.id) } }))
      return h('article', { className: 'rb-feedback-item', 'aria-label': String(item.id) }, parts)
    }

    /**
     * One milestone's inbox, rendered from a `createFeedbackInbox` state:
     * Pending by default (plus any item whose last action failed, so its
     * error and kept text stay in view), History for linked and closed items.
     * Every user or Host string is a text child; nothing is parsed as HTML.
     */
    function FeedbackInboxContent({ milestone, milestones, index, baseBranch, roadmapPath, state, controls, captureRef, sessions = false, openSession, t }) {
      const items = Array.isArray(state.items) ? state.items : []
      const pending = items.filter(item => item.status === 'pending')
      const history = items.filter(item => item.status !== 'pending')
      const shown = state.filter === 'history' ? history : items.filter(item => item.status === 'pending' || state.errors.has(item.id))
      const tab = (filter, label) => h('button', {
        type: 'button', className: `rb-btn${state.filter === filter ? ' rb-btn-primary' : ''}`, 'aria-pressed': state.filter === filter,
        onClick: () => controls?.setFilter(filter),
      }, label)
      return h('section', { className: 'rb-feedback', 'aria-label': t('feedback.title', { id: milestone.id }) },
        h('div', { className: 'rb-row rb-wrap' },
          h('h4', { className: 'rb-section-title' }, t('feedback.title', { id: milestone.id })),
          h('span', { className: 'rb-grow' }),
          tab('pending', t('feedback.tabPending', { count: pending.length })),
          tab('history', t('feedback.tabHistory', { count: history.length })),
          state.drafts.has('capture') ? null : h('button', {
            type: 'button', className: 'rb-btn', disabled: state.busy !== null, onClick: () => controls?.openCapture(null),
          }, t('feedback.add'))),
        h('p', { className: 'rb-caption rb-feedback-text' }, t('feedback.hint')),
        state.drafts.has('capture') ? h(CaptureForm, { milestone, state, controls, captureRef, sessions, t }) : null,
        state.loadError === null ? null : h(FeedbackError, { error: state.loadError, t, onRetry: () => { void controls?.refresh() } }),
        !state.loaded && state.loadError === null ? h('p', { className: 'rb-caption', role: 'status' }, t('feedback.loading')) : null,
        state.loaded && shown.length === 0
          ? h('p', { className: 'rb-notice' }, state.filter === 'history' ? t('feedback.emptyHistory') : t('feedback.emptyPending'))
          : null,
        shown.map(item => h(FeedbackItem, { key: item.id, item, milestones, index, baseBranch, roadmapPath, state, controls, sessions, openSession, t })))
    }

    /** Focus a field and scroll it into view without jumping the whole sidebar. */
    function focusField(element) {
      try {
        element?.focus?.()
        element?.scrollIntoView?.({ block: 'nearest' })
      } catch {
        // Focus is a convenience; a detached node must not break the inbox.
      }
    }

    /** The mounted inbox of one milestone: owns its controller, like AttentionSection. */
    function FeedbackInbox({ projectId, milestone, milestones, index, baseBranch, roadmapPath, capture: open, onLinked, onChanged, sessions = false, openSession, t }) {
      const [state, setState] = useState(emptyInbox)
      const control = useRef(null)
      const callbacks = useRef({ onLinked, onChanged, sessions, openSession })
      callbacks.current = { onLinked, onChanged, sessions, openSession }
      useEffect(() => {
        const inbox = createFeedbackInbox(projectId, milestone.id, setState, {
          onLinked: () => callbacks.current.onLinked?.(),
          onChanged: () => callbacks.current.onChanged?.(),
          sessions: () => callbacks.current.sessions === true,
          // A session the Host opened from this inbox: show it (the client may not list it yet).
          onSession: (sessionId) => {
            const opener = callbacks.current.openSession
            if (typeof opener === 'function') void openWithRetry(opener, sessionId)
          },
        })
        control.current = inbox
        void inbox.refresh()
        return () => {
          inbox.dispose()
          control.current = null
        }
      }, [projectId, milestone.id])
      const captureRef = useRef(null)
      const wantFocus = useRef(false)
      // "Give feedback" on a done task opens the capture form, prefilled; the field may be far below.
      useEffect(() => {
        if (Number(open?.nonce) > 0 && control.current?.captureRequested(open.nonce, open.sourceTaskId ?? null) === true) {
          wantFocus.current = true
        }
      }, [open?.nonce])
      // Once the field is mounted (the render after openCapture), focus it and bring it into view.
      useEffect(() => {
        if (!wantFocus.current || captureRef.current === null) return
        wantFocus.current = false
        focusField(captureRef.current)
      })
      return h(FeedbackInboxContent, { milestone, milestones, index, baseBranch, roadmapPath, state, controls: control.current, captureRef, sessions, openSession, t })
    }

    function RemovedTasks({ tasks, now, disabled, handlers, t }) {
      const [open, setOpen] = useState(false)
      const list = Array.isArray(tasks) ? tasks : []
      if (list.length === 0) return null
      return h('section', { className: 'rb-card' },
        h('div', { className: 'rb-row rb-wrap' },
          h('h3', { className: 'rb-section-title' }, t('removed.title')),
          h('span', { className: 'rb-caption' }, `(${list.length})`),
          h('span', { className: 'rb-grow' }),
          h('button', {
            type: 'button', className: 'rb-btn', 'aria-expanded': open, title: t('removed.hint'),
            onClick: () => setOpen(value => !value),
          }, t('removed.hint'))),
        open
          ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '6px' } },
              list.map(task => h('div', { key: task.id, className: 'rb-task' },
                h('div', { className: 'rb-row rb-wrap' },
                  h('span', { className: 'rb-mono rb-caption' }, String(task.id)),
                  h('span', { className: 'rb-task-title' }, String(task.title ?? '')),
                  h('span', { className: 'rb-grow' }),
                  h(StatusBadge, { status: task.status, t }),
                  h(TaskActions, { task, disabled, run: handlers?.run, t })),
                h('div', { className: 'rb-task-meta' },
                  typeof task.claim?.sessionId === 'string'
                    ? h('span', { className: 'rb-mono', title: task.claim.sessionId }, shortSession(task.claim.sessionId))
                    : null,
                  h('span', { className: 'rb-caption' }, t('task.updated', { time: relativeTime(updatedAtOf(task), now, t) }))))))
          : null)
    }

    /** Project-wide timeline: newest first, filter by milestone. */
    function ProjectTimeline({ index, milestones, t }) {
      const [milestoneId, setMilestoneId] = useState('')
      const [open, setOpen] = useState(false)
      const rows = projectTimeline(index, milestoneId)
      return h('section', { className: 'rb-card' },
        h('div', { className: 'rb-row rb-wrap' },
          h('h3', { className: 'rb-section-title' }, t('timeline.title')),
          h('span', { className: 'rb-caption' }, t('timeline.count', { count: rows.length })),
          h('span', { className: 'rb-grow' }),
          h('button', {
            type: 'button', className: 'rb-btn', 'aria-expanded': open,
            onClick: () => setOpen(value => !value),
          }, open ? t('timeline.hide', { count: rows.length }) : t('timeline.show', { count: rows.length }))),
        open
          ? h('div', { style: { marginTop: '6px' } },
              h('label', { className: 'rb-label', style: { maxWidth: '220px' } }, t('timeline.filter'),
                h('select', {
                  className: 'rb-select', value: milestoneId, 'aria-label': t('timeline.filter'),
                  onChange: (event) => setMilestoneId(String(event.target.value ?? '')),
                },
                h('option', { value: '' }, t('timeline.all')),
                milestones.map(milestone => h('option', { key: milestone.id, value: milestone.id }, `${milestone.id}: ${milestone.title}`)))),
              rows.length === 0
                ? h('p', { className: 'rb-notice', style: { marginTop: '6px' } }, t('timeline.empty'))
                : h('ul', { className: 'rb-timeline' }, rows.map(row => h(TimelineRow, {
                    key: `${row.task.id}-${row.event.seq}`, event: row.event, task: row.task, t, showTask: true,
                  }))))
          : null)
    }

    function Header({ state, projects, openSession, busy, settingsOpen, onSelectProject, onReload, onToggleSettings, onSaveSettings, onCloseSettings, onError, t }) {
      const view = state.view
      const projectId = state.projectId
      const overall = overallProgress(view)
      const commit = shortCommit(view?.project?.baseCommit)
      const canOpen = typeof openSession === 'function'
      const known = projects.length > 0
        ? projects
        : (projectId === null ? [] : [{ projectId, repoName: String(view?.project?.repoName ?? '') }])
      const statusClass = state.streamError !== null ? ' rb-status-error' : (state.connected ? '' : ' rb-status-off')
      const statusText = state.streamError !== null ? t('connection.reconnecting') : (state.connected ? t('connection.live') : t('connection.offline'))
      // A Load button is useless on a project that cannot be resolved: say why.
      const loadError = state.view === null && state.loadError !== null ? state.loadError : null
      return h('header', { className: 'rb-card' },
        h('div', { className: 'rb-row rb-wrap' },
          h('label', { className: 'rb-label', style: { flex: '1 1 160px' } }, t('header.project'),
            h('select', {
              className: 'rb-select', value: projectId ?? '', 'aria-label': t('header.project'),
              disabled: busy || known.length <= 1,
              onChange: (event) => onSelectProject(String(event.target.value ?? '')),
            }, known.map(project => h('option', { key: project.projectId, value: project.projectId },
              t('header.projectOption', { repo: String(project.repoName ?? ''), id: project.projectId }))))),
          h('span', {
            className: `rb-status${statusClass}`, role: 'status',
            title: state.streamError === null ? statusText
              : `${statusText}${state.reconnectDelayMs === null ? '' : ` (${Math.round(state.reconnectDelayMs / 1000)}s)`}`,
          }, h('span', { className: 'rb-dot', 'aria-hidden': 'true' }), statusText),
          h('button', {
            type: 'button', className: 'rb-btn', disabled: busy || projectId === null,
            onClick: () => onReload(),
          }, busy ? t('reloading') : t('reload')),
          h('button', {
            type: 'button', className: 'rb-btn rb-btn-icon', 'aria-expanded': settingsOpen,
            'aria-controls': 'rb-settings', 'aria-label': t('header.settings'), title: t('header.settings'),
            disabled: view === null, onClick: onToggleSettings,
          }, '⚙')),
        h('h2', { className: 'rb-title', style: { marginTop: '6px' } }, String(view?.title ?? t('header.untitled'))),
        h('div', { className: 'rb-row rb-wrap', style: { marginTop: '2px' } },
          h('span', { className: 'rb-mono rb-caption' }, t('header.baseBranch', { branch: String(view?.project?.baseBranch ?? '—') })),
          h('span', { className: 'rb-mono rb-caption', title: String(view?.project?.baseCommit ?? '') },
            commit === null ? t('header.noCommit') : t('header.commit', { commit })),
          h('span', { className: 'rb-grow' }),
          h('span', { className: 'rb-caption' }, t('header.milestones', { done: overall.done, total: overall.total }))),
        view === null ? null : h('div', { className: 'rb-row', style: { marginTop: '6px' } },
          h(ProgressBar, { done: overall.done, total: overall.total, label: t('header.overall') }),
          h('span', { className: 'rb-caption rb-mono' }, `${overall.percent}%`)),
        settingsOpen && view !== null
          ? h(SettingsForm, { view, busy, t, onClose: onCloseSettings, onError, onSave: onSaveSettings })
          : null)
    }

    /** One project's revision list while mounted, re-read on every BoardView. No project (null) reads nothing. */
    function useRevisions(projectId, view) {
      const [state, setState] = useState(emptyRevisions)
      const control = useRef(null)
      useEffect(() => {
        if (typeof projectId !== 'string' || projectId === '') return undefined
        const active = createRevisions(projectId, setState)
        control.current = active
        setState(emptyRevisions(projectId))
        return () => {
          active.dispose()
          if (control.current === active) control.current = null
        }
      }, [projectId])
      useEffect(() => {
        void control.current?.refresh()
      }, [projectId, view])
      return { state, controls: control.current }
    }

    /** Whether this Host can start sessions: asked once per mount, cached per page load. */
    function useCapabilities(setCapabilities) {
      useEffect(() => {
        let cancelled = false
        loadCapabilities().then((value) => {
          if (!cancelled) setCapabilities(value)
        })
        return () => {
          cancelled = true
        }
      }, [])
    }

    /** One in-flight request at a time: busy, the notice and the error follow the latest one. */
    function usePerform(setBusy, setActionError, setNotice) {
      return useCallback((work) => {
        setBusy(true)
        setActionError(null)
        setNotice(null)
        const running = Promise.resolve().then(work)
        return running.then(
          (value) => {
            setBusy(false)
            return value
          },
          (error) => {
            setBusy(false)
            setActionError(error)
            throw error
          },
        )
      }, [])
    }

    /**
     * The task handlers a TaskCard reads (open claimant, approve, feedback,
     * release / reopen, Start), shared by the sidebar board and the Kanban
     * panel. `begin` (or null without the start capability) starts a task with
     * a request body, for the sidebar's Claim here.
     */
    function taskHandlers({
      store, projectId, view, perform, t, setNotice, setActionError, openSession, capabilities,
      startingId, setStartingId, startRun, revisions, qaReports, openFeedback,
    }) {
      const canOpen = typeof openSession === 'function'
      const handlers = {
        openSession: canOpen ? (id) => openSession(id) : undefined,
        approve: (id, body) => perform(() => taskRequest(store, id, 'approve', body, projectId)).then((result) => {
          const approved = taskIndex(result).get(id)
          if (approved?.status === 'done' && !approved.integration) setNotice(t('review.approved'))
          return result
        }),
        merge: (id, body) => perform(() => taskRequest(store, id, 'merge', body, projectId)),
        integrating: view?.integrating ?? null,
        project: view?.project ?? null,
        feedback: (id, text) => perform(() => taskRequest(store, id, 'feedback', { text }, projectId)),
        run: (kind, id) => {
          perform(() => taskRequest(store, id, kind, {}, projectId)).catch(() => {}) // the error is rendered from actionError
        },
        onFailure: (failure) => setActionError(new BoardError(failure.code ?? 'open-failed', 'The claimant session could not be opened.')),
        ownTaskId: null,
        startingId,
        openFeedback,
        revisions: projectId !== null && view?.project?.projectId === projectId && revisions?.state?.projectId === projectId ? { state: revisions.state, controls: revisions.controls } : undefined,
        qaReports: qaHandle(projectId, view, qaReports), // M5.1: client/650-qa-reports.js
      }
      if (capabilities?.start !== true) return { handlers, begin: null }
      /** Start (new session) or Claim here (this session); errors render from actionError. */
      const begin = (id, body) => {
        setStartingId(id)
        const running = perform(() => startRequest(store, id, body, projectId)).then((result) => {
          setNotice(startNotice(t, id, result))
          return typeof result?.sessionId === 'string' ? result.sessionId : ''
        })
        running.catch(() => {}).finally(() => setStartingId(null))
        return running
      }
      handlers.start = (id) => {
        startRun.current.cancelled = true
        const run = { cancelled: false }
        startRun.current = run
        begin(id, { mode: 'new' }).then((session) => {
          if (!canOpen || session === '' || run.cancelled) return
          void openWithRetry(openSession, session, { isCancelled: () => run.cancelled }).then((result) => {
            if (result?.ok === false && result.code !== 'cancelled') handlers.onFailure(result)
          })
        }, () => {})
      }
      return { handlers, begin }
    }

    /**
     * The whole board for the Session's project.
     * @param {{
     *   sessionId?: string,
     *   openSession?: (request: { sessionId: string }) => Promise<{ ok: boolean, code?: string }>,
     *   t: (key: string, params?: Record<string, unknown>) => string,
     * }} props
     */
    function RoadmapBoard({ sessionId, openSession, t, initialProjectId, onProjectChange }) {
      // One store per Session (attach/detach rides useBoard's effect); a project
      // picked from the header lives in its own project-keyed store, remembered here.
      const sessionStore = typeof sessionId === 'string' && sessionId !== '' ? storeFor(sessionId) : null
      const [pickedStore, setPickedStore] = useState(() => (
        typeof initialProjectId === 'string' && initialProjectId !== '' ? storeForProject(initialProjectId) : null))
      const store = pickedStore ?? sessionStore
      const state = useBoard(store)
      const [projects, setProjects] = useState([])
      const [busy, setBusy] = useState(false)
      const [notice, setNotice] = useState(null)
      const [actionError, setActionError] = useState(null)
      const [settingsOpen, setSettingsOpen] = useState(false)
      const [openMilestones, setOpenMilestones] = useState({})
      const [now, setNow] = useState(() => Date.now())
      const [capabilities, setCapabilities] = useState(() => CAPABILITIES ?? { start: false })
      const [startingId, setStartingId] = useState(null)
      // Open feedback inboxes by milestone id: `{ nonce, sourceTaskId }` (nonce > 0 opens the capture form).
      // Open inboxes are remembered per project: another project has its own set.
      // (the open map itself lives in OPEN_INBOXES; this state only re-renders on a change)
      const [, setInboxState] = useState(null)
      const [, setCountsVersion] = useState(0)
      // The navigation retry of the latest Start; cancelled by the next Start or on unmount.
      const startRun = useRef({ cancelled: false })
      const projectId = state.projectId

      useEffect(() => () => {
        startRun.current.cancelled = true
      }, [])

      // M3.3: the project's revisions, re-read on every BoardView
      // (the Host republishes after a submission or a decision).
      const revisions = useRevisions(projectId, state.view), qaReports = useQaReports(projectId, state.view)

      // Whether this Host can start sessions: asked once per mount, cached per page load.
      useCapabilities(setCapabilities)

      /** Explicit pick: switch this surface to the project's store. */
      const chooseProject = useCallback((next) => {
        setPickedStore(storeForProject(next))
        onProjectChange?.(next)
      }, [onProjectChange])

      // The picker lists what the ledger knows; refreshed once a project resolves.
      useEffect(() => {
        if (state.projectId === null) return undefined
        let cancelled = false
        loadProjects().then((list) => {
          if (!cancelled) setProjects(list)
        }).catch(() => {
          if (!cancelled) setProjects([])
        })
        return () => {
          cancelled = true
        }
      }, [state.projectId, state.view?.updatedAt])

      // Inbox counts: one storage-only request per board view, never a list per milestone.
      const refreshCounts = useCallback(() => {
        if (state.projectId === null) return
        loadFeedbackCounts(state.projectId).then(() => setCountsVersion(value => value + 1), () => {})
      }, [state.projectId])
      useEffect(() => {
        refreshCounts()
      }, [refreshCounts, state.view?.updatedAt])

      // Relative ages tick without asking the Host anything.
      useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 30_000)
        return () => clearInterval(timer)
      }, [])

      /** One in-flight request at a time; every button is disabled meanwhile. */
      const perform = usePerform(setBusy, setActionError, setNotice)

      // Open inboxes live in page memory per project, so a board remount or a
      // project switch and back restores them; the state only re-renders.
      const inboxes = projectId === null ? {} : (OPEN_INBOXES.get(projectId) ?? {})
      /** Change this project's open inboxes. */
      const updateInboxes = (change) => {
        if (projectId === null) return
        const next = change(OPEN_INBOXES.get(projectId) ?? {})
        OPEN_INBOXES.set(projectId, next)
        setInboxState({ projectId, open: next })
      }
      const view = state.view
      const index = taskIndex(view)
      const milestones = usableMilestones(view)
      const { handlers, begin } = taskHandlers({
        store, projectId, view, perform, t, setNotice, setActionError, openSession, capabilities,
        startingId, setStartingId, startRun, revisions, qaReports,
        openFeedback: (milestoneId, taskId) => updateInboxes(current => ({
          ...current, [milestoneId]: { nonce: ++captureRequests, sourceTaskId: taskId ?? null },
        })),
      })
      const scope = claimScope(sessionStore, store, sessionId)
      if (begin !== null && scope.allowed) {
        handlers.ownTaskId = scope.ownTaskId
        handlers.claimHere = (id) => {
          begin(id, { mode: 'current', sessionId }).catch(() => {})
        }
      }

      if (view === null) {
        return h('div', { className: 'rb-root', 'data-roadmap-board': '' },
          h(Header, {
            state, projects, openSession, busy, settingsOpen, t,
            onSelectProject: (next) => {
              if (next === '' || next === projectId) return
              chooseProject(next)
            },
            onReload: () => {
              perform(() => reloadProject(store, projectId)).catch(() => {})
            },
            onToggleSettings: () => setSettingsOpen(value => !value),
            onCloseSettings: () => setSettingsOpen(false),
            onSaveSettings: (patch) => perform(() => saveSettings(store, projectId, patch)),
            onError: (error) => setActionError(error),
          }),
          state.loadError !== null
            ? h('div', { className: 'rb-card' },
                h('h3', { className: 'rb-section-title' }, t('error.title')),
                h(ErrorLine, { error: state.loadError, t }),
                h('button', {
                  type: 'button', className: 'rb-btn', style: { marginTop: '6px' },
                  onClick: () => {
                    // Same resolution as last time: a picked project stays picked.
                    perform(() => retry(store)).catch(() => {})
                  },
                }, t('retry')))
            : h('p', { className: 'rb-notice', role: 'status' }, t('loading')))
      }

      const header = h(Header, {
        state,
        projects,
        openSession,
        busy,
        settingsOpen,
        t,
        onSelectProject: (next) => {
          if (next === '' || next === projectId) return
          chooseProject(next)
        },
        onReload: () => {
          perform(() => reloadProject(store, projectId)).catch(() => {})
        },
        onToggleSettings: () => setSettingsOpen(value => !value),
        onCloseSettings: () => setSettingsOpen(false),
        onSaveSettings: (patch) => perform(() => saveSettings(store, projectId, patch)),
        onError: (error) => setActionError(error),
      })

      const counts = projectId === null ? null : (FEEDBACK_COUNTS.get(projectId) ?? null)
      // Unsent inbox text of milestones the board cannot show right now (kept in memory).
      const keptDrafts = projectId === null ? [] : keptDraftMilestones(projectId).filter(id => !milestones.some(milestone => milestone.id === id))
      /** A feedback link changed the roadmap: re-read it now (GET /view is throttled), then recount. */
      const forceReload = () => {
        reloadProject(store, projectId).catch(() => {})
        refreshCounts()
      }

      const body = [
          h(ErrorLine, { key: 'action-error', error: actionError, t }),
          notice === null ? null : h('p', { key: 'notice', className: 'rb-notice rb-notice-ok', role: 'status' }, notice),
          state.streamError === null ? null : h('p', { key: 'stream-error', className: 'rb-notice', role: 'status' },
            state.reconnectDelayMs === null ? t('connection.reconnecting')
              : `${t('connection.reconnecting')} ${Math.round(state.reconnectDelayMs / 1000)}s`),
          h(ErrorsBlock, { key: 'errors', errors: view.errors, t }),
          projectId === null ? null : h(AgentsPanel, { key: `agents:${projectId}`, projectId, t }),
          projectId === null || view.project?.projectId !== projectId ? null
            : h(AttentionSection, { key: `attention:${projectId}`, projectId, view, index, t }),
          keptDrafts.length === 0 ? null : h('p', { key: 'kept-drafts', className: 'rb-notice', role: 'status' },
            t('feedback.keptDrafts', { milestones: keptDrafts.join(', ') })),
          milestones.length === 0
            ? h('p', { key: 'empty', className: 'rb-notice' }, t('milestones.empty'))
            : h('div', { key: 'milestones', style: { display: 'flex', flexDirection: 'column', gap: '8px' } }, milestones.map(milestone => h(MilestoneRow, {
                key: milestone.id, milestone, index, now, handlers, t,
                open: openMilestones[milestone.id] === true,
                disabled: busy,
                onToggle: (id) => setOpenMilestones(current => ({ ...current, [id]: current[id] !== true })),
                feedbackCount: counts === null ? undefined : Number(counts[milestone.id]?.pending ?? 0),
                inboxOpen: inboxes[milestone.id] !== undefined,
                onToggleInbox: (id) => updateInboxes((current) => {
                  const next = { ...current }
                  if (next[id] === undefined) next[id] = { nonce: 0, sourceTaskId: null }
                  else delete next[id]
                  return next
                }),
                inbox: inboxes[milestone.id] === undefined || projectId === null ? null : h(FeedbackInbox, {
                  key: `inbox:${projectId}:${milestone.id}`, projectId, milestone, milestones, index, t,
                  baseBranch: view.project?.baseBranch, roadmapPath: view.project?.roadmapPath,
                  capture: inboxes[milestone.id], onLinked: forceReload, onChanged: refreshCounts,
                  sessions: capabilities?.start === true, openSession: handlers.openSession,
                }),
              }))),
          h(RemovedTasks, { key: 'removed', tasks: view.removedTasks, now, disabled: busy, handlers, t }),
          h(ProjectTimeline, { key: 'timeline', index, milestones: milestoneChoices(view), t }),
      ]

      return h('div', { className: 'rb-root', 'data-roadmap-board': '' }, header, body)
    }

    /** The sidebar starts on its Session's project. Keep the older project-wide
     * tools accessible without replacing the default Kanban view. */
    function CompactRoadmap({ sessionId, openSession, onOpenFull, chat, t }) {
      const sessionStore = typeof sessionId === 'string' && sessionId !== '' ? storeFor(sessionId) : null
      const [picked, setPicked] = useState(null)
      const [tools, setTools] = useState(false)
      const [projects, setProjects] = useState([])
      const pickedStore = picked === null ? null : storeForProject(picked)
      // The Session store stays attached for the tab's lifetime, so picking
      // another project never resets it (and Claim here keeps its scope).
      const sessionState = useBoard(sessionStore)
      const pickedState = useBoard(pickedStore)
      const store = pickedStore ?? sessionStore
      const state = pickedStore === null ? sessionState : pickedState
      const toolsToggle = useRef(null)
      useEffect(() => {
        if (state.projectId === null) return undefined
        let cancelled = false
        loadProjects().then(list => { if (!cancelled) setProjects(list) }, () => {})
        return () => { cancelled = true }
      }, [state.projectId, state.view?.updatedAt])
      return h('div', { className: 'rb-kb-sidebar', 'data-roadmap-board': '' },
        h('div', { className: 'rb-kb-sidebar-tools' }, h('button', {
          type: 'button', className: 'rb-btn', ref: toolsToggle, 'aria-expanded': tools,
          onClick: () => { setTools(value => !value); toolsToggle.current?.focus() },
        }, t(tools ? 'kanban.backToBoard' : 'kanban.projectTools'))),
        tools ? h(RoadmapBoard, { sessionId, openSession, t, initialProjectId: picked, onProjectChange: setPicked })
          : h(KanbanBoard, { key: store?.key, store, projects, onSelectProject: setPicked,
              sessionStore, sessionId, openSession, onOpenFull, compact: true, chat, t }))
    }

