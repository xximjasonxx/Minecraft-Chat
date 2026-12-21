export function isLocalDiagnosticPrompt(value: string): boolean {
  return /^run the blocktalk local command test[.!?]*$/i.test(value.trim());
}
