    function PilotToolbar({ compact, pilotOpen, pilotAttention, pilotButtonRef, showPilot, closePilot, onOpenFull, projectId, t }) {
      const name = pilotAttention ? t('pilot.toolbarAttention', { count: pilotAttention }) : t('pilot.button')
      return h('div', { className: 'rb-pilot-trigger' },
        h('button', {
          type: 'button', ref: pilotButtonRef, className: 'rb-btn rb-btn-primary rb-kb-pilotbtn',
          'aria-label': name, title: name,
          'aria-expanded': compact ? undefined : pilotOpen, 'data-pilot-tool': '',
          'aria-controls': compact ? undefined : `pilot-panel-${projectId}`,
          onClick: () => compact ? onOpenFull(projectId, '') : pilotOpen ? closePilot() : showPilot(),
        }, h(Glyph, { name: 'flag', size: 14 }), t('pilot.button'),
          pilotAttention ? h('span', { className: 'rb-kb-badge', 'aria-hidden': 'true' }, String(pilotAttention)) : null),
        !compact ? h('button', {
          type: 'button', className: 'rb-btn rb-btn-primary rb-kb-pilotbtn rb-pilot-options', 'aria-label': t('pilot.options'),
          title: t('pilot.options'), 'aria-haspopup': 'dialog', onClick: () => showPilot(null, true),
        }, h(Glyph, { name: 'chevronDown', size: 14 })) : null)
    }

    function PilotAttention({ pilots, onOpen, t }) {
      return h('div', { 'aria-live': 'polite' }, pilots.length ? h('section', { className: 'rb-pilot-attention' },
        h('h3', null, t('pilot.attentionTitle', { count: pilots.length })),
        pilots.map(pilot => h('div', { key: pilot.id, className: 'rb-pilot-attention-row' },
          h('code', null, pilot.milestoneId), h('strong', null, pilot.milestoneTitle),
          h('span', null, pilotStepLabel(pilot.phase, t)),
          h('button', { type: 'button', className: 'rb-btn rb-btn-link', onClick: () => onOpen(pilot.id) },
            t(pilot.phase === 'asking' ? 'pilot.attentionAnswer' : 'pilot.attentionOpen'))))) : null)
    }
