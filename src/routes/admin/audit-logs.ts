import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { requireAdmin, requireAuth } from '../../middleware/auth'
import { getSupabaseClient } from '../../lib/supabase'

type AuthVariables = { userId: string; userRole: 'student' | 'admin' | 'super_admin' }

const PAGE_SIZE = 50

// Mounted at /admin. Read-only viewer over the append-only `audit_logs` table (Phase 4's
// payout approve/reject actions already have real rows in it; Phase 6's user-suspend/
// wallet-adjustment/impersonation actions add more). `before` pages backwards by
// `created_at`, same cursor convention as rooms.ts's message history.
export const adminAuditLogs = new Hono<{ Bindings: Env; Variables: AuthVariables }>()

adminAuditLogs.use('*', requireAuth, requireAdmin)

adminAuditLogs.get('/audit-logs', async (c) => {
  const supabase = getSupabaseClient(c.env)
  const before = c.req.query('before')
  const targetTable = c.req.query('targetTable')

  let query = supabase
    .from('audit_logs')
    .select('id, actor_id, action, target_table, target_id, before_json, after_json, reason, created_at')
    .order('created_at', { ascending: false })
    .limit(PAGE_SIZE)

  if (before) {
    query = query.lt('created_at', before)
  }
  if (targetTable) {
    query = query.eq('target_table', targetTable)
  }

  const { data, error } = await query
  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to load audit logs' })
  }

  const rows = (data ?? []) as { actor_id: string | null }[]
  const actorIds = Array.from(new Set(rows.map((r) => r.actor_id).filter((id): id is string => Boolean(id))))
  let emailByActorId = new Map<string, string>()
  if (actorIds.length > 0) {
    const { data: profileRows } = await supabase.from('profiles').select('id, email').in('id', actorIds)
    emailByActorId = new Map(((profileRows ?? []) as { id: string; email: string }[]).map((p) => [p.id, p.email]))
  }

  return c.json(
    (data ?? []).map((row) => {
      const r = row as {
        id: string
        actor_id: string | null
        action: string
        target_table: string
        target_id: string
        before_json: unknown
        after_json: unknown
        reason: string | null
        created_at: string
      }
      return {
        id: r.id,
        actorId: r.actor_id,
        actorEmail: r.actor_id ? (emailByActorId.get(r.actor_id) ?? null) : null,
        action: r.action,
        targetTable: r.target_table,
        targetId: r.target_id,
        beforeJson: r.before_json,
        afterJson: r.after_json,
        reason: r.reason,
        createdAt: r.created_at,
      }
    }),
  )
})
