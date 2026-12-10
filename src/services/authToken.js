import { supabase } from './supabaseClient';

// The API's paid helpers (speech, news, translation) need the visitor's
// Supabase session; guests have an anonymous one. The token is kept in memory
// so <audio> playback can start synchronously inside the click.
let token = null;
if (supabase) {
  supabase.auth.getSession().then(({ data }) => { token = data?.session?.access_token || null; }).catch(() => {});
  supabase.auth.onAuthStateChange((_event, session) => { token = session?.access_token || null; });
}

export const currentAccessToken = () => token;

export async function authHeaders(headers = {}) {
  const session = supabase ? await supabase.auth.getSession().catch(() => null) : null;
  token = session?.data?.session?.access_token || token;
  return token ? { ...headers, Authorization: `Bearer ${token}` } : headers;
}
