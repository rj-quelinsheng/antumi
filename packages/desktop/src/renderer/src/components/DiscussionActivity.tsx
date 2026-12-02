import { useRef } from 'react'
import { memberLetter, type Discussion, type DiscussionPost } from '@antumi/protocol'
import { discussionActivity } from '../discussion-activity'
import { workedFor } from '../chat-tools'
import { t } from '../i18n'
import { agentLabel, messageTime, reasonText } from '../labels'
import { openMember } from './AgentRequests'
import { DelegationFanout } from './DelegationFanout'
import { AgentIcon, ChatIcon, CheckIcon, ClockIcon, WarningIcon } from './icons'
import { Spinner } from './Spinner'

// This is a view of group turns, not AgentCalls: no invented delegation or cancel/resume action.
export function DiscussionActivity({ discussion, posts, context }: { discussion: Discussion; posts: readonly DiscussionPost[]; context: readonly DiscussionPost[] }) {
  const root = useRef<HTMLDivElement>(null)
  const entries = discussionActivity(discussion, posts)
  if (!entries.length) return null
  const inspect = (post: DiscussionPost) => {
    const row = root.current?.closest('.discussion-list')?.querySelector<HTMLElement>(`[data-discussion-post="${post.sequence}"]`)
    if (!row) return
    row.tabIndex = -1
    row.focus({ preventScroll: true })
    row.scrollIntoView({ block: 'center', behavior: 'instant' })
  }
  return <div ref={root} className="discussion-activity">
    <p className="discussion-system">{t('DiscussionActivity.pageActivity')}</p>
    <DelegationFanout items={entries} callerName={t('DiscussionActivity.group')} label={t('DiscussionActivity.label')} timeLabel={t('DiscussionActivity.startedAt', { time: messageTime(entries[0]!.createdAt) })}>
      {entries.map(({ post, member, state }) => {
        const name = discussion.anonymous || !member ? t('DiscussionActivity.member', { letter: memberLetter(discussion, post.memberId!) ?? '?' }) : member.name
        const status = t(`AgentProfiles.${state}`)
        const question = context.findLast(each => each.kind === 'user' && each.sequence < post.sequence && (each.topic || (post.memberId !== null && each.mentions.includes(post.memberId))))
        const goal = question?.text || discussion.topic
        const error = post.error?.split('\n') ?? []
        const failed = reasonText(error[0] ?? '', error.slice(1).join('\n') || t('DiscussionActivity.failed'))
        return <article key={post.id} className="chat-delegation" data-state={state} data-active={state === 'running' || undefined} data-activity-post={post.sequence} aria-label={t('DiscussionActivity.card', { name })}>
          <header className="chat-delegation-recipient"><span className="chat-delegation-avatar" data-line-end="">{member && !discussion.anonymous ? <AgentIcon agent={member.agent} /> : <ChatIcon />}</span><strong>{name}</strong>{member && !discussion.anonymous && <span className="chat-delegation-model" title={t('DiscussionActivity.configuredModel')}>{[agentLabel(member.agent), member.model].filter(Boolean).join(' \u00b7 ')}</span>}<span className="chat-delegation-state" role="status">{state === 'running' ? <Spinner label={status} /> : state === 'completed' ? <CheckIcon /> : state === 'awaiting' || state === 'failed' ? <WarningIcon /> : <ClockIcon />}{status}</span></header>
          <p className="chat-delegation-goal" title={goal}>{goal}</p>
          {state === 'failed' ? <p className="chat-delegation-error">{failed}</p> : post.text.trim() ? <div className="chat-delegation-preview">{state === 'completed' ? <CheckIcon /> : <ChatIcon />}<p>{post.text}</p></div> : <p className="chat-delegation-hint">{state === 'awaiting' ? t('AgentProfiles.needsAttention') : state === 'running' ? t('AgentProfiles.workingHint') : state === 'queued' ? t('AgentProfiles.waitingToStart') : t('AgentProfiles.noResult')}</p>}
          <footer className="chat-delegation-footer"><span className="chat-delegation-meta">{post.state !== 'pending' && workedFor(Math.max(0, post.updatedAt - post.createdAt))}</span><div className="chat-delegation-actions"><button type="button" className="link-button" onClick={() => inspect(post)}>{t('AgentProfiles.details')}</button>{post.state === 'pending' && member && !discussion.anonymous && <button type="button" className="link-button" onClick={() => void openMember(member)}>{t('DiscussionActivity.execution')}</button>}</div></footer>
        </article>
      })}
    </DelegationFanout>
  </div>
}
