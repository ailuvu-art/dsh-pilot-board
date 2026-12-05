    const PILOT_MILESTONES_CSS = `
.rb-pilot-card{display:flex;flex-direction:column;border:1px solid var(--dsw-alias-border-l2);border-inline-start:4px solid var(--rb-swatch,var(--dsw-alias-state-business-primary));border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);overflow:hidden}
.rb-pilot-card-input,.rb-pilot-card-cleanup{border-color:var(--dsw-alias-state-warn-primary)}
.rb-pilot-card-blocked{border-color:var(--dsw-alias-state-error-primary)}
.rb-pilot-card-head{display:flex;flex-direction:column;gap:5px;width:100%;padding:8px 10px;border:0;background:none;color:inherit;font:inherit;text-align:left}
button.rb-pilot-card-head{cursor:pointer}
button.rb-pilot-card-head:hover{background:var(--dsw-alias-interactive-bg-hover)}
.rb-pilot-card-row{display:flex;align-items:center;gap:7px;min-width:0}
.rb-pilot-card-kind{font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:var(--dsw-alias-label-tertiary)}
.rb-pilot-card-chev{margin-inline-start:auto;color:var(--dsw-alias-label-tertiary)}
.rb-pilot-card-title{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rb-pilot-card-row .rb-pilot-step{display:inline-flex;align-items:center;gap:4px}
.rb-pilot-card-dot{width:6px;height:6px;border-radius:999px;flex:none;background:currentColor}
.rb-pilot-card-prov>span{background:repeating-linear-gradient(45deg,var(--dsw-alias-state-success-primary) 0 4px,transparent 4px 8px)}
.rb-pilot-card-status{display:flex;flex-direction:column;gap:6px;margin:0 10px 8px;padding:7px 9px;border:1px solid;border-radius:var(--dsw-radius-sm,6px)}
.rb-pilot-card-status strong{display:inline-flex;align-items:center;gap:6px}
.rb-pilot-card-status-input,.rb-pilot-card-status-cleanup{border-color:var(--dsw-alias-state-warn-primary)}
.rb-pilot-card-status-input strong,.rb-pilot-card-status-cleanup strong{color:var(--dsw-alias-state-warn-primary)}
.rb-pilot-card-status-blocked{border-color:var(--dsw-alias-state-error-primary)}
.rb-pilot-card-status-blocked strong{color:var(--dsw-alias-state-error-primary)}
.rb-pilot-card-status-stopped{border-color:var(--rb-pilot-stopped,var(--dsw-alias-state-done-primary))}
.rb-pilot-card-status-stopped strong{color:var(--rb-pilot-stopped,var(--dsw-alias-state-done-primary))}
.rb-pilot-card-why{margin:0;white-space:pre-line;overflow-wrap:anywhere;color:var(--dsw-alias-label-secondary)}
.rb-pilot-card-tasks{list-style:none;margin:0;padding:0 0 4px;border-top:1px solid var(--dsw-alias-border-l1)}
.rb-pilot-card .rb-pilot-card-taskrow{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:8px;align-items:center;width:100%;height:auto;min-height:32px;padding:4px 10px;border:0;border-radius:0;white-space:nowrap;text-align:left}
.rb-pilot-card-tasktitle{overflow:hidden;text-overflow:ellipsis}
.rb-pilot-card-match{background:var(--dsw-alias-state-warn-secondary)}
.rb-pilot-card-foot{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:7px 10px;border-top:1px solid var(--dsw-alias-border-l1)}
.rb-pilot-card-branch{margin-inline-start:auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rb-pilot-card-head:focus-visible,.rb-pilot-card-taskrow:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:-2px}
`
