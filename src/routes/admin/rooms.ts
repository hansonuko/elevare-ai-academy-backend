import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { HTTPException } from 'hono/http-exception'
import { requireAdmin, requireAuth } from '../../middleware/auth'
import { getSupabaseClient } from '../../lib/supabase'
import { createProjectRoomSchema } from '../../schemas/rooms'

type AuthVariables = { userId: string; userRole: 'student' | 'admin' | 'super_admin' }

// Mounted at /admin. Ad-hoc "project" rooms (docs/01-blueprint.md §3.7: "a mentor-assigned
// capstone team"), not referral-branch rooms — those are created automatically via
// ensure_referral_branch_room, never through this route. There's no "mentor" role yet (see
// docs/01-blueprint.md §2 — listed as future), so an admin/super_admin creates these by hand
// for now, picking the member list explicitly.
export const adminRooms = new Hono<{ Bindings: Env; Variables: AuthVariables }>()

adminRooms.use('*', requireAuth, requireAdmin)

adminRooms.post('/rooms', zValidator('json', createProjectRoomSchema), async (c) => {
  const adminUserId = c.get('userId')
  const { name, memberIds } = c.req.valid('json')
  const supabase = getSupabaseClient(c.env)

  const { data: room, error: roomError } = await supabase
    .from('rooms')
    .insert({ type: 'project', name, owner_id: adminUserId })
    .select('id, type, name, owner_id, created_at')
    .single()

  if (roomError) {
    console.error(roomError)
    throw new HTTPException(500, { message: 'Failed to create room' })
  }

  const roomId = (room as { id: string }).id
  // The admin isn't necessarily a participant — only insert the picked members, not the
  // creating admin, matching "owner_id" meaning "who created/administers this room" rather
  // than implying membership (a referral_branch room's owner IS always a member, inserted
  // explicitly by ensure_referral_branch_room — this route is the one place those two
  // concepts diverge).
  const { error: membersError } = await supabase
    .from('room_members')
    .insert(memberIds.map((userId) => ({ room_id: roomId, user_id: userId })))

  if (membersError) {
    console.error(membersError)
    throw new HTTPException(500, { message: 'Room created, but failed to add members' })
  }

  return c.json(room, 201)
})

adminRooms.get('/rooms', async (c) => {
  const supabase = getSupabaseClient(c.env)
  const { data, error } = await supabase
    .from('rooms')
    .select('id, type, name, owner_id, created_at')
    .order('created_at', { ascending: false })

  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to list rooms' })
  }
  return c.json(data)
})
