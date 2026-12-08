    /* ── styles (theme tokens only, one <style> id) ───────────────────────── */

    const STYLE_ID = 'dsh-roadmap-board-style'
    const CSS = `
.rb-root{box-sizing:border-box;display:flex;flex-direction:column;flex:1 1 auto;min-height:0;overflow-y:auto;gap:10px;padding:12px;font-size:12px;line-height:1.45;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}
.rb-muted{color:var(--dsw-alias-label-secondary)}
.rb-caption{color:var(--dsw-alias-label-tertiary)}
.rb-grow{flex:1 1 auto;min-width:0}
.rb-row{display:flex;align-items:center;gap:6px;min-width:0}
.rb-wrap{flex-wrap:wrap;row-gap:4px}
.rb-start{margin-top:6px;gap:8px}
.rb-attention,.rb-attention-item{display:flex;flex-direction:column;gap:6px;align-items:stretch}
.rb-attention-item{border-top:1px solid var(--dsw-alias-border-l1);padding-top:6px}
.rb-attention-item .rb-btn{align-self:flex-start}
.rb-attention-text{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
.rb-attention-text:empty{margin:0}
.rb-card{border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-1);padding:10px}
.rb-section-title{margin:0;font-size:11px;font-weight:600;letter-spacing:.05em;text-transform:uppercase;color:var(--dsw-alias-label-secondary)}
.rb-title{margin:0;font-size:14px;font-weight:600;line-height:1.3}
.rb-mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px}
.rb-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:24px;padding:0 8px;border-radius:var(--dsw-radius-sm);border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary);cursor:pointer;font:inherit;font-size:12px;white-space:nowrap}
.rb-btn:hover:not(:disabled):not([aria-disabled=true]){background:var(--dsw-alias-interactive-bg-hover)}
.rb-btn:disabled{cursor:not-allowed;opacity:.45}
.rb-btn:focus-visible{outline:2px solid var(--dsw-alias-border-selected);outline-offset:1px}
.rb-btn-primary{background:var(--dsw-alias-button-primary-fill);border-color:transparent;color:var(--dsw-alias-label-primary-foreground);padding:0 10px}
.rb-btn-primary:hover:not(:disabled):not([aria-disabled=true]){background:var(--dsw-alias-button-primary-hover)}
.rb-btn-link{height:auto;padding:0;border:0;background:transparent;color:var(--dsw-alias-link);max-width:100%;overflow:hidden;text-overflow:ellipsis;justify-content:flex-start}
.rb-btn-link:hover:not(:disabled):not([aria-disabled=true]){background:transparent;text-decoration:underline}
.rb-btn-icon{width:24px;padding:0}
.rb-input{box-sizing:border-box;width:100%;min-height:26px;border-radius:var(--dsw-radius-sm);border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);padding:4px 8px;font:inherit;font-size:12px}
.rb-input:focus{outline:none;border-color:var(--dsw-alias-border-l2)}
textarea.rb-input{min-height:54px;resize:vertical}
.rb-select{box-sizing:border-box;max-width:100%;height:24px;border-radius:var(--dsw-radius-sm);border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;padding:0 4px}
.rb-label{display:flex;flex-direction:column;gap:3px;font-size:11px;color:var(--dsw-alias-label-secondary);min-width:0}
.rb-bar{position:relative;display:inline-block;height:4px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);overflow:hidden;flex:1 1 48px;min-width:40px;vertical-align:middle}
.rb-bar-sm{height:3px}
.rb-bar-fill{position:absolute;inset:0 auto 0 0;border-radius:999px;background:var(--dsw-alias-state-success-primary)}
.rb-bar-in_progress .rb-bar-fill{background:var(--dsw-alias-state-business-primary)}
.rb-bar-review .rb-bar-fill{background:var(--dsw-alias-state-warn-primary)}
.rb-bar-blocked .rb-bar-fill{background:var(--dsw-alias-state-error-primary)}
.rb-badge{display:inline-flex;align-items:center;gap:4px;height:18px;padding:0 6px;border-radius:999px;border:1px solid currentColor;background:var(--dsw-alias-bg-base);font-size:10px;font-weight:600;letter-spacing:.03em;text-transform:uppercase;white-space:nowrap;flex:none}
.rb-st-todo{color:var(--dsw-alias-label-secondary)}
.rb-st-in_progress{color:var(--dsw-alias-state-business-primary)}
.rb-st-review{color:var(--dsw-alias-state-warn-primary)}
.rb-st-blocked{color:var(--dsw-alias-state-error-primary)}
.rb-st-done{color:var(--dsw-alias-state-success-primary)}
.rb-st-dropped{color:var(--dsw-alias-label-tertiary)}
.rb-dropped{margin:8px 12px;flex:none}.rb-dropped-list{margin:6px 0 0;padding-left:18px;max-height:200px;overflow:auto}.rb-dropped-open .rb-kb-glyph{transform:rotate(90deg)}.rb-kb-flag-dropped{color:var(--dsw-alias-state-warn-primary)}
.rb-dot{display:inline-block;width:6px;height:6px;border-radius:999px;flex:none;background:currentColor}
.rb-chip{display:inline-flex;align-items:center;gap:3px;height:18px;padding:0 6px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-tertiary);font-size:10px;white-space:nowrap;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.rb-chip-done{color:var(--dsw-alias-state-success-primary);border-color:var(--dsw-alias-state-success-secondary)}
.rb-task{border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-base);padding:8px 9px}
.rb-task-review{border-color:var(--dsw-alias-state-warn-secondary)}
.rb-task-head{display:flex;align-items:flex-start;gap:6px}
.rb-task-title{font-weight:600;min-width:0}
.rb-task-meta{display:flex;flex-wrap:wrap;gap:2px 10px;margin-top:3px;font-size:11px;color:var(--dsw-alias-label-secondary)}
.rb-desc{display:flex;flex-direction:column;align-items:flex-start;gap:2px;margin-top:4px}
.rb-review{margin-top:8px;padding:7px 8px;border-radius:var(--dsw-radius-sm);border:1px solid var(--dsw-alias-state-warn-secondary);background:var(--dsw-alias-bg-layer-1);display:flex;flex-direction:column;gap:6px}
.rb-pre{margin:0;max-height:200px;overflow:auto;white-space:pre-wrap;font:inherit;font-size:12px}
.rb-actions{position:relative;flex:none}
.rb-menu{position:absolute;right:0;top:26px;z-index:5;min-width:140px;padding:4px;border-radius:var(--dsw-radius-md);border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-overlay);box-shadow:0 8px 24px var(--dsw-alias-bg-mask-1);display:flex;flex-direction:column}
.rb-menu-item{display:flex;align-items:center;box-sizing:border-box;width:100%;height:26px;padding:0 8px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;text-align:left;cursor:pointer;white-space:nowrap}
.rb-menu-item:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.rb-menu-item:disabled{color:var(--dsw-alias-label-tertiary);cursor:not-allowed}
.rb-menu-item-danger{color:var(--dsw-alias-state-error-primary)}
.rb-menu-item-danger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger)}
.rb-quick{position:relative;display:inline-flex}
.rb-kb-pop.rb-quick-pop{right:0;top:28px;min-width:200px;padding:6px}
.rb-quick-hint{margin:2px 4px 4px;font-size:11px;line-height:1.4;white-space:normal;max-width:220px}
.rb-menu .rb-confirm{display:flex;flex-direction:column;gap:6px;padding:4px;width:220px;white-space:normal}
.rb-menu .rb-confirm .rb-caption{margin:0;font-size:11px;line-height:1.4}
.rb-errors{border:1px solid var(--dsw-alias-state-error-primary);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);padding:8px 10px}
.rb-error-list{margin:4px 0 0;padding-left:16px;display:flex;flex-direction:column;gap:2px}
.rb-error-code{color:var(--dsw-alias-state-error-primary);font-weight:600}
.rb-notice{margin:0;padding:6px 8px;border-radius:var(--dsw-radius-sm);border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary)}
.rb-notice-error{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}
.rb-agents{display:flex;flex-direction:column;gap:6px}
.rb-agent-dir{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
.rb-agent-dir-row{display:flex;flex-direction:column;gap:2px;padding:6px 0;border-top:1px solid var(--dsw-alias-border-l1)}
.rb-agent-form{display:flex;flex-direction:column;gap:6px}
.rb-agent-status{font-size:11px;color:var(--dsw-alias-label-secondary)}
.rb-agent-status-ready{color:var(--dsw-alias-state-success-primary)}
.rb-agent-model-field{align-self:flex-start;max-width:100%}
.rb-agent-status-not-assigned,.rb-agent-status-model-unavailable{color:var(--dsw-alias-state-warn-primary)}
.rb-agent-status-invalid,.rb-agent-link-conflict{color:var(--dsw-alias-state-error-primary)}
.rb-agent-link-linked{color:var(--dsw-alias-state-success-primary)}
.rb-btn-danger{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}
.rb-btn-danger:hover{background:var(--dsw-alias-interactive-bg-hover-danger)}
.rb-integrate{margin-top:6px;padding:6px 8px;border-radius:var(--dsw-radius-sm);border:1px solid var(--dsw-alias-border-l1)}
.rb-integrate-head{margin:0;font-weight:600}
.rb-integrate-merged .rb-integrate-head{color:var(--dsw-alias-state-success-primary)}
.rb-integrate-conflict .rb-integrate-head,.rb-integrate-check-failed .rb-integrate-head{color:var(--dsw-alias-state-error-primary)}
.rb-integrate-blocked .rb-integrate-head{color:var(--dsw-alias-state-warn-primary)}
.rb-integrate-detail{max-height:180px;overflow:auto}
.rb-integrate-steps{margin:4px 0;padding-left:18px}
.rb-notice-ok{border-color:var(--dsw-alias-state-success-secondary);color:var(--dsw-alias-label-primary)}
.rb-timeline{list-style:none;margin:6px 0 0;padding:0;display:flex;flex-direction:column;gap:2px;max-height:320px;overflow:auto}
.rb-timeline-row{display:grid;grid-template-columns:auto auto 1fr;gap:1px 6px;align-items:baseline;padding:3px 0;border-top:1px solid var(--dsw-alias-border-l1);font-size:11px}
.rb-timeline-row:first-child{border-top:0}
.rb-timeline-text{grid-column:1 / -1;white-space:pre-wrap;color:var(--dsw-alias-label-secondary);padding-left:2px}
.rb-agents{margin-top:6px;padding:6px 8px;border-radius:var(--dsw-radius-sm);border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}
.rb-agent-list{list-style:none;margin:4px 0 0;padding:0;display:flex;flex-direction:column;gap:2px}
.rb-agent{display:flex;align-items:center;gap:6px;min-width:0;font-size:11px}
.rb-agent-name{flex:0 1 auto;min-width:0;font-weight:600}
.rb-agent-model{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rb-agent-state{flex:none;white-space:nowrap}
.rb-agent-working{color:var(--dsw-alias-state-success-primary)}
.rb-agent-idle{color:var(--dsw-alias-label-tertiary)}
.rb-agent-adhoc{color:var(--dsw-alias-state-warn-primary)}
.rb-status{display:inline-flex;align-items:center;gap:4px;font-size:11px;white-space:nowrap;color:var(--dsw-alias-state-success-primary)}
.rb-status-off{color:var(--dsw-alias-label-secondary)}
.rb-status-error{color:var(--dsw-alias-state-error-primary)}
.rb-criteria{flex-direction:column;gap:1px}
.rb-criteria-lines{display:flex;flex-direction:column;min-width:0;color:var(--dsw-alias-label-primary)}
.rb-criteria-line{white-space:pre-wrap}
.rb-feedback,.rb-feedback-form,.rb-feedback-draft,.rb-feedback-error{display:flex;flex-direction:column;gap:6px;align-items:stretch}
.rb-feedback-item{display:flex;flex-direction:column;gap:6px;border-top:1px solid var(--dsw-alias-border-l1);padding-top:6px}
.rb-feedback-item .rb-btn,.rb-feedback-error .rb-btn{align-self:flex-start}
.rb-feedback-text{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
.rb-feedback-draft{padding:7px 8px;border-radius:var(--dsw-radius-sm);border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1)}
.rb-feedback-markdown{border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-base);padding:6px}
.rb-revisions{display:flex;flex-direction:column;align-items:stretch;gap:6px;margin-top:4px}
.rb-revisions>.rb-btn-link{align-self:flex-start}
.rb-revision-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
.rb-revision{border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);padding:6px 8px}
.rb-revision-body{max-height:320px;padding:6px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-base);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px}
.rb-qa-results{margin:6px 0 0;padding:0 0 0 18px;display:flex;flex-direction:column;gap:6px}
.rb-qa-result{display:flex;flex-direction:column;gap:4px}
.rb-qa-criterion{white-space:pre-wrap;overflow-wrap:anywhere}
.rb-qa-evidence-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px}
.rb-qa-evidence{display:flex;flex-direction:column;gap:4px;margin-top:4px}
.rb-qa-image{display:block;max-width:100%;height:auto;border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-base)}
.rb-qa-stale{color:var(--dsw-alias-state-warn-primary);border-color:var(--dsw-alias-state-warn-primary)}
.rb-qa-banner{display:flex;flex-direction:column;gap:4px;margin:6px 0;padding:6px 8px;border-radius:var(--dsw-radius-sm);border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base)}
.rb-qa-superseded{color:var(--dsw-alias-state-warn-primary)}
.rb-qa-old{opacity:.92}
.rb-diff-add{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-code-diff-added)}
.rb-diff-del{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-code-diff-deleted)}
.rb-kb{position:relative;box-sizing:border-box;display:flex;flex-direction:column;flex:1 1 auto;height:100%;min-height:0;min-width:0;overflow:hidden;font-size:12px;line-height:1.45;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-base);overflow-wrap:anywhere}
.rb-kb-head{display:flex;flex-direction:column;gap:8px;padding:12px 16px;padding-top:calc(12px + var(--dsh-frame-top-clearance, 0px));border-bottom:1px solid var(--dsw-alias-border-l1)}
.rb-kb-top{position:relative;display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.rb-kb-tools{display:flex;align-items:center;gap:8px;flex:none;margin-left:auto}
.rb-kb-tool{position:relative;width:32px;min-width:32px;height:32px;padding:0;border-radius:var(--dsw-radius-md);color:var(--dsw-alias-label-secondary)}
.rb-kb-tool:hover:not(:disabled):not([aria-disabled=true]){color:var(--dsw-alias-label-primary)}
.rb-kb-tool[aria-disabled=true]{cursor:progress}
.rb-kb-tool[aria-expanded=true],.rb-kb-tool-active{border-color:var(--dsw-alias-border-selected);background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.rb-kb .rb-kb-tool:focus-visible{outline:2px solid var(--dsw-alias-border-selected);outline-offset:2px}
.rb-kb-toolglyph{display:inline-flex}
.rb-kb-badge{position:absolute;top:-6px;right:-6px;box-sizing:border-box;min-width:16px;height:16px;padding:0 4px;border-radius:999px;background:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-label-on-color);font-size:10px;font-weight:700;line-height:16px;text-align:center}
.rb-kb-pop{position:absolute;top:calc(100% + 6px);right:0;z-index:6;box-sizing:border-box;width:min(360px,100%);max-height:min(320px,60vh);overflow:auto;display:flex;flex-direction:column;align-items:flex-start;gap:8px;padding:10px;border-radius:var(--dsw-radius-md);border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-overlay);box-shadow:0 8px 24px var(--dsw-alias-bg-mask-1)}
.rb-kb-settings-pop{width:min(380px,100%);max-height:min(420px,70vh);align-items:stretch}
.rb-kb-settings-pop .rb-card{border:0;padding:0;background:transparent}
.rb-kb-noresults{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.rb-kb-project{max-width:240px}
.rb-kb-title{margin:0;font-size:15px;font-weight:600;line-height:1.3;min-width:0;max-width:420px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rb-kb-ellipsis{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rb-kb-seg{display:flex;gap:1px;height:6px;flex:0 1 240px;min-width:100px;border-radius:999px;overflow:hidden;background:var(--dsw-alias-interactive-bg-hover)}
.rb-kb-seg>span{display:block;min-width:2px;background:var(--rb-tone)}
.rb-kb-filters{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.rb-kb-search{display:flex;align-items:center;gap:6px;box-sizing:border-box;height:28px;padding:0 8px;flex:1 1 200px;max-width:300px;border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-tertiary)}
.rb-kb-search:focus-within{border-color:var(--dsw-alias-border-selected);outline:2px solid var(--dsw-alias-border-selected);outline-offset:1px}
.rb-kb-search input{flex:1 1 auto;min-width:0;border:0;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;outline:none}
.rb-kb-chips{display:flex;flex-direction:column;gap:6px;width:100%}
.rb-kb-msrow{display:flex;align-items:center;justify-content:space-between;gap:6px;width:100%}
.rb-kb-inbox{height:24px;font-size:11px;padding:0 7px}
.rb-kb-chip{display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 9px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:11px;cursor:pointer;white-space:nowrap}
.rb-kb-chip:hover{background:var(--dsw-alias-interactive-bg-hover)}
.rb-kb-chip[aria-pressed=false]{background:transparent;color:var(--dsw-alias-label-tertiary);text-decoration:line-through}
.rb-kb-swatch{width:8px;height:8px;border-radius:2px;flex:none;background:var(--rb-mc)}
.rb-kb-chip[aria-pressed=false] .rb-kb-swatch{background:transparent;box-shadow:inset 0 0 0 1px var(--rb-mc)}
.rb-kb:focus{outline:none}
.rb-kb:focus-visible{outline:2px solid var(--dsw-alias-border-selected);outline-offset:-2px}
.rb-kb-chip:focus-visible,.rb-kb-card:focus-visible,.rb-kb-expand:focus-visible{outline:2px solid var(--dsw-alias-border-selected);outline-offset:1px}
.rb-kb-attn{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:6px 10px;border-radius:var(--dsw-radius-md);border:1px solid var(--dsw-alias-state-warn-secondary);background:var(--dsw-alias-bg-layer-1)}
.rb-kb-attn-icon{display:inline-flex;color:var(--dsw-alias-state-warn-primary)}
.rb-kb-notice{margin:8px 16px 0}
.rb-kb-status{padding:16px}
.rb-onb{margin:16px;max-width:640px;display:flex;flex-direction:column;gap:8px}
.rb-onb p{margin:0}
.rb-onb-steps{margin:0;padding-left:20px;display:flex;flex-direction:column;gap:2px;color:var(--dsw-alias-label-secondary)}
.rb-kb-board{flex:1 1 auto;min-height:0;display:flex;gap:10px;padding:12px 16px;overflow:auto;align-items:flex-start}
.rb-kb-col{--rb-tone:var(--dsw-alias-label-tertiary);box-sizing:border-box;flex:1 1 0;min-width:220px;max-height:100%;display:flex;flex-direction:column;border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-1)}
.rb-kb-c-locked{--rb-tone:var(--dsw-alias-label-tertiary)}
.rb-kb-c-ready{--rb-tone:var(--dsw-alias-state-success-primary)}
.rb-kb-c-running{--rb-tone:var(--dsw-alias-state-business-primary)}
.rb-kb-c-review{--rb-tone:var(--dsw-alias-state-warn-primary)}
.rb-kb-c-done{--rb-tone:var(--dsw-alias-state-done-primary)}
.rb-kb-colhead{display:flex;align-items:center;gap:6px;padding:8px 10px 2px}
.rb-kb-colname{margin:0;font-size:12px;font-weight:600}
.rb-kb-tone{width:3px;height:14px;border-radius:2px;flex:none;background:var(--rb-tone)}
.rb-kb-colicon{display:inline-flex;color:var(--rb-tone)}
.rb-kb-count{font-size:11px;font-weight:600;padding:0 6px;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}
.rb-kb-hint{margin:0;padding:0 10px 6px;font-size:11px;color:var(--dsw-alias-label-tertiary)}
.rb-kb-empty{margin:0;padding:6px 10px 12px;font-size:11px;color:var(--dsw-alias-label-tertiary)}
.rb-kb-list{list-style:none;margin:0;padding:2px 8px 10px;display:flex;flex-direction:column;gap:6px;overflow-y:auto;min-height:0}
.rb-kb-collapsed{flex:0 0 44px;min-width:44px;align-self:stretch;max-height:100%}
.rb-kb-expand{display:flex;align-items:center;gap:6px;box-sizing:border-box;width:100%;flex:1 1 auto;padding:10px 0;border:0;border-radius:inherit;background:transparent;color:inherit;font:inherit;font-weight:600;cursor:pointer;writing-mode:vertical-rl}
.rb-kb-expand:hover{background:var(--dsw-alias-interactive-bg-hover)}
.rb-kb-m0{--rb-mc:var(--dsw-alias-state-business-primary)}
.rb-kb-m1{--rb-mc:var(--dsw-alias-state-done-primary)}
.rb-kb-m2{--rb-mc:var(--dsw-alias-state-success-primary)}
.rb-kb-m3{--rb-mc:var(--dsw-alias-state-warn-primary)}
.rb-kb-m4{--rb-mc:var(--dsw-alias-json-tree-property)}
.rb-kb-m5{--rb-mc:var(--dsw-alias-chart-messages)}
.rb-kb-m6{--rb-mc:var(--dsw-alias-state-error-secondary)}
.rb-kb-m7{--rb-mc:var(--dsw-alias-chart-system)}
.rb-kb-card{display:flex;flex-direction:column;gap:6px;padding:8px 9px;border:1px solid var(--dsw-alias-border-l1);border-left:3px solid var(--rb-mc);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-base);cursor:pointer;transition:border-color .15s,box-shadow .15s}
.rb-kb-card:hover{border-color:var(--dsw-alias-border-l2);border-left-color:var(--rb-mc)}
.rb-kb-card[aria-current=true]{box-shadow:0 0 0 2px var(--dsw-alias-border-selected)}
.rb-kb-cardtop{display:flex;align-items:center;gap:6px;min-width:0}
.rb-kb-tag{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;padding:0 5px;border-radius:4px;border-left:2px solid var(--rb-mc);background:color-mix(in srgb,var(--rb-mc) 16%,transparent);color:var(--dsw-alias-label-primary);white-space:nowrap}
.rb-kb-cardtitle{font-weight:500;line-height:1.35;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.rb-kb-card-done .rb-kb-cardtitle{color:var(--dsw-alias-label-secondary)}
.rb-kb-donemark{display:inline-flex;color:var(--dsw-alias-state-done-primary)}
.rb-kb-avatar{display:inline-grid;place-items:center;width:20px;height:20px;border-radius:50%;flex:none;font-size:9px;font-weight:700;letter-spacing:.02em;background:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-label-on-color)}
.rb-kb-flags{display:flex;flex-wrap:wrap;gap:4px}
.rb-kb-flag{display:inline-flex;align-items:center;gap:3px;height:18px;padding:0 6px;border-radius:999px;border:1px solid currentColor;font-size:11px;white-space:nowrap;max-width:100%;overflow:hidden;text-overflow:ellipsis}
.rb-kb-flag-blocked{color:var(--dsw-alias-state-error-primary)}
.rb-kb-flag-waiting{color:var(--dsw-alias-label-secondary);border-color:var(--dsw-alias-border-l2)}
.rb-kb-input{display:inline-flex;align-items:center;gap:4px;color:var(--dsw-alias-state-warn-primary);border-color:currentColor;font-weight:600}
.rb-kb-input-note{font-weight:400;color:var(--dsw-alias-label-secondary)}
.rb-kb-glyph{flex:none}
.rb-kb-drawer{position:absolute;top:0;right:0;bottom:0;z-index:4;box-sizing:border-box;width:min(480px,100%);display:flex;flex-direction:column;background:var(--dsw-alias-bg-base);border-left:1px solid var(--dsw-alias-border-l2);box-shadow:-8px 0 24px var(--dsw-alias-bg-mask-1)}
/* The full board's drawer overlays the board, never the header: the toolbar stays usable beside it. */
.rb-kb-draweropen:not(.rb-kb-compact)>.rb-kb-head{padding-right:calc(16px + min(480px,100%))}
.rb-kb-drawerhead{display:flex;align-items:center;gap:8px;min-width:0;padding:10px 12px;border-bottom:1px solid var(--dsw-alias-border-l1)}
.rb-kb-colchip{display:inline-flex;align-items:center;gap:4px;height:20px;padding:0 7px;border-radius:999px;border:1px solid var(--rb-tone);color:var(--rb-tone);font-size:11px;font-weight:600;white-space:nowrap}
.rb-kb-agents-dialog{box-sizing:border-box;width:min(840px,calc(100% - 32px));max-height:calc(100% - 32px);padding:0;overflow:hidden;color:inherit;background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md)}
.rb-kb-agents-dialog[open]{display:flex;flex-direction:column}
.rb-kb-agents-dialog::backdrop{background:var(--dsw-alias-bg-mask-1)}
.rb-rs-dialog .rb-kb-drawerbody{overflow:auto}
.rb-rs{display:flex;flex-direction:column;gap:10px}
.rb-rs-list,.rb-rs-tasks{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
.rb-rs-milestone{border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);padding:8px}
.rb-rs-tasks{margin-top:6px;padding-left:14px}
.rb-rs-task{border-top:1px solid var(--dsw-alias-border-l2);padding-top:4px}
.rb-kb-tool .rb-sync-dot{background:var(--dsw-alias-state-warn-primary)}
.rb-kb-drawerbody{flex:1 1 auto;min-height:0;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:10px}
.rb-kb-sidebar{display:flex;flex-direction:column;height:100%;min-height:0;min-width:0;overflow:clip}
.rb-kb-compact{width:100%;height:auto;overflow:clip auto;overscroll-behavior-x:contain}
.rb-kb-compact .rb-kb-head{padding:8px 10px}
.rb-kb-sidebar .rb-btn,.rb-kb-compact .rb-select,.rb-kb-compact .rb-kb-search,.rb-kb-compact .rb-kb-chip,.rb-kb-compact .rb-kb-expand{min-height:32px}
.rb-kb-jumps{display:flex;flex:none;flex-wrap:wrap;gap:4px;padding:4px 10px}
.rb-kb-compact .rb-kb-jump{min-height:44px;display:inline-flex;align-items:center;gap:4px}
.rb-kb-jump svg{color:var(--rb-tone)}
.rb-kb-compact .rb-kb-board{min-height:min(180px,50vh);padding:8px;overflow-x:auto;overscroll-behavior-x:contain;scroll-snap-type:x mandatory;scroll-padding-inline:8px}
.rb-kb-compact .rb-kb-col{flex:0 0 300px;min-width:0;scroll-snap-align:start}
.rb-kb-compact .rb-kb-collapsed{align-self:flex-start}
/* The compact root scrolls; anchor its drawer to the non-scrolling tab wrapper so it stays in view. */
.rb-kb-sidebar{position:relative}
.rb-kb-sidebar .rb-kb-compact{position:static}
.rb-kb-compact .rb-kb-expand{writing-mode:horizontal-tb;padding:6px 10px}
.rb-kb-compact:focus-visible,.rb-kb-compact .rb-kb-col:focus,.rb-kb-compact button:focus-visible{outline:2px solid var(--dsw-alias-border-selected);outline-offset:-2px}
.rb-kb-chatopen:not(.rb-kb-compact)>:not(.rb-kb-chat):not(dialog){margin-right:min(440px,48%)}
.rb-kb-chat{position:absolute;top:0;right:0;bottom:0;z-index:4;box-sizing:border-box;width:min(440px,48%);display:flex;flex-direction:column;min-height:0;min-width:0;background:var(--dsw-alias-bg-base);border-left:1px solid var(--dsw-alias-border-l2)}
.rb-kb-chathead{flex:none;display:flex;align-items:center;flex-wrap:wrap;gap:6px 8px;min-width:0;padding:8px 12px;border-bottom:1px solid var(--dsw-alias-border-l1)}
.rb-kb-chattitle{flex:1 1 120px;min-width:0;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rb-kb-chatapprove,.rb-kb-chatintegrate{flex:none;max-height:40%;overflow:auto;padding:8px 12px;border-bottom:1px solid var(--dsw-alias-border-l1);display:flex;flex-direction:column;gap:6px}
.rb-kb-chatintegrate:empty{display:none}
.rb-kb-chatbody{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;overflow:hidden}
.rb-kb-chatstate{padding:12px;display:flex;flex-direction:column;gap:8px;align-items:flex-start}
.rb-kb-chat .rb-btn:focus-visible,.rb-kb-chat .rb-select:focus-visible{outline:2px solid var(--dsw-alias-border-selected);outline-offset:1px}
.rb-master-cards{flex:none;display:flex;flex-direction:column;gap:8px;max-height:45%;overflow:auto;padding:8px 12px;border-bottom:1px solid var(--dsw-alias-border-l1)}.rb-master-card{display:flex;flex-direction:column;gap:6px;padding:8px 10px}.rb-master-pending{border-color:var(--dsw-alias-state-warn-secondary)}.rb-master-state-applied{color:var(--dsw-alias-state-success-primary)}.rb-master-state-stale,.rb-master-state-rejected{color:var(--dsw-alias-label-tertiary)}
.rb-master-warn{margin:0;padding-left:18px;color:var(--dsw-alias-state-warn-primary)}.rb-master-closed{flex:none;padding:4px 12px;max-height:35%;overflow:auto}.rb-master-closed .rb-master-cards{max-height:none;padding:4px 0;border-bottom:0}
.rb-master-diff{margin:0;max-height:240px;overflow:auto;padding:4px 6px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-base);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;white-space:pre}.rb-master-diff span{display:block}.rb-master-diff .rb-diff-del{text-decoration:none}
.rb-kb-compact.rb-kb-chatopen{flex:1 1 auto;min-height:0;overflow:hidden}
.rb-kb-compact.rb-kb-chatopen>:not(.rb-kb-chat):not(dialog){display:none}
.rb-kb-compact .rb-kb-chat{position:relative;top:auto;right:auto;bottom:auto;width:100%;flex:1 1 auto;min-height:360px;border-left:0}
@media (max-width:900px){.rb-kb-chatopen:not(.rb-kb-compact)>:not(.rb-kb-chat):not(dialog){margin-right:0;visibility:hidden}.rb-kb-chatopen:not(.rb-kb-compact) .rb-kb-chat{width:100%;border-left:0}}
@keyframes rb-kb-spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:no-preference){.rb-kb-spin{animation:rb-kb-spin 1s linear infinite}}
@media (prefers-reduced-motion:reduce){.rb-kb *{transition:none!important;animation:none!important}}
.rb-pilot-disarmed{border-color:var(--dsw-alias-state-warn-primary)}
.rb-pilot-gate{display:flex;flex-direction:column;gap:8px}
.rb-pilot-question{margin:0;font-weight:500}
.rb-pilot-field{display:flex;flex-direction:column;gap:4px}
.rb-pilot-textarea{width:100%;font:inherit;padding:6px 8px;border-radius:var(--dsw-radius-sm);border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:inherit;resize:vertical}
.rb-pilot-doc{max-height:220px;overflow:auto;margin:0}
.rb-pilot-diff{max-height:200px;overflow:auto;margin:0}
.rb-pilot-confirm{display:flex;flex-direction:column;gap:6px;padding:8px;border-radius:var(--dsw-radius-sm);border:1px solid var(--dsw-alias-state-warn-primary);background:var(--dsw-alias-bg-layer-1)}
.rb-pilot-skills-summary{justify-content:space-between}
.rb-pilot-start{box-sizing:border-box;width:min(460px,calc(100% - 32px));max-height:calc(100% - 32px);padding:16px;display:flex;flex-direction:column;gap:8px;overflow:auto;color:inherit;background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md)}
.rb-pilot-start::backdrop{background:var(--dsw-alias-bg-mask-1)}

.rb-kb-pilotbtn{display:inline-flex;align-items:center;gap:6px;padding:0 10px;height:30px}
.rb-kb-pilotlabel{font-size:12px;font-weight:600}
.rb-kb-nowrap{display:contents}
.rb-kb-pilotwrap{display:flex;flex:1 1 auto;align-items:stretch;align-content:flex-start;flex-wrap:wrap;gap:0;min-width:0;min-height:0;overflow:auto}
.rb-pilot-trigger{display:inline-flex;flex:none}
.rb-pilot-trigger .rb-kb-badge{position:static;background:var(--dsw-alias-label-primary-foreground);color:var(--dsw-alias-button-primary-fill)}
.rb-pilot-trigger:has(.rb-pilot-options) .rb-kb-pilotbtn{border-start-end-radius:0;border-end-end-radius:0}
.rb-pilot-options{height:30px;padding:0 7px;border-start-start-radius:0;border-end-start-radius:0}
.rb-btn-ghost{border-color:transparent;background:transparent;color:var(--dsw-alias-label-secondary)}
.rb-pilot-attention{display:grid;gap:6px;margin:0 12px 8px;padding:8px 10px;border:1px solid var(--dsw-alias-state-warn-primary);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-state-warn-tertiary)}
.rb-pilot-attention h3{margin:0;color:var(--dsw-alias-label-primary);font-size:12px;letter-spacing:.05em;text-transform:uppercase}
.rb-pilot-attention-row{display:flex;align-items:center;flex-wrap:wrap;gap:4px 8px;font-size:13px}
.rb-pilot-attention-row code{border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-xs);padding:0 4px}
.rb-pilot-attention-row button{margin-inline-start:auto;color:var(--dsw-alias-label-primary);text-decoration:underline}
.rb-kb-mainboard{display:flex;flex:1 1 640px;flex-direction:column;min-width:0;min-height:0}
.rb-pilot-panel{display:flex;flex:0 0 372px;flex-direction:column;min-height:0;max-width:100%;border-left:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1)}
.rb-pilot-panel-compact{flex:1 1 auto;width:auto;border-left:0;border-top:1px solid var(--dsw-alias-border-l2)}
.rb-pilot-panelhead{display:flex;align-items:center;gap:8px;padding:8px 10px;border-bottom:1px solid var(--dsw-alias-border-l2)}
.rb-pilot-panelbody{display:flex;flex:1 1 auto;flex-direction:column;gap:10px;padding:10px;overflow:auto;min-height:0}
.rb-pilot-panelfoot{position:sticky;bottom:0;z-index:1;display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:9px 10px;border-top:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1)}
.rb-pilot-footactions:empty{display:none}
.rb-pilot-footactions{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.rb-pilot-fact{display:flex;align-items:center;gap:6px;min-width:0}
.rb-pilot-agents{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px;color:var(--dsw-alias-label-secondary);border-top:1px solid var(--dsw-alias-border-l1);padding-top:8px}
.rb-pilot-agents .rb-btn-link{margin-inline-start:auto}
.rb-pilot-dot{flex:none;width:7px;height:7px;border-radius:50%}
.rb-pilot-dot-ok{background:var(--dsw-alias-state-success-primary)}
.rb-pilot-dot-warn{background:var(--dsw-alias-state-warn-primary)}
.rb-pilot-changes-title{margin:0;font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary)}
.rb-pilot-attention-why{color:var(--dsw-alias-label-secondary)}
.rb-settings-roundcap{margin-top:8px;padding-top:8px;border-top:1px solid var(--dsw-alias-border-l2)}
.rb-settings-roundcap p{margin:2px 0 0}
.rb-pilot{display:flex;flex-direction:column;gap:7px;padding:9px 10px;border:1px solid var(--dsw-alias-border-l2);border-left:3px solid var(--dsw-alias-brand-primary);border-radius:var(--dsw-radius-sm)}
.rb-pilot-headtitle{display:flex;align-items:center;gap:8px;min-width:0;margin:0}
.rb-pilot-title{font-size:13px;font-weight:600}
.rb-pilot-status{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.rb-pilot-step{border:1px solid var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary);border-radius:999px;padding:1px 8px;font-size:11px;font-weight:600}
.rb-pilot-progress{height:6px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);overflow:hidden}
.rb-pilot-progress>span{display:block;height:100%;background:var(--dsw-alias-brand-primary)}
.rb-pilot-facts{display:grid;grid-template-columns:auto minmax(0,1fr);gap:4px 10px;margin:0;font-size:12px}
.rb-pilot-facts dt{color:var(--dsw-alias-label-secondary)}
.rb-pilot-facts dd{margin:0;min-width:0}
.rb-pilot-trunc{display:block;font-family:monospace;font-size:11.5px;color:var(--dsw-alias-label-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rb-pilot-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.rb-pilot-danger{color:var(--dsw-alias-state-error-primary)}
.rb-pilot-disclosure{display:inline-flex;align-items:center;gap:6px;border:0;background:none;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;cursor:pointer;padding:2px 0;text-align:left}
.rb-pilot-disclosure-strong{color:var(--dsw-alias-label-primary);font-weight:600}
.rb-pilot-chev{flex:none}
.rb-pilot-diffs{display:flex;flex-direction:column;gap:8px}
.rb-pilot-diff{border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-xs);overflow:auto;max-height:200px;font-family:monospace;font-size:11.5px;line-height:1.6}
.rb-pilot-hunk{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);padding:2px 8px;border-bottom:1px solid var(--dsw-alias-border-l2)}
.rb-pilot-line{display:grid;grid-template-columns:14px minmax(0,1fr);gap:6px;padding:0 8px;white-space:pre-wrap}
.rb-pilot-sign{user-select:none;text-align:center;opacity:.75}
.rb-pilot-add{background:var(--dsw-alias-code-diff-added);color:var(--dsw-alias-label-primary)}
.rb-pilot-del{background:var(--dsw-alias-code-diff-deleted);color:var(--dsw-alias-label-primary)}
.rb-pilot-context{color:var(--dsw-alias-label-secondary)}
.rb-pilot-detail{display:flex;flex-direction:column;gap:4px}
.rb-settings-extra{border-top:1px solid var(--dsw-alias-border-l2);margin-top:8px;padding-top:8px}
.rb-settings-skills{margin-top:8px;padding-top:8px;border-top:1px solid var(--dsw-alias-border-l2)}
.rb-settings-skills p{margin:4px 0 0}
.rb-settings-skills-pin{overflow-wrap:anywhere}
.rb-settings-skills-switch{appearance:none;position:relative;width:32px;height:18px;margin:0;border:1px solid currentColor;border-radius:999px;color:inherit;background:transparent;cursor:pointer}
.rb-settings-skills-switch::before{content:"";position:absolute;inset:3px auto 3px 3px;width:10px;border-radius:50%;background:currentColor}
.rb-settings-skills-switch:checked::before{left:auto;right:3px}
.rb-settings-skills-switch:disabled{opacity:.55;cursor:default}
.rb-settings-skills-dialog{box-sizing:border-box;width:min(420px,calc(100% - 32px));max-height:calc(100% - 32px);padding:16px;overflow:auto;color:inherit;background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md)}
.rb-settings-skills-dialog::backdrop{background:var(--dsw-alias-bg-mask-1)}
.rb-settings-skills-dialog form,.rb-settings-skills-dialog fieldset{display:grid;gap:8px}
.rb-settings-skills-dialog fieldset{border:0;margin:0;padding:0;min-width:0}
.rb-settings-skills-dialog label{align-items:baseline;font-size:12px}
.rb-settings-skills-dialog input{flex:none}
.rb-settings-skills-source{padding:8px;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);overflow-wrap:anywhere;font-size:12px}
.rb-settings-skills-actions{justify-content:flex-end}
@media (max-width:900px){.rb-kb-pilotwrap .rb-kb-board{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}}
@media (max-width:1100px){
  .rb-kb-pilotwrap{flex-direction:column;flex-wrap:nowrap;overflow:auto}
  .rb-kb-mainboard{flex:0 0 auto;min-height:360px}
  .rb-pilot-panel{flex:0 0 auto;width:100%;max-height:65vh;border-left:0;border-top:1px solid var(--dsw-alias-border-l2)}
}
@media (min-width:1101px){.rb-kb-pilotwrap .rb-kb-mainboard .rb-kb-col:not(.rb-kb-collapsed){min-width:0}}
@media (pointer:coarse){.rb-pilot-panel .rb-btn,.rb-pilot-disclosure,.rb-pilot-attention-row .rb-btn{min-height:40px}}

${PILOT_MILESTONES_CSS}
${DONE_GROUPS_CSS}
`
    let ownsStyle = false

    /** Inject the sheet once per document; a second instance reuses it. */
    function ensureStyles() {
      const head = typeof document === 'undefined' || document === null ? null : document.head
      if (head === null || head === undefined) return
      const existing = typeof document.getElementById === 'function' ? document.getElementById(STYLE_ID) : null
      if (existing !== null && existing !== undefined) {
        if (typeof existing.textContent === 'string' && existing.textContent !== CSS) existing.textContent = CSS
        return
      }
      const style = document.createElement('style')
      style.id = STYLE_ID
      style.textContent = CSS
      head.appendChild(style)
      ownsStyle = true
    }

    /** Remove only the sheet this instance added. */
    function removeStyles() {
      if (!ownsStyle) return
      const existing = typeof document?.getElementById === 'function' ? document.getElementById(STYLE_ID) : null
      existing?.remove?.()
      ownsStyle = false
    }
