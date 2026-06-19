// Optional in-app Google sign-in via Google Identity Services.
// Works only if you register the StackBlitz preview origin as an
// "Authorized JavaScript origin" on a Web OAuth client. For most setups
// pasting a token from `gcloud auth print-access-token` is simpler.

let gisPromise: Promise<void> | null = null;

function loadGis(): Promise<void> {
  if (gisPromise) return gisPromise;
  gisPromise = new Promise((resolve, reject) => {
    if ((window as any).google?.accounts?.oauth2) {
      resolve();
      return;
    }
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.defer = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('Could not load Google sign-in script.'));
    document.head.appendChild(s);
  });
  return gisPromise;
}

export async function requestAccessToken(clientId: string): Promise<string> {
  if (!clientId.trim()) throw new Error('Enter an OAuth Web client ID first.');
  await loadGis();
  const google = (window as any).google;
  if (!google?.accounts?.oauth2) {
    throw new Error('Google sign-in is unavailable in this environment.');
  }
  return new Promise<string>((resolve, reject) => {
    const client = google.accounts.oauth2.initTokenClient({
      client_id: clientId.trim(),
      scope: 'https://www.googleapis.com/auth/bigquery',
      callback: (resp: { access_token?: string; error?: string }) => {
        if (resp?.access_token) resolve(resp.access_token);
        else reject(new Error(resp?.error || 'Authorization was cancelled.'));
      },
    });
    client.requestAccessToken();
  });
}
