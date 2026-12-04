    function PilotCopyFact({ value, label, t }) {
      const [status, setStatus] = useState(null)
      const text = String(value ?? '')
      const copy = async () => {
        try {
          await globalThis.navigator.clipboard.writeText(text)
          setStatus({ text, key: 'pilot.copied' })
        } catch {
          setStatus({ text, key: 'pilot.copyFailed' })
        }
      }
      return h('div', { className: 'rb-pilot-fact' },
        h('span', { className: 'rb-pilot-trunc', title: text }, text),
        text === '' ? null : h('button', { type: 'button', className: 'rb-btn rb-btn-ghost', 'aria-label': t('pilot.copyFact', { label: String(label).toLowerCase() }), onClick: copy }, t('pilot.copy')),
        h('span', { className: 'rb-caption', role: 'status' }, status?.text === text ? t(status.key) : ''))
    }

    function pilotFooter(actions, footer) {
      return footer != null && typeof createPortal === 'function' ? createPortal(actions, footer) : actions
    }

    /** The roster the pilot may delegate to: "none configured", "N ready", or unknown. */
    function PilotAgentsLine({ roster, onOpenSettings, t }) {
      const ready = Number.isInteger(roster?.ready) ? roster.ready : null
      const text = ready === null ? t('pilot.agents') : ready === 0 ? t('pilot.agentsNone') : t('pilot.agentsReady', { count: ready })
      return h('div', { className: 'rb-pilot-agents', 'data-pilot-agents': ready === null ? '' : String(ready) },
        ready === null ? null : h('span', { className: `rb-pilot-dot rb-pilot-dot-${ready === 0 ? 'warn' : 'ok'}`, 'aria-hidden': 'true' }),
        h('span', null, text),
        typeof onOpenSettings === 'function' ? h('button', {
          type: 'button', className: 'rb-btn rb-btn-link', 'aria-label': t('kanban.settings'), onClick: onOpenSettings,
        }, t('pilot.skills.settings')) : null)
    }
