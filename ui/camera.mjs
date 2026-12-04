/**
 * @returns {Promise<{ state: 'disconnected' } | { state: 'ready', stream: MediaStream, release: () => void }>}
 */
export async function openPrinterCamera() {
  return { state: 'disconnected' };
}
