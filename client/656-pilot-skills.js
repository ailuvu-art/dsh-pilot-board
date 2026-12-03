    /* ── Superpowers in Roadmap settings ────────────────────────────── */

    function pilotSkillsStatusText(skills, t) {
      if (skills == null) return t('pilot.skills.loading')
      const count = skills.missing?.length ?? 0
      const total = skills.skills?.length ?? 0
      if (total > 0) return t('pilot.skills.count', { installed: total - count, total })
      return count ? t('pilot.skills.partial', { count }) : t('pilot.skills.installed')
    }

    function PilotSkillsSettings({ projectId, skills, configVersion, store = null, refresh, busy = false, loadError = null, onRetry = null, roundCap = null, t }) {
      const dialog = useRef(null)
      const lock = useRef(false)
      const [working, setWorking] = useState(false)
      const [error, setError] = useState(null)
      const disabled = busy || working
      const missing = skills?.missing ?? []
      const source = skills?.source ? t('pilot.skills.source', skills.source) : null
      const run = async call => {
        if (busy || lock.current) return
        lock.current = true
        setWorking(true)
        setError(null)
        try {
          await call()
          dialog.current?.close?.()
        } catch (failure) {
          setError(failure)
        } finally {
          refresh?.()
          if (store !== null) await reloadProject(store, projectId).catch(() => {})
          lock.current = false
          setWorking(false)
        }
      }
      const open = () => {
        if (busy || lock.current || dialog.current?.open) return
        setError(null)
        dialog.current?.querySelector?.('form')?.reset()
        dialog.current?.showModal()
      }
      const cancel = () => dialog.current?.close()
      const install = event => {
        event.preventDefault()
        if (!dialog.current?.open || missing.length === 0) return
        const scope = event.currentTarget.elements.scope.value
        if (scope !== 'user' && scope !== 'project') return
        return run(() => pilotRequests.installSkills(projectId, scope, configVersion))
      }
      return h('section', { className: 'rb-settings-skills', 'data-pilot-skills': projectId },
        h('div', { className: 'rb-row rb-wrap' },
          h('div', { className: 'rb-grow' },
            h('div', { className: 'rb-label' }, t('pilot.skills.title')),
            h('p', { className: 'rb-caption' }, pilotSkillsStatusText(skills, t))),
          skills == null ? null : missing.length === 0
            ? h('input', {
                type: 'checkbox', role: 'switch', className: 'rb-settings-skills-switch', 'aria-label': t('pilot.skills.enable'),
                checked: skills.enabled === true, disabled, 'data-pilot-skills-toggle': projectId,
                onChange: event => {
                  const enabled = event.target.checked
                  return run(() => pilotRequests.setSkills(projectId, enabled, configVersion))
                },
              })
            : h('button', { type: 'button', className: 'rb-btn', disabled, 'aria-haspopup': 'dialog',
                'data-pilot-skills-install-open': '', onClick: open }, t('pilot.skills.setup'))),
        source === null ? null : h('p', { className: 'rb-caption rb-mono rb-settings-skills-pin' }, source),
        skills?.installQueued ? h('p', { className: 'rb-notice', role: 'status' }, t('pilot.skills.projectQueued')) : null,
        h(ErrorLine, { error: error ?? loadError, t }),
        loadError !== null && typeof onRetry === 'function'
          ? h('button', { type: 'button', className: 'rb-btn', onClick: () => onRetry() }, t('retry'))
          : null,
        // Read-only, as in the mockup: a pilot's goal stops after this many automatic rounds.
        Number.isInteger(roundCap) ? h('div', { className: 'rb-row rb-settings-roundcap', 'data-pilot-round-cap': String(roundCap) },
          h('div', { className: 'rb-grow' },
            h('div', { className: 'rb-label' }, t('pilot.roundCap.title')),
            h('p', { className: 'rb-caption' }, t('pilot.roundCap.hint'))),
          h('code', { className: 'rb-mono' }, String(roundCap))) : null,
        h('dialog', {
          ref: dialog, id: 'pilot-skills-install', className: 'rb-settings-skills-dialog', 'aria-labelledby': 'pilot-skills-install-title',
          onBlur: event => event.stopPropagation(),
          onCancel: event => { event.preventDefault(); cancel() },
          onKeyDown: event => { event.stopPropagation() },
        }, h('form', { onSubmit: install },
          h('h4', { id: 'pilot-skills-install-title', className: 'rb-section-title' }, t('pilot.skills.confirmTitle')),
          h('p', { className: 'rb-caption' }, t('pilot.skills.confirmHint')),
          source === null ? null : h('p', { className: 'rb-settings-skills-source rb-mono' }, source),
          h('p', { className: 'rb-caption' }, t('pilot.skills.missing', { names: missing.join(', ') })),
          h('fieldset', { disabled }, ['user', 'project'].map(scope => h('label', { key: scope, className: 'rb-row' },
            h('input', { type: 'radio', name: 'scope', value: scope, defaultChecked: scope === 'user', autoFocus: scope === 'user' }),
            t(`pilot.skills.${scope}`)))),
          h(ErrorLine, { error, t }),
          h('div', { className: 'rb-row rb-settings-skills-actions' },
            h('button', { type: 'button', className: 'rb-btn', onClick: cancel,
              'data-pilot-skills-install-cancel': '' }, t('pilot.skills.cancel')),
            h('button', { type: 'submit', className: 'rb-btn rb-btn-primary', disabled: disabled || !missing.length,
              'data-pilot-skills-install-confirm': '' },
            t(missing.length === 1 ? 'pilot.skills.confirmOne' : 'pilot.skills.confirmMany', { count: missing.length }))))))
    }
