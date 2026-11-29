export * from './types.js';
export { EmailCore, DEFAULT_SETTINGS, DEFAULT_AI_POLICY, defaultDataDir, type CoreOptions, type FlagChange } from './core.js';
export { FileSecretStore, MemorySecretStore, type SecretStore } from './secrets.js';
export { Store, ftsQuery } from './store.js';
export { Database } from './db/database.js';
export { AiStore, type AuditEntry, type Approval, type Annotation, type AnnotationPatch, type Contact } from './ai-store.js';
export { Agent, PolicyError, decide, decideApproval, type Capability, type BulkAction } from './agent.js';
export { extractText, stripQuoted, htmlToText } from './extract.js';
export { discoverAccount, parseAutoconfig, type DiscoveredConfig, type DiscoverDeps } from './discover.js';
