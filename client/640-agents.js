    /* ── project agents (spec 2026-11-28-agent-directory §3; M12.4 stored definitions) ── */

    const agentsPath = (projectId, suffix = '') => `/projects/${encodeURIComponent(projectId)}/agents${suffix}`

    /** GET /projects/:id/agents: `{ version, agents, invalid, syncStatus }`. */
    async function loadAgents(projectId) {
      const payload = await request(agentsPath(projectId))
      return {
        version: Number.isInteger(payload?.version) ? payload.version : 0,
        agents: Array.isArray(payload?.agents) ? payload.agents : [],
        invalid: Array.isArray(payload?.invalid) ? payload.invalid : [],
        syncStatus: typeof payload?.syncStatus === 'string' ? payload.syncStatus : null,
      }
    }

    /** POST a new agent or PUT an edit at the directory version the human read; answers the saved agent. */
    async function saveAgent(projectId, draft, baseVersion) {
      const payload = draft.isNew === true
        ? await request(agentsPath(projectId), { method: 'POST', body: { name: draft.name, description: draft.description, body: draft.body, baseVersion } })
        : await request(agentsPath(projectId, `/${encodeURIComponent(draft.name)}`), { method: 'PUT', body: { description: draft.description, body: draft.body, baseVersion } })
      return payload?.agent ?? null
    }

    /** POST /projects/:id/agents/:name/remove at the directory version the human saw. */
    function removeAgentRequest(projectId, name, baseVersion) {
      return request(agentsPath(projectId, `/${encodeURIComponent(name)}/remove`), { method: 'POST', body: { baseVersion } })
    }

    /** POST /projects/:id/agents/import (`{ baseVersion, mode }`) or /export (`{ force }`). */
    function syncAgentsRequest(projectId, action, body) {
      return request(agentsPath(projectId, `/${action}`), { method: 'POST', body })
    }

    /** GET /projects/:id/models: the live DSH catalog. */
    async function loadModels(projectId) {
      const payload = await request(`/projects/${encodeURIComponent(projectId)}/models`)
      return payload?.models ?? null
    }

    /** PUT /projects/:id/agents/:name/model. */
    async function setAgentModel(projectId, name, selection) {
      const payload = await request(agentsPath(projectId, `/${encodeURIComponent(name)}/model`), { method: 'PUT', body: { selection } })
      return payload?.agent ?? null
    }

    const routeLabel = route => `${route.provider}/${route.model}${route.reasoningEffort === undefined ? '' : ` · ${route.reasoningEffort}`}`

    /** A selection as a <select> value: '' (none), 'default', or a JSON route. */
    function selectionValue(selection) {
      if (selection === null || selection === undefined) return ''
      if (selection.kind === 'default') return 'default'
      return `route:${JSON.stringify([selection.provider, selection.model, selection.reasoningEffort ?? null])}`
    }

    /** The inverse of {@link selectionValue}. */
    function selectionFromValue(value) {
      if (value === '') return null
      if (value === 'default') return { kind: 'default' }
      const [provider, model, effort] = JSON.parse(value.slice('route:'.length))
      return { kind: 'route', provider, model, ...(effort === null ? {} : { reasoningEffort: effort }) }
    }

    /** Dropdown options; a current route missing from the catalog stays visible as "not available". */
    function modelOptions(models, current, t) {
      const fallback = models?.default ?? null
      const options = [
        { value: 'default', label: fallback === null ? t('agents.model.defaultMissing') : t('agents.model.default', { model: routeLabel(fallback) }) },
      ]
      if (current == null) options.unshift({ value: '', label: t('agents.model.none'), disabled: true })
      for (const choice of Array.isArray(models?.choices) ? models.choices : []) {
        const efforts = Array.isArray(choice.efforts) && choice.efforts.length > 0 ? choice.efforts : [null]
        for (const effort of efforts) {
          const selection = { kind: 'route', provider: choice.provider, model: choice.model, ...(effort === null ? {} : { reasoningEffort: effort.id }) }
          options.push({ value: selectionValue(selection), label: `${choice.providerName} · ${choice.modelName}${effort === null ? '' : ` · ${effort.name}`}` })
        }
      }
      const value = selectionValue(current)
      if (value !== '' && value !== 'default' && !options.some(option => option.value === value)) {
        options.push({ value, label: t('agents.model.unlisted', { model: routeLabel(current) }), disabled: true })
      }
      return options
    }

    /** The model of one agent. */
    function AgentModelSelect({ agent, models, busy, t, onChange }) {
      const options = modelOptions(models, agent.model, t)
      const disabled = busy === true || models == null
      return h('label', { className: 'rb-label rb-agent-model-field' }, t('agents.model.label', { name: String(agent.name) }),
        h('select', {
          className: 'rb-select', value: selectionValue(agent.model), disabled,
          onChange: (event) => {
            const value = String(event.target.value ?? '')
            if (!disabled && options.some(option => option.value === value && !option.disabled)) onChange(selectionFromValue(value))
          },
        }, options.map(option => h('option', { key: option.value, value: option.value, disabled: option.disabled }, option.label))))
    }

    /** GET /projects/:id/agent-links: what the link action would do. */
    async function loadLinks(projectId) {
      const payload = await request(`/projects/${encodeURIComponent(projectId)}/agent-links`)
      return { links: Array.isArray(payload?.links) ? payload.links : [], warning: null }
    }

    /** POST /projects/:id/agent-links: create the missing links. */
    async function applyLinksRequest(projectId) {
      const payload = await request(`/projects/${encodeURIComponent(projectId)}/agent-links`, { method: 'POST', body: {} })
      return { links: Array.isArray(payload?.links) ? payload.links : [], warning: typeof payload?.warning === 'string' ? payload.warning : null }
    }

    const LINK_STATES = ['missing', 'linked', 'conflict']

    /** Preview, then create, the links that let Codex and Claude Code read `.agent/`. */
    function AgentLinks({ projectId, t, initial }) {
      const [links, setLinks] = useState(() => initial ?? null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const [warning, setWarning] = useState(null)
      const act = (work) => {
        setBusy(true)
        setError(null)
        setWarning(null)
        return Promise.resolve().then(work).then((value) => {
          setBusy(false)
          setLinks(value.links)
          setWarning(value.warning)
        }, (failure) => {
          setBusy(false)
          setError(failure)
          if (Array.isArray(failure?.details?.links)) setLinks(failure.details.links)
        })
      }
      const list = Array.isArray(links) ? links : []
      const canApply = list.some(link => link.state === 'missing') && !list.some(link => link.state === 'conflict')
      return h('div', { className: 'rb-agent-links' },
        h('div', { className: 'rb-row rb-wrap' },
          h('h4', { className: 'rb-section-title' }, t('agents.links.title')),
          h('span', { className: 'rb-grow' }),
          h('button', { type: 'button', className: 'rb-btn', disabled: busy, onClick: () => act(() => loadLinks(projectId)) }, t('agents.links.preview')),
          links === null ? null : h('button', { type: 'button', className: 'rb-btn rb-btn-primary', disabled: busy || !canApply, onClick: () => act(() => applyLinksRequest(projectId)) }, t('agents.links.apply'))),
        h(AgentError, { error, t }),
        warning === null ? null : h('p', { className: 'rb-notice', role: 'status' }, warning),
        links === null ? null : h('ul', { className: 'rb-agent-dir' }, list.map(link => {
          const state = LINK_STATES.includes(link.state) ? link.state : 'conflict'
          return h('li', { key: link.path, className: 'rb-row rb-wrap' },
            h('span', { className: 'rb-mono' }, `${link.path} → ${link.target}`),
            h('span', { className: `rb-agent-status rb-agent-link-${state}` }, t(`agents.links.state.${state}`, { detail: String(link.detail ?? '') })))
        })))
    }

    const AGENT_STATUSES = ['ready', 'not-assigned', 'model-unavailable', 'invalid']

    /** A failure from the agents API: the copy for its code, then the Host's reason. */
    function AgentError({ error, t }) {
      if (error === null || error === undefined) return null
      const code = errorCode(error)
      const key = `error.${code}`
      const copy = hasCopy(t, key) ? t(key) : t('error.unknown', { code })
      const message = String(error.message ?? '')
      return h('p', { className: 'rb-notice rb-notice-error', role: 'alert' }, message === '' ? copy : `${copy} ${message}`)
    }

    /** New or edit form; the name is fixed once the agent exists. */
    function AgentForm({ draft, busy, t, onCancel, onSave }) {
      const [name, setName] = useState(() => draft.name)
      const [description, setDescription] = useState(() => draft.description)
      const [body, setBody] = useState(() => draft.body)
      const isNew = draft.isNew === true
      const title = isNew ? t('agents.form.newTitle') : t('agents.form.editTitle', { name: draft.name })
      const submit = (event) => {
        event?.preventDefault?.()
        onSave({ name: name.trim(), description, body, isNew, version: draft.version })
      }
      return h('form', { className: 'rb-card rb-agent-form', onSubmit: submit, 'aria-label': title },
        h('h4', { className: 'rb-section-title' }, title),
        h('label', { className: 'rb-label' }, t('agents.form.name'),
          h('input', {
            className: 'rb-input rb-mono', name: 'name', value: name, disabled: busy === true || !isNew,
            autoComplete: 'off', spellCheck: false, maxLength: 64,
            onChange: (event) => setName(String(event.target.value ?? '')),
          })),
        h('label', { className: 'rb-label' }, t('agents.form.description'),
          h('input', {
            className: 'rb-input', name: 'description', value: description, disabled: busy === true, maxLength: 1024,
            onChange: (event) => setDescription(String(event.target.value ?? '')),
          })),
        h('label', { className: 'rb-label' }, t('agents.form.body'),
          h('textarea', {
            className: 'rb-input', name: 'body', rows: 8, value: body, disabled: busy === true,
            onChange: (event) => setBody(String(event.target.value ?? '')),
          })),
        h('div', { className: 'rb-row' },
          h('span', { className: 'rb-grow' }),
          h('button', { type: 'button', className: 'rb-btn', disabled: busy === true, onClick: onCancel }, t('agents.form.cancel')),
          h('button', { type: 'submit', className: 'rb-btn rb-btn-primary', disabled: busy === true }, t('agents.form.save'))))
    }

    /** One agent: name, status, purpose (or why the file is invalid), actions and model control. */
    function AgentDirRow({ agent, t, busy, confirming, onEdit, onAskRemove, onCancelRemove, onRemove, modelControl = null }) {
      const status = AGENT_STATUSES.includes(agent.status) ? agent.status : 'invalid'
      // An invalid file is not a stored agent: fix it on disk, then import it.
      const locked = busy === true || status === 'invalid'
      return h('li', { className: 'rb-agent-dir-row' },
        h('div', { className: 'rb-row rb-wrap' },
          h('span', { className: 'rb-mono' }, String(agent.name)),
          h('span', { className: `rb-agent-status rb-agent-status-${status}` }, t(`agents.status.${status}`)),
          h('span', { className: 'rb-grow' }),
          h('button', { type: 'button', className: 'rb-btn', disabled: locked, onClick: onEdit }, t('agents.edit')),
          confirming
            ? [
                h('button', { key: 'yes', type: 'button', className: 'rb-btn rb-btn-danger', disabled: busy === true, onClick: onRemove }, t('agents.removeConfirm')),
                h('button', { key: 'no', type: 'button', className: 'rb-btn', disabled: busy === true, onClick: onCancelRemove }, t('agents.removeCancel')),
              ]
            : h('button', { type: 'button', className: 'rb-btn', disabled: locked, onClick: onAskRemove }, t('agents.remove'))),
        agent.error === null || agent.error === undefined
          ? h('p', { className: 'rb-caption' }, String(agent.description))
          : h('p', { className: 'rb-notice rb-notice-error' }, t('agents.invalid', { reason: String(agent.error) })),
        typeof agent.reason === 'string' && agent.reason !== '' ? h('p', { className: 'rb-caption' }, t('agents.reason', { reason: agent.reason })) : null,
        modelControl)
    }

    const NEW_DRAFT = Object.freeze({ name: '', description: '', body: '', isNew: true })

    /**
     * Explicit sync with `.agent/agents` (M12.4): status, Import (merge) and
     * Export; an export refused for outside edits offers Overwrite.
     */
    function AgentSync({ syncStatus, busy, notice, conflict, t, onImport, onExport }) {
      const status = ['synced', 'unsynced', 'no-worktree'].includes(syncStatus) ? syncStatus : null
      const noTree = status === 'no-worktree'
      return h('div', { className: 'rb-agent-sync' },
        h('div', { className: 'rb-row rb-wrap' },
          h('h4', { className: 'rb-section-title' }, t('agents.sync.title')),
          h('span', { className: 'rb-grow' }),
          h('button', { type: 'button', className: 'rb-btn', disabled: busy === true || noTree, onClick: onImport }, t('agents.sync.import')),
          h('button', { type: 'button', className: 'rb-btn', disabled: busy === true || noTree, onClick: () => onExport(false) }, t('agents.sync.export'))),
        status === null ? null : h('p', { className: 'rb-caption', 'data-sync-status': status }, t(`agents.sync.${status}`)),
        notice === null ? null : h('p', { className: 'rb-notice', role: 'status' }, notice),
        conflict === null ? null : h('div', { className: 'rb-row rb-wrap', role: 'alert' },
          h('p', { className: 'rb-notice rb-notice-error' }, t('agents.sync.conflict', { files: conflict.join(', ') })),
          h('button', { type: 'button', className: 'rb-btn rb-btn-danger', disabled: busy === true, onClick: () => onExport(true) }, t('agents.sync.force'))))
    }

    /**
     * The project-level agents section. Collapsed by default; opening it loads
     * the agents and live models, and it re-reads them whenever the board's
     * `agentsRevision` moves (another tab or the Master changed them, M12.4).
     * `initial` seeds state (tests and snapshots).
     * @param {{ projectId: string|null, t: Function, agentsRevision?: number, initial?: { open?: boolean, agents?: any[], version?: number, syncStatus?: string, models?: any, draft?: any } }} props
     */
    function AgentsPanel({ projectId, t, initial, embedded = false, onDraftChange, agentsRevision }) {
      const [open, setOpen] = useState(() => embedded || initial?.open === true)
      const [agents, setAgents] = useState(() => initial?.agents ?? null)
      // The stored directory version every write sends as baseVersion (0 before the first write).
      const [version, setVersion] = useState(() => initial?.version ?? 0)
      const [syncStatus, setSyncStatus] = useState(() => initial?.syncStatus ?? null)
      const [syncNotice, setSyncNotice] = useState(null)
      const [fileConflict, setFileConflict] = useState(null)
      const [models, setModels] = useState(() => initial?.models ?? null)
      const [modelsLoading, setModelsLoading] = useState(false)
      const [modelSaving, setModelSaving] = useState(false)
      const [modelsError, setModelsError] = useState(null)
      const [draft, setDraft] = useState(() => initial?.draft ?? null)
      const [confirming, setConfirming] = useState(null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)

      const refreshGeneration = useRef(0)
      // The modal host must not discard an unsaved form (main board, Escape or ✕).
      useEffect(() => {
        if (typeof onDraftChange === 'function') onDraftChange(draft !== null)
      }, [draft, onDraftChange])

      const refresh = useCallback(() => {
        if (typeof projectId !== 'string' || projectId === '') return Promise.resolve()
        const generation = ++refreshGeneration.current
        const latest = handler => value => {
          if (refreshGeneration.current === generation) handler(value)
        }
        setModelsLoading(true)
        setModelsError(null)
        return Promise.all([
          loadAgents(projectId).then(latest((directory) => {
            setAgents(directory.agents)
            setVersion(directory.version)
            setSyncStatus(directory.syncStatus)
          }), latest(failure => {
            setError(failure)
            setAgents(previous => previous ?? [])
          })),
          loadModels(projectId).then(latest(catalog => {
            setModels(catalog)
            setModelsLoading(false)
          }), latest(failure => {
            setModelsLoading(false)
            setModels(null)
            setModelsError(failure)
          })),
        ])
      }, [projectId])
      useEffect(() => {
        if (open) void refresh()
      }, [open, refresh])
      // A change made elsewhere (another tab, the Master, a sync) moves agentsRevision on the stream.
      const seenRevision = useRef(agentsRevision)
      useEffect(() => {
        if (seenRevision.current === agentsRevision) return
        seenRevision.current = agentsRevision
        if (open) void refresh()
      }, [agentsRevision, open, refresh])

      /** One request at a time; a stale save reloads the form with the stored agent as it is now. */
      const run = (work, after) => {
        setBusy(true)
        setError(null)
        return Promise.resolve().then(work).then(after).then(
          (value) => {
            setBusy(false)
            return value
          },
          (failure) => {
            setBusy(false)
            setError(failure)
            const latest = Array.isArray(failure?.details?.agents) ? failure.details.agents : null
            if (failure?.code === 'agent-conflict' && latest !== null) {
              setAgents(latest)
              if (Number.isInteger(failure.details.version)) setVersion(failure.details.version)
              const current = draft !== null && draft.isNew !== true ? latest.find(agent => agent.name === draft.name) : undefined
              if (current !== undefined) setDraft({ name: current.name, description: current.description, body: current.body, isNew: false, version: failure.details.version })
              // A new agent keeps its text; it now sees the current agents, so a retry is checked against them.
              else if (draft !== null && draft.isNew === true && Number.isInteger(failure.details.version)) setDraft({ ...draft, version: failure.details.version })
            }
            // The list is stale: show the agents as they are now, so a retry uses the current version.
            if (failure?.code === 'agent-conflict' || failure?.code === 'agent-not-found') {
              setConfirming(null)
              void refresh()
            }
            throw failure
          },
        )
      }
      // Edits, creates and removes send the version their form or confirmation was opened at, never the
      // latest one a stream refresh loaded: a change made meanwhile elsewhere must answer 409, not be overwritten.
      const save = (next) => run(() => saveAgent(projectId, next, Number.isInteger(next.version) ? next.version : version)).then(() => {
        setDraft(null)
        return refresh()
      }).catch(() => {})
      const remove = (agent) => run(() => removeAgentRequest(projectId, agent.name, confirming?.name === agent.name ? confirming.version : version)).then((answer) => {
        setConfirming(null)
        setSyncNotice(typeof answer?.warning === 'string' ? answer.warning : null)
        return refresh()
      }).catch(() => {})
      const importFiles = () => {
        setSyncNotice(null)
        setFileConflict(null)
        return run(() => syncAgentsRequest(projectId, 'import', { baseVersion: version, mode: 'merge' })).then((answer) => {
          const counts = answer?.counts ?? {}
          setSyncNotice(t('agents.sync.imported', { added: counts.added ?? 0, updated: counts.updated ?? 0, kept: counts.kept ?? 0 }) + (answer?.warning ? ` ${answer.warning}` : ''))
          return refresh()
        }).catch(() => {})
      }
      const exportFiles = (force) => {
        setSyncNotice(null)
        setFileConflict(null)
        return run(() => syncAgentsRequest(projectId, 'export', force ? { force: true } : {})).then((answer) => {
          const count = Array.isArray(answer?.written) ? answer.written.length : 0
          setSyncNotice(t('agents.sync.exported', { count }) + (answer?.warning ? ` ${answer.warning}` : ''))
          return refresh()
        }).catch((failure) => {
          if (failure?.code === 'agent-file-conflict' && Array.isArray(failure?.details?.files)) setFileConflict(failure.details.files.map(file => String(file.path ?? file.name)))
        })
      }

      const changeModel = (agent, selection) => {
        setModelSaving(true)
        return run(() => setAgentModel(projectId, agent.name, selection), refresh).catch(failure => {
          // The route may have retired after the catalog loaded. Keep the error and refresh.
          if (failure?.code === 'model-unavailable') return refresh()
        }).finally(() => setModelSaving(false))
      }

      const list = Array.isArray(agents) ? agents : []
      const rows = list.map(agent => h(AgentDirRow, {
        key: agent.name, agent, t, busy, confirming: confirming?.name === agent.name,
        onEdit: () => setDraft({ name: agent.name, description: agent.description, body: agent.body, isNew: false, version }),
        onAskRemove: () => setConfirming({ name: agent.name, version }),
        onCancelRemove: () => setConfirming(null),
        onRemove: () => remove(agent),
        modelControl: agent.error == null
          ? h(AgentModelSelect, { agent, models, busy: busy || modelSaving, t, onChange: selection => changeModel(agent, selection) })
          : null,
      }))
      return h('section', { className: 'rb-card rb-agents', 'aria-label': t('agents.title') },
        h('div', { className: 'rb-row' },
          embedded ? null : h('button', { type: 'button', className: 'rb-btn rb-btn-link', 'aria-expanded': open, onClick: () => setOpen(value => !value) },
            h('h3', { className: 'rb-section-title' }, t('agents.title'))),
          agents === null ? null : h('span', { className: 'rb-caption' }, t('agents.count', { count: list.length })),
          h('span', { className: 'rb-grow' }),
          open ? h('button', { type: 'button', className: 'rb-btn', disabled: busy || draft !== null, onClick: () => setDraft({ ...NEW_DRAFT, version }) }, t('agents.new')) : null),
        open ? h('p', { className: 'rb-caption' }, t('agents.hint')) : null,
        h('div', { className: 'rb-caption', role: 'status', 'aria-atomic': 'true' },
          !open ? '' : modelSaving ? t('agents.model.saving') : modelsLoading ? t('agents.model.loading') : ''),
        open ? h(AgentError, { error, t }) : null,
        open ? h(AgentError, { error: modelsError, t }) : null,
        open && draft !== null
          ? h(AgentForm, { key: draft.isNew === true ? 'new' : `${draft.name}@${draft.version ?? ''}`, draft, busy, t, onCancel: () => { setDraft(null); setError(null) }, onSave: save })
          : null,
        !open ? null
          : agents === null ? h('p', { className: 'rb-notice', role: 'status' }, t('agents.loading'))
            : [
                h('ul', { key: 'dir', className: 'rb-agent-dir', 'aria-label': t('agents.title') },
                  h(MasterModelRow, { key: 'master', projectId, models, t }), rows),
                list.length === 0 ? h('p', { key: 'empty', className: 'rb-notice' }, t('agents.empty')) : null,
              ],
        open ? h(AgentSync, { key: `sync:${projectId}`, syncStatus, busy, notice: syncNotice, conflict: fileConflict, t, onImport: importFiles, onExport: exportFiles }) : null,
        open ? h(AgentLinks, { key: `links:${projectId}`, projectId, t }) : null)
    }
