export function parseFallbackProvider(text) {
  const provider = text || '';
  if (!provider) return '';
  if (!['codex', 'claude', 'opencode', 'muse'].includes(provider)) {
    throw new Error(
      `fallback_provider must be one of codex, claude, opencode or muse, but it is ${JSON.stringify(provider)}`,
    );
  }
  return provider;
}

// Replace only a quota slot. A bad backup is an error even when it would
// normally pass as skipped; no second fallback is ever attempted.
export function fallbackResult(primary, backup) {
  const prefix = `${primary.provider} quota exhausted; fallback ${backup.provider}`;
  if (backup.state === 'clean' || backup.state === 'findings') return { ...backup };
  if (backup.state === 'timeout') return { ...backup, detail: `${prefix}: ${backup.detail}` };
  let reason = `failed: ${backup.detail || backup.state}`;
  if (backup.state === 'quota') reason = 'also exhausted its quota';
  if (backup.state === 'skipped') reason = `was skipped: ${backup.detail}`;
  return { ...backup, state: 'error', detail: `${prefix} ${reason}` };
}
