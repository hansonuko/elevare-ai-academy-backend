import { getSupabaseClient } from '../lib/supabase'

/**
 * Supabase keep-alive ping (backend/CLAUDE.md's "Jobs" list, third item). Supabase pauses a
 * free-tier project after a week of no API activity — this is the cheapest real read that
 * counts as activity (no row data needed, just a request PostgREST actually has to serve),
 * run once a day so the project is never close to that threshold.
 */
export async function pingSupabaseKeepAlive(env: Env): Promise<void> {
  const supabase = getSupabaseClient(env)
  const { error } = await supabase.from('courses').select('id').limit(1)

  if (error) {
    console.error('supabase_keep_alive: ping failed', error)
    return
  }
  console.log('supabase_keep_alive: ping ok')
}
