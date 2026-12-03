    function PilotToolbar({ compact, pilotOpen, pilotStartOpen, pilotAttention, pilotButtonRef, showPilot, closePilot, onOpenFull, projectId, t }) {
      const name = pilotAttention ? pilotTriggerName(pilotAttention, t) : t('pilot.button')
      return h('div', { className: 'rb-pilot-trigger' },
        h('button', {
          type: 'button', ref: pilotButtonRef, className: 'rb-btn rb-btn-primary rb-kb-pilotbtn',
          'aria-label': name, title: name,
          'aria-expanded': compact ? undefined : pilotOpen, 'data-pilot-tool': '',
          'aria-controls': compact || !pilotOpen ? undefined : `pilot-panel-${projectId}`,
          onClick: () => compact ? onOpenFull(projectId, '') : pilotOpen ? closePilot() : showPilot(),
        }, h(Glyph, { name: 'flag', size: 14 }), t('pilot.button'),
          pilotAttention ? h('span', { className: 'rb-kb-badge', 'aria-hidden': 'true' }, String(pilotAttention)) : null),
        !compact ? h('button', {
          type: 'button', className: 'rb-btn rb-btn-primary rb-kb-pilotbtn rb-pilot-options', 'aria-label': t('pilot.options'),
          title: t('pilot.options'), 'aria-haspopup': 'dialog', 'aria-expanded': Boolean(pilotStartOpen),
          'aria-controls': pilotStartOpen ? 'pilot-start-dialog' : undefined,
          onClick: () => showPilot(null, true),
        }, h(Glyph, { name: 'chevronDown', size: 14 })) : null)
    }

    function PilotAttention({ pilots, onOpen, error = null, onRetry = null, t }) {
      if (pilots.length === 0 && error === null) return null
      return h('div', { 'aria-live': 'polite' }, h('section', { className: 'rb-pilot-attention' },
        h('h3', null, pilots.length === 0 ? t('pilot.attentionUnavailable') : pilotAttentionTitle(pilots.length, t)),
        pilots.map(pilot => {
          const gate = PILOT_GATE_STEPS.includes(pilot.phase)
          const action = pilot.phase === 'asking' ? t('pilot.attentionAnswer') : gate ? t('pilot.attentionOpen') : t('pilot.attentionOpenPilot')
          return h('div', { key: pilot.id, className: 'rb-pilot-attention-row' },
            h('code', null, pilot.milestoneId), h('strong', null, pilot.milestoneTitle),
            h('span', { className: 'rb-pilot-attention-why' }, `· ${pilotAttentionWhy(pilot, t)}`),
            h('button', { type: 'button', className: 'rb-btn rb-btn-link', 'aria-label': t('pilot.attentionAction', { action, id: pilot.milestoneId }), onClick: () => onOpen(pilot.id) },
              action))
        }),
        pilots.length === 0 && typeof onRetry === 'function'
          ? h('button', { type: 'button', className: 'rb-btn rb-btn-link', onClick: () => onRetry() }, t('retry'))
          : null))
    }

    /** What the pilot asks of the human, worded as in the mockup. */
    function pilotAttentionWhy(pilot, t) {
      if (pilot.phase === 'asking' && pilot.pendingQuestion?.question) {
        const question = String(pilot.pendingQuestion.question).replace(/\s+/g, ' ').trim()
        return t('pilot.attentionQuestion', { question: question.length > 80 ? `${question.slice(0, 79)}…` : question })
      }
      const revision = Array.isArray(pilot.revisions) ? pilot.revisions.at(-1)?.number : undefined
      if (pilot.phase === 'awaiting_approval' && Number.isInteger(revision)) return t('pilot.attentionPlan', { number: revision })
      if (pilot.phase === 'awaiting_review') return t('pilot.attentionReview')
      if (PILOT_GATE_STEPS.includes(pilot.phase)) return pilotStepLabel(pilot.phase, t)
      return pilot.phase === 'blocked' ? t('pilot.phase.blocked') : t('pilot.disarmedShort')
    }
