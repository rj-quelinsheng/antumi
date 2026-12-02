import type { Discussion, DiscussionMember, DiscussionPost } from '@antumi/protocol'
import type { LineState } from './delegation-particles'

export function discussionPostState(post: DiscussionPost, member: DiscussionMember | undefined): LineState {
  if (post.state === 'done') return 'completed'
  if (post.state === 'failed') return 'failed'
  return member?.status === 'awaiting' ? 'awaiting' : member?.status === 'working' ? 'running' : 'queued'
}

// Only the displayed page contributes records. Keep unfinished turns and the latest return per
// member; repeated imported replies must not turn a page into hundreds of animated cards.
export function discussionActivity(discussion: Discussion, posts: readonly DiscussionPost[]) {
  const latest = new Map<string, DiscussionPost>()
  for (const post of posts) {
    if (post.memberId === null || post.kind === 'notice' || post.kind === 'user') continue
    const previous = latest.get(post.memberId)
    if (!previous || post.sequence > previous.sequence) latest.set(post.memberId, post)
  }
  return [...latest.values()].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)).map(post => {
    const member = discussion.members.find(each => each.id === post.memberId) ?? discussion.formerMembers.find(each => each.id === post.memberId)
    return { id: post.id, createdAt: post.createdAt, state: discussionPostState(post, member), member, post }
  })
}
