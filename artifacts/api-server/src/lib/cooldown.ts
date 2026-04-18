let lastKill = 0;

export function canExecute(cooldownSeconds: number): boolean {
  const now = Date.now();
  if (now - lastKill < cooldownSeconds * 1000) {
    return false;
  }
  lastKill = now;
  return true;
}
