# Feature specs

One file per feature, named by its feature id: `docs/features/<feature-id>.md`.
New features document their behaviour, HTTP routes, tools, error codes, and
storage here instead of appending to SPEC.md or CONTRACTS.md (see ARCHITECTURE.md
"Documentation").

Template:

```markdown
# <feature-id> — one-line purpose

Roadmap task: Mx.y · Code: src/features/<feature-id>/ · UI: client/NNN-<feature-id>.js

## Behaviour
## HTTP routes        (method, path, body, answer, error codes)
## Agent tools        (name, parameters, result text)
## Error codes        (code → status, when)
## Storage            (tables / record fields, migration notes)
## Copy               (keys added to COPY in client/100-copy.js; English only)
```

- [project-sync](project-sync.md) — `.roadmap/` bundle sync, clone hydration, and one-way legacy migration.
