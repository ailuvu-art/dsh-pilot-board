/**
 * The feature descriptor contract (ARCHITECTURE.md "Feature modules"). Types only.
 *
 * @typedef {object} Feature
 * @property {string} id kebab-case, equal to the feature's folder name
 * @property {(router: ReturnType<import('../core/http.mjs').createRouter>, deps: import('../api.mjs').ApiDeps) => void} [routes]
 *   HTTP routes under `/api/roadmap-board`; register, never dispatch by hand.
 * @property {(kit: import('../core/tool-kit.mjs').ToolKit) => import('../core/tool-kit.mjs').ToolDefinition[]} [tools]
 *   `roadmap_*` agent tools, in the order they are offered.
 * @property {(kernel: import('../core/service.mjs').Kernel, deps: Record<string, any>) => Record<string, Function> & { close?: () => Promise<void> }} [extendService]
 *   Methods added to the RoadmapService facade; they reach the ledger only through the kernel.
 */
export {}
