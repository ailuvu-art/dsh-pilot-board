    /* ── Done column milestone groups (M16) ─────────────────────────────── */
    const DONE_GROUPS_CSS = `
.rb-kb-done-groups{display:flex;flex-direction:column;gap:8px;padding:2px 8px 10px;overflow-y:auto;min-height:0}
.rb-kb-done-group{display:flex;flex-direction:column;gap:6px}
.rb-kb-done-head{display:flex;align-items:center;gap:6px;box-sizing:border-box;width:100%;min-height:30px;padding:5px 8px;border:1px solid var(--dsw-alias-border-l2);border-inline-start:4px solid var(--rb-mc,var(--dsw-alias-state-business-primary));border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);color:inherit;font:inherit;font-weight:600;text-align:left;cursor:pointer}
.rb-kb-done-head:hover{background:var(--dsw-alias-interactive-bg-hover)}
.rb-kb-done-head:focus-visible{outline:2px solid var(--dsw-alias-border-selected);outline-offset:1px}
.rb-kb-done-title{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:400}
.rb-kb-done-list{padding:0 0 0 6px;overflow:visible}
.rb-kb-done-match>.rb-kb-card{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 14%,var(--dsw-alias-bg-base));border-color:var(--dsw-alias-state-warn-primary);box-shadow:0 0 0 1px var(--dsw-alias-state-warn-primary)}
.rb-kb-compact .rb-kb-done-head{min-height:32px}
`
