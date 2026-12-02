import { describe, expect, it } from 'vitest'
import { Discussion, DiscussionMember, DiscussionPost } from '@antumi/protocol'
import { discussionActivity, discussionPostState } from './discussion-activity'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const member = DiscussionMember.parse({ id: id(1), conversationId: id(11), name: 'Reviewer', agent: 'codex', model: null, effort: null, role: '', status: 'working' })
const former = { ...member, id: id(2), name: 'Former member', status: 'idle' as const }
const group = Discussion.parse({ id: id(100), title: 'Group', topic: 'Check delivery', projectPaths: [], members: [member], formerMembers: [former], chairId: member.id, maxRounds: 3, anonymous: false, state: 'running', step: 'round', round: 1, lastRound: 1, createdAt: 0, updatedAt: 0, pinnedAt: null })
const post = (sequence: number, fields: Partial<DiscussionPost> = {}): DiscussionPost => DiscussionPost.parse({ id: id(1000 + sequence), discussionId: group.id, sequence, round: 1, memberId: member.id, kind: 'reply', text: '', mentions: [], state: 'done', error: null, createdAt: sequence, updatedAt: sequence, ...fields })

describe('group progress from real turns', () => {
  it('does not animate a historic completed or failed turn when the member works again', () => {
    expect(discussionPostState(post(1), member)).toBe('completed')
    expect(discussionPostState(post(2, { state: 'failed' }), member)).toBe('failed')
  })
  it('distinguishes active work, a request needing the user, and waiting to start', () => {
    const pending = post(3, { state: 'pending' })
    expect(discussionPostState(pending, member)).toBe('running')
    expect(discussionPostState(pending, { ...member, status: 'awaiting' })).toBe('awaiting')
    expect(discussionPostState(pending, { ...member, status: 'idle' })).toBe('queued')
    expect(discussionPostState(pending, undefined)).toBe('queued')
  })
  it('keeps 160 imported records bounded to one latest return per participating member', () => {
    const posts = Array.from({ length: 160 }, (_, i) => post(i + 1, { memberId: i % 2 ? former.id : member.id }))
    const activity = discussionActivity(group, posts)
    expect(activity.map(entry => entry.post.sequence)).toEqual([159, 160])
    expect(activity[1]?.member?.name).toBe('Former member')
    expect(posts).toHaveLength(160)
  })
  it('uses sequence order even if import times tie or input arrives unordered', () => {
    const newer = post(10, { createdAt: 0, state: 'pending' })
    const older = post(9, { createdAt: 100 })
    expect(discussionActivity(group, [newer, older])[0]?.state).toBe('running')
  })
  it('omits user messages and notices, keeps unknown former identities, and reads only this page', () => {
    expect(discussionActivity(group, [post(1, { kind: 'user', memberId: null }), post(2, { kind: 'notice' })])).toEqual([])
    const unknown = discussionActivity(group, [post(3, { memberId: id(88) })])
    expect(unknown).toHaveLength(1)
    expect(unknown[0]?.member).toBeUndefined()
    expect(discussionActivity(group, [])).toEqual([])
  })
})
