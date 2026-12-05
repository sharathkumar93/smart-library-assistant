import { createClient } from '@supabase/supabase-js';

const configuredUrl = import.meta.env.VITE_SUPABASE_URL?.trim().replace(/\/+$/, '');
const supabaseUrl = configuredUrl?.replace(/\/rest\/v1$/i, '');
const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim();

export const supabaseConfigError = !supabaseUrl || !publishableKey
  ? 'Supabase is not configured. Add the project URL and publishable key to .env.local, then restart Vite.'
  : null;

export const supabase = supabaseConfigError
  ? null
  : createClient(supabaseUrl, publishableKey);

// Test Supabase connection
if (supabase) {
  supabase.auth.getSession().then(({ data, error }) => {
    if (error) {
      console.error("Supabase error:", error.message);
    } else {
      console.log("Supabase client initialized successfully!");
      console.log("Current session:", data.session);
    }
  });
}