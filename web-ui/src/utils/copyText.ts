import { showToast } from '../components/Toast'

/**
 * Copies text and says whether it worked. The clipboard API needs a secure context (HTTPS or
 * localhost); on plain HTTP it is missing, and a silent no-op left people pasting nothing.
 */
export function copyText(text: string, what = 'URL'): void {
  if (!navigator.clipboard || !window.isSecureContext) {
    showToast(`Copy needs HTTPS. Select and copy instead: ${text}`, 'error')
    return
  }
  navigator.clipboard.writeText(text)
    .then(() => showToast(`${what} copied`, 'success'))
    .catch(() => showToast(`Could not copy the ${what}`, 'error'))
}
