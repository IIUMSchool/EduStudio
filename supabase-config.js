/* =====================================================================
   supabase-config.js  -  the one shared database connection
   Reuse this file in any other tool on another GitHub Pages path:
       import { supabase } from './supabase-config.js';

   ============ EDIT ONLY THESE THREE VALUES ============
   Supabase > Connect (or Project Settings > API Keys)
   ===================================================================== */

export const SUPABASE_URL = 'https://vgajgvihoouqcsgejcsw.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_bAkjyiNhC3eCwlZsE10rqw_xjWw72CX';   // starts with sb_publishable_
export const ADMIN_EMAIL = 'ahmadthesecretary@gmail.com';

/* ============ END OF EDITABLE BLOCK ============ */

export const SUPABASE_CDN_URL = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm';

/** Stands in for the passcode of a teacher who signed in with Microsoft (the database checks the real sign-in). */
export const MS_PASS = '@microsoft';

/** The reason when Google or Microsoft sends the person back with an error (read before the address is cleaned). */
export const AUTH_ERROR = (() => {
  const q = new URLSearchParams(location.search), h = new URLSearchParams(location.hash.slice(1));
  return q.get('error_description') || h.get('error_description') || '';
})();

const filled = !!SUPABASE_URL && !SUPABASE_URL.includes('YOUR-PROJECT-REF') &&
  !!SUPABASE_PUBLISHABLE_KEY && !SUPABASE_PUBLISHABLE_KEY.includes('YOUR-SUPABASE');

export let supabase = null;
export let LOAD_ERROR = '';

if (filled) {
  try {
    const { createClient } = await import(SUPABASE_CDN_URL);
    supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'pkce' },
      realtime: { params: { eventsPerSecond: 10 } }
    });
  } catch (e) {
    LOAD_ERROR = 'The Supabase library could not be loaded. Check the internet connection.';
    console.warn(LOAD_ERROR, e);
  }
}

/** False while the placeholder values are in place (the app then runs as an offline demo). */
export const IS_CONFIGURED = !!supabase;
