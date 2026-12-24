/**
 * A device is running when its status is "Running", or "Running, but: ..." (one method works and
 * another refused the login; the gateway's DeviceStatus.isActive says the same).
 */
export function isRunningStatus(status: string | undefined | null): boolean {
  return status === 'Running' || (typeof status === 'string' && status.startsWith('Running, but: '))
}
