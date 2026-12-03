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
