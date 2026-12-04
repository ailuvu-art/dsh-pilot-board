    const PILOT_MILESTONES_CSS = `
.rb-pilot-groups{flex:none;min-width:0;max-height:40vh;overflow:auto;padding:2px;margin-block-end:8px}
.rb-pilot-group{margin-block:6px;border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1)}
.rb-pilot-group summary{padding:8px;cursor:pointer;overflow-wrap:anywhere}
.rb-pilot-group summary span{margin-inline-start:8px}
.rb-pilot-group ul{list-style:none;margin:0;padding:0}
.rb-pilot-group .rb-pilot-group-row{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:8px;align-items:center;width:100%;height:auto;min-height:34px;padding:4px 8px;border-radius:0;white-space:nowrap;text-align:left}
.rb-pilot-group-title{overflow:hidden;text-overflow:ellipsis}
.rb-pilot-group summary:focus-visible,.rb-pilot-group-row:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:-2px}
`
