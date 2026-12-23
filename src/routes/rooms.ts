import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { HTTPException } from 'hono/http-exception'
import { requireAuth } from '../middleware/auth'
import { getSupabaseClient } from '../lib/supabase'
import { isCloudinaryConfigured, uploadRawToCloudinary } from '../lib/cloudinary-upload'
import { createTaskSchema, sendMessageSchema, updateTaskSchema } from '../schemas/rooms'

type AuthVariables = { userId: string; userRole: 'student' | 'admin' | 'super_admin'; userName: string }

const MESSAGE_PAGE_SIZE = 50
const MAX_FILE_BYTES = 20 * 1024 * 1024

// Mounted at /rooms (docs/01-blueprint.md §3.7). Membership (room_members) is the only
// authorization check here — any room member can post a message, move a task, or upload a
// file; there's no per-room admin/moderator tier, matching the "lightweight" scope. Realtime
// (chat Postgres Changes, presence, typing) happens entirely client-side against Supabase
// directly, via the SELECT RLS policies the Phase 5 migration added — this file only ever
// handles writes and the initial/paginated reads.
export const rooms = new Hono<{ Bindings: Env; Variables: AuthVariables }>()

rooms.use('*', requireAuth)

type RoomRow = { id: string; type: 'referral_branch' | 'project'; name: string; owner_id: string; created_at: string }
type MemberRow = { user_id: string; joined_at: string }
type ProfileRow = { id: string; email: string; full_name: string | null }

async function assertRoomMember(
  supabase: ReturnType<typeof getSupabaseClient>,
  roomId: string,
  userId: string,
): Promise<void> {
  const { data, error } = await supabase
    .from('room_members')
    .select('id')
    .eq('room_id', roomId)
    .eq('user_id', userId)
    .maybeSingle()

  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to verify room membership' })
  }
  if (!data) {
    // Deliberately the same response whether the room doesn't exist or the caller just
    // isn't in it — no reason to let a non-member learn which room IDs are real.
    throw new HTTPException(403, { message: 'You are not a member of this room' })
  }
}

async function profilesById(
  supabase: ReturnType<typeof getSupabaseClient>,
  userIds: string[],
): Promise<Map<string, { email: string; fullName: string | null }>> {
  if (userIds.length === 0) return new Map()
  const { data } = await supabase.from('profiles').select('id, email, full_name').in('id', userIds)
  return new Map(
    ((data ?? []) as ProfileRow[]).map((p) => [p.id, { email: p.email, fullName: p.full_name }]),
  )
}

rooms.get('/', async (c) => {
  const userId = c.get('userId')
  const supabase = getSupabaseClient(c.env)

  const { data: memberRows, error: memberError } = await supabase
    .from('room_members')
    .select('room_id')
    .eq('user_id', userId)

  if (memberError) {
    console.error(memberError)
    throw new HTTPException(500, { message: 'Failed to load rooms' })
  }

  const roomIds = ((memberRows ?? []) as { room_id: string }[]).map((r) => r.room_id)
  if (roomIds.length === 0) return c.json([])

  const { data: roomRows, error: roomsError } = await supabase
    .from('rooms')
    .select('id, type, name, owner_id, created_at')
    .in('id', roomIds)
    .order('created_at', { ascending: false })

  if (roomsError) {
    console.error(roomsError)
    throw new HTTPException(500, { message: 'Failed to load rooms' })
  }

  return c.json(
    ((roomRows ?? []) as RoomRow[]).map((r) => ({
      id: r.id,
      type: r.type,
      name: r.name,
      ownerId: r.owner_id,
      createdAt: r.created_at,
    })),
  )
})

rooms.get('/:id', async (c) => {
  const userId = c.get('userId')
  const roomId = c.req.param('id')
  const supabase = getSupabaseClient(c.env)

  await assertRoomMember(supabase, roomId, userId)

  const { data: roomRow, error: roomError } = await supabase
    .from('rooms')
    .select('id, type, name, owner_id, created_at')
    .eq('id', roomId)
    .maybeSingle()

  if (roomError) {
    console.error(roomError)
    throw new HTTPException(500, { message: 'Failed to load room' })
  }
  if (!roomRow) {
    throw new HTTPException(404, { message: 'Room not found' })
  }

  const { data: memberRows, error: membersError } = await supabase
    .from('room_members')
    .select('user_id, joined_at')
    .eq('room_id', roomId)

  if (membersError) {
    console.error(membersError)
    throw new HTTPException(500, { message: 'Failed to load room members' })
  }

  const members = (memberRows ?? []) as MemberRow[]
  const profiles = await profilesById(supabase, members.map((m) => m.user_id))

  const room = roomRow as RoomRow
  return c.json({
    id: room.id,
    type: room.type,
    name: room.name,
    ownerId: room.owner_id,
    createdAt: room.created_at,
    members: members.map((m) => ({
      userId: m.user_id,
      email: profiles.get(m.user_id)?.email ?? null,
      fullName: profiles.get(m.user_id)?.fullName ?? null,
      joinedAt: m.joined_at,
    })),
  })
})

// Initial/paginated history — live updates after this come from the frontend's own Realtime
// subscription, not polling this endpoint. `before` (a message id's created_at) pages
// backwards; the response is oldest-to-newest within the page, ready to render top-to-bottom.
rooms.get('/:id/messages', async (c) => {
  const userId = c.get('userId')
  const roomId = c.req.param('id')
  const before = c.req.query('before')
  const supabase = getSupabaseClient(c.env)

  await assertRoomMember(supabase, roomId, userId)

  let query = supabase
    .from('room_messages')
    .select('id, user_id, body, created_at')
    .eq('room_id', roomId)
    .order('created_at', { ascending: false })
    .limit(MESSAGE_PAGE_SIZE)

  if (before) {
    query = query.lt('created_at', before)
  }

  const { data, error } = await query
  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to load messages' })
  }

  const rowsDesc = (data ?? []) as { id: string; user_id: string; body: string; created_at: string }[]
  const profiles = await profilesById(supabase, rowsDesc.map((r) => r.user_id))

  return c.json(
    rowsDesc
      .slice()
      .reverse()
      .map((m) => ({
        id: m.id,
        userId: m.user_id,
        authorName: profiles.get(m.user_id)?.fullName ?? profiles.get(m.user_id)?.email ?? 'Someone',
        body: m.body,
        createdAt: m.created_at,
      })),
  )
})

rooms.post('/:id/messages', zValidator('json', sendMessageSchema), async (c) => {
  const userId = c.get('userId')
  const roomId = c.req.param('id')
  const { body } = c.req.valid('json')
  const supabase = getSupabaseClient(c.env)

  await assertRoomMember(supabase, roomId, userId)

  const { data, error } = await supabase
    .from('room_messages')
    .insert({ room_id: roomId, user_id: userId, body })
    .select('id, user_id, body, created_at')
    .single()

  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to send message' })
  }

  const row = data as { id: string; user_id: string; body: string; created_at: string }
  return c.json(
    { id: row.id, userId: row.user_id, authorName: c.get('userName'), body: row.body, createdAt: row.created_at },
    201,
  )
})

rooms.get('/:id/tasks', async (c) => {
  const userId = c.get('userId')
  const roomId = c.req.param('id')
  const supabase = getSupabaseClient(c.env)

  await assertRoomMember(supabase, roomId, userId)

  const { data, error } = await supabase
    .from('room_tasks')
    .select('id, title, status, assignee_id, created_by, created_at, updated_at')
    .eq('room_id', roomId)
    .order('created_at', { ascending: true })

  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to load tasks' })
  }
  return c.json(data)
})

rooms.post('/:id/tasks', zValidator('json', createTaskSchema), async (c) => {
  const userId = c.get('userId')
  const roomId = c.req.param('id')
  const input = c.req.valid('json')
  const supabase = getSupabaseClient(c.env)

  await assertRoomMember(supabase, roomId, userId)
  if (input.assigneeId) {
    await assertRoomMember(supabase, roomId, input.assigneeId)
  }

  const { data, error } = await supabase
    .from('room_tasks')
    .insert({ room_id: roomId, title: input.title, assignee_id: input.assigneeId ?? null, created_by: userId })
    .select('id, title, status, assignee_id, created_by, created_at, updated_at')
    .single()

  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to create task' })
  }
  return c.json(data, 201)
})

rooms.patch('/:id/tasks/:taskId', zValidator('json', updateTaskSchema), async (c) => {
  const userId = c.get('userId')
  const roomId = c.req.param('id')
  const taskId = c.req.param('taskId')
  const input = c.req.valid('json')
  const supabase = getSupabaseClient(c.env)

  await assertRoomMember(supabase, roomId, userId)
  if (input.assigneeId) {
    await assertRoomMember(supabase, roomId, input.assigneeId)
  }

  const update: Record<string, unknown> = {}
  if (input.title !== undefined) update.title = input.title
  if (input.status !== undefined) update.status = input.status
  if (input.assigneeId !== undefined) update.assignee_id = input.assigneeId

  const { data, error } = await supabase
    .from('room_tasks')
    .update(update)
    .eq('id', taskId)
    .eq('room_id', roomId)
    .select('id, title, status, assignee_id, created_by, created_at, updated_at')
    .maybeSingle()

  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to update task' })
  }
  if (!data) {
    throw new HTTPException(404, { message: 'Task not found in this room' })
  }
  return c.json(data)
})

rooms.delete('/:id/tasks/:taskId', async (c) => {
  const userId = c.get('userId')
  const roomId = c.req.param('id')
  const taskId = c.req.param('taskId')
  const supabase = getSupabaseClient(c.env)

  await assertRoomMember(supabase, roomId, userId)

  const { error } = await supabase.from('room_tasks').delete().eq('id', taskId).eq('room_id', roomId)
  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to delete task' })
  }
  return c.body(null, 204)
})

rooms.get('/:id/files', async (c) => {
  const userId = c.get('userId')
  const roomId = c.req.param('id')
  const supabase = getSupabaseClient(c.env)

  await assertRoomMember(supabase, roomId, userId)

  const { data, error } = await supabase
    .from('room_files')
    .select('id, user_id, filename, url, content_type, size_bytes, created_at')
    .eq('room_id', roomId)
    .order('created_at', { ascending: false })

  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to load files' })
  }
  return c.json(data)
})

rooms.post('/:id/files', async (c) => {
  const userId = c.get('userId')
  const roomId = c.req.param('id')
  const supabase = getSupabaseClient(c.env)

  await assertRoomMember(supabase, roomId, userId)

  if (!isCloudinaryConfigured(c.env)) {
    throw new HTTPException(503, { message: 'File uploads are not configured yet' })
  }

  const form = await c.req.formData()
  const file = form.get('file')
  if (!(file instanceof File)) {
    throw new HTTPException(400, { message: 'Missing file' })
  }
  if (file.size > MAX_FILE_BYTES) {
    throw new HTTPException(413, { message: 'File is larger than the 20MB limit' })
  }

  const bytes = new Uint8Array(await file.arrayBuffer())
  const publicId = `rooms/${roomId}/${crypto.randomUUID()}`

  let url: string
  try {
    url = await uploadRawToCloudinary(c.env, {
      bytes,
      publicId,
      filename: file.name,
      contentType: file.type || 'application/octet-stream',
    })
  } catch (err) {
    console.error('Room file upload failed', err)
    throw new HTTPException(500, { message: 'Upload failed' })
  }

  const { data, error } = await supabase
    .from('room_files')
    .insert({
      room_id: roomId,
      user_id: userId,
      filename: file.name,
      url,
      content_type: file.type || 'application/octet-stream',
      size_bytes: file.size,
    })
    .select('id, user_id, filename, url, content_type, size_bytes, created_at')
    .single()

  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to record uploaded file' })
  }
  return c.json(data, 201)
})
