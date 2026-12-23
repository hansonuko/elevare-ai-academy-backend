import { z } from 'zod'

export const sendMessageSchema = z.object({
  body: z.string().min(1).max(4000),
})
export type SendMessageInput = z.infer<typeof sendMessageSchema>

export const createTaskSchema = z.object({
  title: z.string().min(1).max(200),
  assigneeId: z.string().uuid().optional(),
})
export type CreateTaskInput = z.infer<typeof createTaskSchema>

export const updateTaskSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  status: z.enum(['todo', 'doing', 'done']).optional(),
  assigneeId: z.string().uuid().nullable().optional(),
})
export type UpdateTaskInput = z.infer<typeof updateTaskSchema>

export const createProjectRoomSchema = z.object({
  name: z.string().min(1).max(200),
  memberIds: z.array(z.string().uuid()).min(1),
})
export type CreateProjectRoomInput = z.infer<typeof createProjectRoomSchema>
