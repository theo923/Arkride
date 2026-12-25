export const sessionKey = 'arkride-session';
export async function nas(action: string, path = '', headers: Record<string, string> = {}, body?: File, signal?: AbortSignal) {
  const response = await fetch('/' + action, {
    method: 'POST',
    headers: { Authorization: `Bearer ${sessionStorage.getItem(sessionKey)}`, 'X-Path': encodeURIComponent(path), ...headers },
    body,
    signal,
    redirect: 'error',
  });
  if (!response.ok) throw new Error(response.status === 401 ? 'Session expired. Sign in again.' : (await response.text()) || 'Cannot reach Arkride.');
  return response;
}
