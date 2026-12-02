import { useShortcutHint } from '../keyboard-shortcuts'
import { localized, t, tr, useLocale } from '../i18n'
import { useChatTypeface } from '../chat-typeface'
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { checkDiscussionAction, checkDiscussionMention, checkEditDiscussionProjects, checkNewDiscussionTopic, checkRemoveDiscussionMember, currentTopic, MAX_DETAILS_LENGTH, memberLetter, researchRound, researchSteps, reviewRound, reviewSteps, stepwise, type ReviewStep, type Discussion, type DiscussionAction, type DiscussionMember, type DiscussionPost } from '@antumi/protocol'
import { openDiscussionDraft, openDiscussionDraftWith, openOverview, perform, selectDiscussion, selectTask, useCore, useDiscussionFormatsSupported, useDiscussionMembersSupported, useDiscussionProjectsSupported, useDiscussionTopicsSupported } from '../core-store'
import { archiveDiscussion, controlDiscussion, discussionProgress, EVERYONE, loadDiscussionPosts, loadDiscussionPage, mergePosts, newDiscussionTopic, removeDiscussionMember, setDiscussionProjects, MEMBER_STATUS_LABEL, mentionedMembers, postToDiscussion, renameDiscussion, useDiscussionPosts, useDiscussionPages, setDiscussionFollowing } from '../discussions'
import { agentLabel, messageTime, reasonText } from '../labels'
import { setPreference, usePreferences } from '../preferences'
import { ChatMarkdown } from './ChatMarkdown'
import { sendsMessage } from './ChatComposer'
import { DiscussionDot } from './DiscussionActions'
import { DiscussionActivity } from './DiscussionActivity'
import { DiscussionRequests, openMember } from './AgentRequests'
import { AgentIcon, CloseIcon, EnterIcon, PlayIcon, StopIcon } from './icons'
import { ProjectPicker, projectNames } from './ProjectPicker'
import { Spinner } from './Spinner'
import { TitleEditor } from './TitleEditor'
import { useDiscussionMentionMenu } from './DiscussionMentions'
import { AddMemberButton } from './DiscussionMemberForm'
import { ArchivedBar } from './ArchivedBar'
import { CopyButton } from './CopyButton'
import { ChatFind, useChatFindState } from './ChatFind'
import { askConfirm } from '../confirm-dialog'

const ACTIONS: Array<{ action: DiscussionAction; label: string; hint: string }> = localized(() => ([
  { action: 'pause', label: t('DiscussionView.pause'), hint: t('DiscussionView.pauseAfterThisRoundFinishes') },
  { action: 'resume', label: t('DiscussionView.continue'), hint: t('DiscussionView.resumeTheDiscussionFromWhereItStopped') },
  { action: 'nextRound', label: t('DiscussionView.anotherRound'), hint: t('DiscussionView.reviewEachOtherSViewsAgainThenSummarize') },
  { action: 'conclude', label: t('DiscussionView.summarizeNow'), hint: t('DiscussionView.askTheChairToSummarizeAfterThisRound') },
  { action: 'stop', label: t('DiscussionView.stop'), hint: t('DiscussionView.interruptCurrentSpeakersAndPause') }
]))

// A review's own words for the same actions: one more revision, and the latest draft as final.
const REVIEW_ACTIONS: Partial<Record<DiscussionAction, { label: string; hint: string }>> = localized(() => ({
  nextRound: { label: t('DiscussionView.reviseAgain'), hint: t('DiscussionView.reviseAgainHint') },
  conclude: { label: t('DiscussionView.finishWithWhatIsThere'), hint: t('DiscussionView.finishWithWhatIsThereHint') }
}))

// Research's: the report now, with the findings in.
const RESEARCH_ACTIONS: Partial<Record<DiscussionAction, { label: string; hint: string }>> = localized(() => ({
  conclude: { label: t('DiscussionView.reportNow'), hint: t('DiscussionView.reportNowHint') }
}))

const RESEARCH_STAGE: Record<'split' | 'research' | 'report', string> = localized(() => ({
  split: t('DiscussionView.researchSplit'),
  research: t('DiscussionView.researchResearch'),
  report: t('DiscussionView.researchReport')
}))

const STAGE_LABEL: Record<'draft' | 'review' | 'revise' | 'final', (version: number) => string> = localized(() => ({
  draft: (version: number) => t('DiscussionView.stageDraft', { version }),
  review: (version: number) => t('DiscussionView.stageReview', { version }),
  revise: (version: number) => t('DiscussionView.stageRevise', { version }),
  final: (version: number) => t('DiscussionView.stageFinal', { version })
}))

// What the composer's next send is: more on the topic now discussed, or a new one.
const SEND_MODES = localized(() => ([
  { topic: false, label: t('DiscussionView.continueDiscussion'), hint: t('DiscussionView.addThoughtsOrQuestionsToTheCurrentTopic') },
  { topic: true, label: t('DiscussionView.newTopic'), hint: t('DiscussionView.startANewTopicWithIndependentAnswersDiscussion') }
] as const))

const KIND_LABEL: Partial<Record<DiscussionPost['kind'], string>> = localized(() => ({ opening: t('DiscussionView.independentAnswer'), rebuttal: t('DiscussionView.response'), reply: t('DiscussionView.answerToYou'), summary: t('DiscussionView.summary') }))


// What a summary sums up: the topic it closes, and in how many of that topic's rounds.
type Topic = { text: string; rounds: number }

// The summary as a task's details, for the conclusion to be carried out.
async function taskFromSummary(discussion: Discussion, topic: string, summary: DiscussionPost): Promise<void> {
  const details = [t('DiscussionView.conclusionsFromGroupChat', { value1: discussion.title }), '', t('DiscussionView.discussionTopic'), topic, '', summary.text].join('\n').slice(0, MAX_DETAILS_LENGTH)
  const task = await perform((rpc) => rpc.call('tasks.create', { title: discussion.title, details, repos: discussion.projectPaths }))
  if (task) selectTask(task.id)
}

// A member's answer to the user as a task's details: what was asked, and what it answered. Named
// after the question, as the task is what it asked for.
async function taskFromReply(discussion: Discussion, member: DiscussionMember | undefined, question: DiscussionPost | undefined, reply: DiscussionPost): Promise<void> {
  const asked = question?.text.replace(/@\S+/g, '').trim() ?? ''
  const name = member?.name ?? t('DiscussionDraft.members')
  const title = (asked.split('\n').find((line) => line.trim()) ?? discussion.title).trim().slice(0, 80) || discussion.title
  const details = [t('DiscussionView.sAnswerToYouInGroupChat', { value1: discussion.title, name: name }), ...(asked ? ['', t('DiscussionView.yourQuestion'), asked] : []), '', t('DiscussionView.sAnswer', { name: name }), reply.text]
    .join('\n').slice(0, MAX_DETAILS_LENGTH)
  const task = await perform((rpc) => rpc.call('tasks.create', { title, details, repos: discussion.projectPaths }))
  if (task) selectTask(task.id)
}

const LEAVE_BLOCKER: Record<'too-few' | 'chair' | 'busy' | 'format', string> = localized(() => ({
  format: t('DiscussionView.aReviewKeepsItsMembers'),
  'too-few': t('DiscussionView.atLeast2MembersMustRemain'),
  chair: t('DiscussionView.theChairMustStayToWriteTheSummary'),
  busy: t('DiscussionView.theyAreStillSpeakingWaitUntilTheyFinish')
}))

// Takes a member out once the user agrees; what it said stays.
async function leave(discussion: Discussion, member: DiscussionMember): Promise<void> {
  if (await askConfirm({ message: t('DiscussionView.removeFromTheDiscussionTheirPostsWillBe', { value1: member.name }), confirm: t('ConfirmDialog.removeMember') })) await removeDiscussionMember(discussion.id, member.id)
}

function MemberChip({ member, chair, seat, onMention, leaveBlocker, onLeave }: {
  member: DiscussionMember
  chair: boolean
  // What a review calls it, author or reviewer, where the chair label would be.
  seat: string | null
  // Null where nothing can be said to it: the group is archived.
  onMention: (() => void) | null
  // Why it cannot leave now; leaving is offered only where the core takes it.
  leaveBlocker: string | null
  onLeave: (() => void) | null
}) {
  const status = MEMBER_STATUS_LABEL[member.status]
  return (
    <li className="discussion-member" data-status={member.status}>
      <button
        type="button"
        className="discussion-member-open"
        data-tooltip={t('DiscussionView.clickToViewToolCallsAndApprovalRequests', { value1: member.role ? t('DiscussionView.position', { value1: member.role }) : '' })}
        onClick={() => void openMember(member)}
      >
        <span className="discussion-member-mark"><AgentIcon agent={member.agent} /></span>
        <span className="discussion-member-name">{member.name}</span>
        {seat ? <span className="discussion-member-chair" data-seat={chair ? 'lead' : undefined}>{seat}</span> : chair && <span className="discussion-member-chair">{t('DiscussionView.chair')}</span>}
        <span className="discussion-member-status">
          {member.status === 'working' && <Spinner />}
          {status}
        </span>
      </button>
      {onMention && <button type="button" className="icon-button discussion-member-mention" aria-label={`@${member.name}`} data-tooltip={t('DiscussionView.askOnlyThem')} onClick={onMention}>@</button>}
      {onLeave && (
        <button
          type="button"
          className="icon-button discussion-member-leave"
          aria-label={t('DiscussionView.remove', { value1: member.name })}
          aria-disabled={leaveBlocker !== null}
          data-tooltip={leaveBlocker ?? t('DiscussionView.removeFromDiscussion')}
          onClick={() => { if (!leaveBlocker) onLeave() }}
        >
          <CloseIcon />
        </button>
      )}
    </li>
  )
}

// A member's face: its agent's mark, and its letter (A, B…) to tell two on the same agent apart.
function MemberFace({ member, letter }: { member: DiscussionMember | undefined; letter: string | null }) {
  return (
    <span className="discussion-face" aria-hidden="true">
      {member && <AgentIcon agent={member.agent} />}
      {letter && <span className="discussion-face-letter">{letter}</span>}
    </span>
  )
}

// chair: what to call the chair here, author in a review; null for anyone else.
function PostHead({ post, member, chair, left }: { post: DiscussionPost; member: DiscussionMember | undefined; chair: string | null; left: boolean }) {
  return (
    <div className="discussion-msg-head">
      <span className="discussion-msg-name">{member ? member.name : t('DiscussionView.removedMember')}</span>
      {left && <span className="discussion-tag">{t('DiscussionView.left')}</span>}
      {chair && <span className="discussion-tag" data-chair="">{chair}</span>}
      {post.stage === 'split' || post.stage === 'research' ? <span className="discussion-tag">{RESEARCH_STAGE[post.stage]}</span>
        : post.stage && post.stage !== 'final' ? <span className="discussion-tag">{STAGE_LABEL[post.stage](post.version ?? 1)}</span>
        : KIND_LABEL[post.kind] && post.kind !== 'summary' && <span className="discussion-tag">{KIND_LABEL[post.kind]}</span>}
      {member?.model && <span>{member.model}</span>}
      <span className="discussion-msg-time">{messageTime(post.createdAt)}</span>
    </div>
  )
}

// The user's words with the members it names standing out, as a chat app marks an @.
function MentionedText({ text, names }: { text: string; names: readonly string[] }) {
  const tags = [EVERYONE, ...names].map((name) => `@${name}`).sort((a, b) => b.length - a.length)
  const pattern = new RegExp(`(${tags.map((tag) => tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`)
  return <>{text.split(pattern).map((part, index) => (tags.includes(part) ? <span key={index} className="discussion-at">{part}</span> : part))}</>
}

function UserPost({ text, names = [], markdown = false, sequence }: { text: string; names?: readonly string[]; markdown?: boolean; sequence?: number }) {
  return (
    <div className="discussion-msg" data-mine="" data-discussion-post={sequence}>
      <span className="discussion-face discussion-face-me" aria-hidden="true">{t('DiscussionView.me')}</span>
      <div className="discussion-msg-body">
        <div className="discussion-bubble">{markdown ? <ChatMarkdown text={text} /> : <MentionedText text={text} names={names} />}</div>
        <PostActions text={text} />
      </div>
    </div>
  )
}

// A post that failed: the reason as the app words it, and what the agent said, where core kept it.
function FailedPost({ error }: { error: string | null }) {
  const [reason = '', ...said] = (error ?? '').split('\n')
  const detail = said.join('\n').trim()
  return (
    <div className="discussion-post-failed">
      <p>{tr('DiscussionView.couldNotPostThisTime', { value1: reasonText(reason, reason || t('DiscussionView.unknownReason')) })}</p>
      {detail && <p className="discussion-post-failed-detail">{detail}</p>}
    </div>
  )
}

function PendingPost({ member }: { member: DiscussionMember | undefined }) {
  if (member?.status === 'awaiting') {
    return <span className="discussion-typing">{t('DiscussionView.awaitingBelow')}</span>
  }
  return <span className="discussion-typing" role="status">{tr('DiscussionView.thinking', { value1: <i />, value2: <i />, value3: <i /> })}</span>
}

// One post, as a chat app lays a group out: a member's on the left, its face beside a bubble under
// its name; the user's on the right; Antumi's own notes in the middle; the summary as a card.
function Post({ post, discussion, topic, question }: { post: DiscussionPost; discussion: Discussion; topic: Topic; question?: DiscussionPost }) {
  if (post.kind === 'notice') return <p className="discussion-system" data-discussion-post={post.sequence}>{post.text}</p>
  if (post.kind === 'user') {
    return <UserPost text={post.text} names={discussion.members.map((member) => member.name)} sequence={post.sequence} />
  }
  // A member that has left still answers for what it said, under its name and letter.
  const current = discussion.members.find((each) => each.id === post.memberId)
  const member = current ?? discussion.formerMembers.find((each) => each.id === post.memberId)
  const summary = post.kind === 'summary' && post.state === 'done'
  if (summary && post.stage === 'final' && discussion.format === 'review') return <FinalDraft post={post} discussion={discussion} member={member} topic={topic} />
  return (
    <article className="discussion-msg" data-kind={post.kind} data-state={post.state} data-discussion-post={post.sequence}>
      <MemberFace member={member} letter={post.memberId ? memberLetter(discussion, post.memberId) : null} />
      <div className="discussion-msg-body">
        <PostHead post={post} member={member} chair={member !== undefined && member.id === discussion.chairId ? (discussion.format === 'review' ? t('DiscussionView.author') : t('DiscussionView.chair')) : null} left={member !== undefined && current === undefined} />
        {summary ? (
          <div className="discussion-bubble discussion-summary">
            <div className="discussion-summary-head">{discussion.format === 'research' ? t('DiscussionView.researchReportTitle') : t('DiscussionView.discussionSummary')}</div>
            <div className="discussion-summary-body"><ChatMarkdown text={post.text} /></div>
            <div className="discussion-summary-foot">
              {discussion.format === 'research'
                ? <button type="button" className="link-button" onClick={() => openDiscussionDraftWith(discussion, t('DiscussionView.discussThisReportTopic', { text: post.text }), 'roundtable')}>{t('DiscussionView.discussThisReport')}</button>
                : <span>{tr('DiscussionView.membersRounds', { value1: discussion.members.length, value2: topic.rounds })}</span>}
              <span className="discussion-summary-actions">
                <DraftFromThis discussion={discussion} text={post.text} />
                <button type="button" className="link-button" onClick={() => void taskFromSummary(discussion, topic.text, post)}>{t('DiscussionView.createTaskFromConclusions')}</button>
              </span>
            </div>
          </div>
        ) : (
          <div className="discussion-bubble" data-failed={post.state === 'failed' || undefined}>
            {post.state === 'pending' ? <PendingPost member={member} /> : (
              <>
                {post.text && <ChatMarkdown text={post.text} />}
                {post.state === 'failed' && <FailedPost error={post.error} />}
                {post.stage === 'review' && post.verdict && <ReviewVerdict verdict={post.verdict} />}
              </>
            )}
            {post.kind === 'reply' && post.state === 'done' && post.text.trim() && (
              <div className="discussion-reply-foot">
                <button type="button" className="link-button" onClick={() => void taskFromReply(discussion, member, question, post)}>{t('DiscussionView.createTaskFromAnswer')}</button>
              </div>
            )}
          </div>
        )}
        {post.state !== 'pending' && <PostActions text={post.text} />}
      </div>
    </article>
  )
}

// From a conclusion or a report to a document: the same members draft it in a review, where core
// runs one.
function DraftFromThis({ discussion, text }: { discussion: Discussion; text: string }) {
  if (!useDiscussionFormatsSupported()) return null
  return <button type="button" className="link-button" onClick={() => openDiscussionDraftWith(discussion, t('DiscussionView.draftFromThisTopic', { text }), 'review')}>{t('DiscussionView.draftFromThis')}</button>
}

function ReviewVerdict({ verdict, label }: { verdict: 'pass' | 'change'; label?: string }) {
  return <span className="discussion-verdict" data-verdict={verdict}>{label ?? (verdict === 'pass' ? t('DiscussionView.verdictPass') : t('DiscussionView.verdictChange'))}</span>
}

// A review's end: the author's latest draft, whether every reviewer passed it, and what to do with it.
function FinalDraft({ post, discussion, member, topic }: { post: DiscussionPost; discussion: Discussion; member: DiscussionMember | undefined; topic: Topic }) {
  const version = post.version ?? 1
  const reviewers = discussion.members.filter((each) => each.id !== discussion.chairId).length
  return (
    <article className="discussion-msg" data-kind="summary" data-state={post.state} data-discussion-post={post.sequence}>
      <MemberFace member={member} letter={post.memberId ? memberLetter(discussion, post.memberId) : null} />
      <div className="discussion-msg-body">
        <PostHead post={post} member={member} chair={t('DiscussionView.author')} left={false} />
        <div className="discussion-bubble discussion-summary">
          <div className="discussion-summary-head">{STAGE_LABEL.final(version)}</div>
          <div className="discussion-final-status">
            <ReviewVerdict verdict={post.verdict ?? 'change'} label={post.verdict === 'pass' ? t('DiscussionView.allReviewersPassed', { count: reviewers }) : t('DiscussionView.notPassed')} />
            <span>{t('DiscussionView.revisedTimes', { count: version - 1 })}</span>
          </div>
          <div className="discussion-summary-body"><ChatMarkdown text={post.text} /></div>
          <div className="discussion-summary-foot">
            <button type="button" className="link-button" onClick={() => openDiscussionDraftWith(discussion, t('DiscussionView.discussThisDraftTopic', { text: post.text }), 'roundtable')}>{t('DiscussionView.discussThisDraft')}</button>
            <button type="button" className="link-button" onClick={() => void taskFromSummary(discussion, topic.text, post)}>{t('DiscussionView.createTaskFromDraft')}</button>
          </div>
        </div>
        <PostActions text={post.text} />
      </div>
    </article>
  )
}

// A review's steps, from the first draft to the final one, with where it stands now.
function ReviewProgress({ discussion, posts }: { discussion: Discussion; posts: readonly DiscussionPost[] }) {
  const steps = reviewSteps(discussion, posts)
  const label = (step: ReviewStep) => step.stage === 'final' ? (step.version > 0 ? STAGE_LABEL.final(step.version) : t('DiscussionView.stageFinalTodo')) : STAGE_LABEL[step.stage](step.version)
  return (
    <ol className="discussion-steps" aria-label={t('DiscussionView.reviewProgress')}>
      {steps.map((step, index) => (
        <li key={`${step.stage}:${step.version}:${index}`} className="discussion-step" data-state={step.state}>
          {step.state === 'current' && <Spinner />}
          {label(step)}
          {step.stage === 'review' && step.state !== 'todo' && <span className="discussion-step-note">{step.state === 'done' ? (step.verdict === 'pass' ? t('DiscussionView.passedCount', { passed: step.passed, total: step.total }) : t('DiscussionView.changeCount', { count: step.total - step.passed, total: step.total })) : t('DiscussionView.passedSoFar', { passed: step.passed, total: step.total })}</span>}
          {step.stage === 'final' && step.verdict === 'change' && <span className="discussion-step-note">{t('DiscussionView.notPassed')}</span>}
        </li>
      ))}
    </ol>
  )
}

// Research's three steps with how far each got.
function ResearchProgress({ discussion, posts }: { discussion: Discussion; posts: readonly DiscussionPost[] }) {
  return (
    <ol className="discussion-steps" aria-label={t('DiscussionView.researchProgress')}>
      {researchSteps(discussion, posts).map((step) => (
        <li key={step.stage} className="discussion-step" data-state={step.state}>
          {step.state === 'current' && <Spinner />}
          {RESEARCH_STAGE[step.stage]}
          {step.stage === 'research' && step.state !== 'todo' && <span className="discussion-step-note">{step.done}/{step.total}</span>}
        </li>
      ))}
    </ol>
  )
}

// Research's posts by step: the split, the findings side by side as they were written each on
// their own, then the report.
function ResearchRounds({ discussion, posts, context = posts }: { discussion: Discussion; posts: readonly DiscussionPost[]; context?: readonly DiscussionPost[] }) {
  const sideBySide = usePreferences((p) => p.discussionSideBySide)
  const rounds = new Map<number, DiscussionPost[]>()
  for (const post of posts) rounds.set(post.round, [...(rounds.get(post.round) ?? []), post])
  const topic = { text: discussion.topic, rounds: 0 }
  return (
    <>
      {[...rounds].map(([round, list]) => {
        const stage = researchRound(Math.max(round, 1))
        const findings = stage === 'research' ? list.filter((post) => post.stage === 'research') : []
        const rest = list.filter((post) => !findings.includes(post))
        return (
          <section key={round} className="discussion-round" aria-label={RESEARCH_STAGE[stage]}>
            <div className="discussion-system">{RESEARCH_STAGE[stage]}{stage === 'research' && ` · ${t('DiscussionView.reviewedAlone')}`}{findings.length > 1 && (
              <button type="button" className="link-button" aria-pressed={sideBySide} onClick={() => setPreference('discussionSideBySide', !sideBySide)}>
                {sideBySide ? t('DiscussionView.viewSequentially') : t('DiscussionView.compareSideBySide')}
              </button>
            )}</div>
            {findings.length > 0 && (
              <div className="discussion-openings" data-side-by-side={(sideBySide && findings.length > 1) || undefined}>
                {findings.map((post) => <Post key={post.id} post={post} discussion={discussion} topic={topic} />)}
              </div>
            )}
            {rest.map((post) => <Post key={post.id} post={post} discussion={discussion} topic={topic} question={post.kind === 'reply' ? askedOf(context, post) : undefined} />)}
          </section>
        )
      })}
    </>
  )
}

// A review's posts by round, each opened by what the round is; reviews of one draft side by side,
// as they were written each on their own.
function ReviewRounds({ discussion, posts, context = posts }: { discussion: Discussion; posts: readonly DiscussionPost[]; context?: readonly DiscussionPost[] }) {
  const sideBySide = usePreferences((p) => p.discussionSideBySide)
  const rounds = new Map<number, DiscussionPost[]>()
  for (const post of posts) rounds.set(post.round, [...(rounds.get(post.round) ?? []), post])
  const topic = { text: discussion.topic, rounds: 0 }
  return (
    <>
      {[...rounds].map(([round, list]) => {
        const { stage, version } = reviewRound(Math.max(round, 1))
        const reviews = stage === 'review' ? list.filter((post) => post.stage === 'review') : []
        const rest = list.filter((post) => !reviews.includes(post))
        return (
          <section key={round} className="discussion-round" aria-label={STAGE_LABEL[stage](version)}>
            {round > 0 && (
              <div className="discussion-system">{STAGE_LABEL[stage](version)}{stage === 'review' && ` · ${t('DiscussionView.reviewedAlone')}`}{reviews.length > 1 && (
                <button type="button" className="link-button" aria-pressed={sideBySide} onClick={() => setPreference('discussionSideBySide', !sideBySide)}>
                  {sideBySide ? t('DiscussionView.viewSequentially') : t('DiscussionView.compareSideBySide')}
                </button>
              )}</div>
            )}
            {reviews.length > 0 && (
              <div className="discussion-openings" data-side-by-side={(sideBySide && reviews.length > 1) || undefined}>
                {reviews.map((post) => <Post key={post.id} post={post} discussion={discussion} topic={topic} />)}
              </div>
            )}
            {rest.map((post) => (
              <Fragment key={post.id}>
                {post.stage === 'final' && <p className="discussion-system">{post.verdict === 'pass' ? t('DiscussionView.allPassedFinal', { version: post.version ?? 1 }) : t('DiscussionView.finalWithoutPass', { version: post.version ?? 1 })}</p>}
                <Post post={post} discussion={discussion} topic={topic} question={post.kind === 'reply' ? askedOf(context, post) : undefined} />
              </Fragment>
            ))}
          </section>
        )
      })}
    </>
  )
}

// Under a post, on hover as under a chat reply: copying what was said, as Markdown for a member's.
function PostActions({ text }: { text: string }) {
  if (!text.trim()) return null
  return <div className="discussion-msg-actions"><CopyButton text={text} label={t('DiscussionView.copyPost')} /></div>
}

// What a member's reply answers: the user's latest post before it that named the member.
function askedOf(posts: readonly DiscussionPost[], reply: DiscussionPost): DiscussionPost | undefined {
  return posts.findLast((post) => post.kind === 'user' && post.sequence < reply.sequence && reply.memberId !== null && post.mentions.includes(reply.memberId))
}

// Posts by round, each opened by a note in the middle. The first round's independent answers go one
// after another, or side by side to compare them; the summary is announced by who gives it. A new
// topic the user moved the group on to opens its first round, and its rounds count from there.
function Rounds({ discussion, posts, context = posts }: { discussion: Discussion; posts: readonly DiscussionPost[]; context?: readonly DiscussionPost[] }) {
  const sideBySide = usePreferences((p) => p.discussionSideBySide)
  const rounds = new Map<number, DiscussionPost[]>()
  for (const post of posts) rounds.set(post.round, [...(rounds.get(post.round) ?? []), post])
  const chair = discussion.members.find((member) => member.id === discussion.chairId)
  const moves = context.filter((post) => post.topic)
  return (
    <>
      {[...rounds].map(([round, list]) => {
        const moved = list.find((post) => post.topic)
        const since = moves.findLast((post) => post.round <= round)
        const shown = round - (since ? since.round - 1 : 0)
        const topic = { text: currentTopic(discussion, since ? [since] : []), rounds: shown }
        const openings = list.filter((post) => post.kind === 'opening')
        const rest = list.filter((post) => post.kind !== 'opening' && !post.topic)
        const what = openings.length > 0 ? t('DiscussionView.independentAnswersHiddenFromEachOther') : list.some((post) => post.kind === 'rebuttal') ? t('DiscussionView.mutualResponses') : null
        return (
          <section key={round} className="discussion-round" aria-label={round === 0 ? t('DiscussionView.opening') : t('DiscussionView.round', { shown: shown })}>
            {moved && <>
              <p className="discussion-system">{t('DiscussionView.newTopic')}</p>
              <UserPost text={moved.text} markdown />
            </>}
            {round > 0 && (
              <div className="discussion-system">{tr('DiscussionView.round_897', { shown: shown, value2: what && ` · ${what}`, value3: openings.length > 1 && (
                  <button type="button" className="link-button" aria-pressed={sideBySide} onClick={() => setPreference('discussionSideBySide', !sideBySide)}>
                    {sideBySide ? t('DiscussionView.viewSequentially') : t('DiscussionView.compareSideBySide')}
                  </button>
                ) })}</div>
            )}
            {openings.length > 0 && (
              <div className="discussion-openings" data-side-by-side={(sideBySide && openings.length > 1) || undefined}>
                {openings.map((post) => <Post key={post.id} post={post} discussion={discussion} topic={topic} />)}
              </div>
            )}
            {rest.map((post) => (
              <Fragment key={post.id}>
                {post.kind === 'summary' && <p className="discussion-system">{tr('DiscussionView.discussionEnded', { value1: chair ? t('DiscussionView.summary_901', { value1: chair.name }) : t('DiscussionView.summary') })}</p>}
                <Post post={post} discussion={discussion} topic={topic} question={post.kind === 'reply' ? askedOf(context, post) : undefined} />
              </Fragment>
            ))}
          </section>
        )
      })}
    </>
  )
}

const HISTORY_PAGE = 40
const HISTORY_LIMIT = 160

const PagedDiscussionPosts = memo(function PagedDiscussionPosts({ discussion, posts, context }: { discussion: Discussion; posts: readonly DiscussionPost[]; context: readonly DiscussionPost[] }) {
  useLocale(state => state.locale)
  const all = useMemo(() => mergePosts(context, posts), [context, posts])
  return <>
    {discussion.format === 'review' ? <ReviewRounds discussion={discussion} posts={posts} context={all} /> : discussion.format === 'research' ? <ResearchRounds discussion={discussion} posts={posts} context={all} /> : <Rounds discussion={discussion} posts={posts} context={all} />}
    <DiscussionActivity discussion={discussion} posts={posts} context={all} />
  </>
})

const PagedDiscussionHistory = memo(function PagedDiscussionHistory({ discussion, list, query, follow }: { discussion: Discussion; list: RefObject<HTMLDivElement | null>; query: string; follow: (value: boolean) => void }) {
  useLocale(state => state.locale)
  const page = useDiscussionPages(all => all[discussion.id])
  const restore = useRef<{ sequence: string; offset: number } | 'latest' | null>(null)
  const previousTop = useRef(0)
  const navigate = useCallback(async (direction: 'latest' | 'earlier' | 'newer') => {
    const element = list.current
    if (!element || useDiscussionPages.getState()[discussion.id]?.loading) return
    follow(false)
    if (direction === 'latest') restore.current = 'latest'
    else {
      const top = element.getBoundingClientRect().top
      const anchor = [...element.querySelectorAll<HTMLElement>('[data-discussion-post]')].find(row => row.getBoundingClientRect().bottom > top)
      if (anchor) restore.current = { sequence: anchor.dataset.discussionPost!, offset: anchor.getBoundingClientRect().top - top }
    }
    if (!await loadDiscussionPage(discussion.id, direction, query)) restore.current = null
  }, [discussion.id, list, query, follow])
  useEffect(() => {
    const timer = setTimeout(() => {
      const current = useDiscussionPages.getState()[discussion.id]
      if (!current || current.query !== query) { follow(false); restore.current = 'latest'; void loadDiscussionPage(discussion.id, 'latest', query) }
    }, query ? 200 : 0)
    return () => clearTimeout(timer)
  }, [discussion.id, query, follow])
  useLayoutEffect(() => {
    const element = list.current
    if (!element || !page || page.loading || !restore.current) return
    if (restore.current === 'latest') { element.scrollTop = element.scrollHeight; follow(!query && !page.hasNewer) }
    else {
      const anchor = element.querySelector<HTMLElement>(`[data-discussion-post="${restore.current.sequence}"]`)
      if (anchor) element.scrollTop += anchor.getBoundingClientRect().top - element.getBoundingClientRect().top - restore.current.offset
    }
    previousTop.current = element.scrollTop
    restore.current = null
  }, [page, list, query, follow])
  useEffect(() => {
    const element = list.current
    if (!element) return
    previousTop.current = element.scrollTop
    const scroll = () => {
      const upwards = element.scrollTop < previousTop.current
      previousTop.current = element.scrollTop
      if (upwards && element.scrollTop < 120 && page?.hasEarlier && !page.loading && !page.failed) void navigate('earlier')
    }
    element.addEventListener('scroll', scroll)
    return () => element.removeEventListener('scroll', scroll)
  }, [page, list, navigate])
  return <>
    {page?.hasEarlier && <p className="discussion-system"><button className="link-button" type="button" disabled={page.loading} onClick={() => void navigate('earlier')}>{t('DiscussionView.earlierMessagesPage')}</button></p>}
    {query && <p className="discussion-system">{t('DiscussionView.pagedSearch')}</p>}
    {page?.failed && <p className="discussion-system"><button className="link-button" type="button" onClick={() => void navigate('latest')}>{t('DiscussionView.retryHistory')}</button></p>}
    {(!page || page.loading) && <p className="muted" role="status">{tr('DiscussionView.loadingPosts', { value1: <Spinner /> })}</p>}
    {page && !page.hasEarlier && !query && <UserPost text={discussion.topic} markdown />}
    {page && <PagedDiscussionPosts discussion={discussion} posts={page.posts} context={page.context} />}
    {page?.hasNewer && <p className="discussion-system">
      <button className="link-button" type="button" disabled={page.loading} onClick={() => void navigate('newer')}>{t('DiscussionView.newerMessages')}</button>
      {' '}<button className="link-button" type="button" disabled={page.loading} onClick={() => void navigate('latest')}>{t('DiscussionView.backToLatest')}</button>
    </p>}
  </>
})

const DiscussionHistory = memo(function DiscussionHistory({ discussion, posts, list, finding, follow }: { discussion: Discussion; posts: readonly DiscussionPost[] | undefined; list: RefObject<HTMLDivElement | null>; finding: boolean; follow: (value: boolean) => void }) {
  useLocale((state) => state.locale)
  const [endingAt, setEndingAt] = useState<number | null>(null)
  const [limit, setLimit] = useState(HISTORY_PAGE)
  const restore = useRef<{ height: number; top: number } | 'latest' | null>(null)
  const endIndex = endingAt === null ? -1 : posts?.findIndex((post) => post.sequence > endingAt) ?? -1
  const end = endIndex < 0 ? posts?.length ?? 0 : endIndex
  const start = Math.max(0, end - limit)
  const shown = finding ? posts : posts?.slice(start, end)
  useLayoutEffect(() => {
    const element = list.current
    if (element && restore.current) {
      element.scrollTop = restore.current === 'latest' ? element.scrollHeight : restore.current.top + element.scrollHeight - restore.current.height
      restore.current = null
    }
  }, [endingAt, limit, list])
  const earlier = () => {
    const element = list.current
    if (!posts || !element || start === 0) return
    restore.current = { height: element.scrollHeight, top: element.scrollTop }
    follow(false)
    setEndingAt(posts[Math.max(0, end - (limit >= HISTORY_LIMIT ? HISTORY_PAGE : 0) - 1)]!.sequence)
    setLimit(Math.min(HISTORY_LIMIT, limit + HISTORY_PAGE))
  }
  const latest = () => {
    restore.current = 'latest'
    follow(true)
    setEndingAt(null)
    setLimit(HISTORY_PAGE)
  }
  return <>
    {!finding && start > 0 && <p className="discussion-system"><button className="link-button" type="button" onClick={earlier}>{t('DiscussionView.earlierMessages', { count: start })}</button></p>}
    {(finding || start === 0) && <UserPost text={discussion.topic} markdown />}
    {shown ? discussion.format === 'review' ? <ReviewRounds discussion={discussion} posts={shown} context={posts} /> : discussion.format === 'research' ? <ResearchRounds discussion={discussion} posts={shown} context={posts} /> : <Rounds discussion={discussion} posts={shown} context={posts} /> : <p className="muted">{tr('DiscussionView.loadingPosts', { value1: <Spinner /> })}</p>}
    {shown && !finding && <DiscussionActivity discussion={discussion} posts={shown} context={posts ?? shown} />}
    {!finding && endingAt !== null && <p className="discussion-system">
      {end < (posts?.length ?? 0) && <button className="link-button" type="button" onClick={() => {
        follow(false)
        setEndingAt(posts![Math.min(posts!.length, end + HISTORY_PAGE) - 1]!.sequence)
      }}>{t('DiscussionView.newerMessages')}</button>}
      {' '}<button className="link-button" type="button" onClick={latest}>{t('DiscussionView.backToLatest')}</button>
    </p>}
  </>
})

export function DiscussionView({ id }: { id: string }) {
  const sendLabel = useShortcutHint('send-message', t('ChatComposer.send'))
  const discussion = useCore((s) => s.discussions[id])
  const posts = useDiscussionPosts((all) => all[id])
  const paged = useCore(s => s.rpc?.features.includes('discussion-post-pages') ?? false)
  const width = usePreferences((s) => s.chatWidth)
  const typeface = useChatTypeface()
  const [renaming, setRenaming] = useState(false)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  // The next send moves the group on to a new topic rather than adding to this one.
  const [asTopic, setAsTopic] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const mentionMenu = useDiscussionMentionMenu({ text, setText, members: asTopic ? [] : discussion?.members ?? [], input })
  const topicsSupported = useDiscussionTopicsSupported()
  // An archived group is read-only until it is taken out again.
  const archived = (discussion?.archivedAt ?? null) !== null
  // Archived before it loaded is not archived just now.
  const membersEditable = useDiscussionMembersSupported() && !archived && !stepwise(discussion?.format)
  // A group begun without projects has none to change.
  const projectsEditable = useDiscussionProjectsSupported() && (discussion?.projectPaths.length ?? 0) > 0 && !archived
  const projectsBlocked = discussion ? checkEditDiscussionProjects(discussion) !== null : true
  const list = useRef<HTMLDivElement>(null)
  const view = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const find = useChatFindState(id)
  const findOpened = useCallback(() => { pinned.current = false }, [])
  const follow = useCallback((value: boolean) => { pinned.current = value; setDiscussionFollowing(id, value) }, [id])

  useEffect(() => { if (!posts) void loadDiscussionPosts(id) }, [id, posts])
  // Follows new posts while the user is at the bottom; leaves them be once they scroll up.
  useLayoutEffect(() => {
    const element = list.current
    if (element && !find.open && pinned.current) element.scrollTop = element.scrollHeight
  }, [posts, find.open])

  if (!discussion) return null
  const mentions = asTopic ? [] : mentionedMembers(text, discussion.members)
  const busyNamed = discussion.members.filter((member) => mentions.includes(member.id) && member.status !== 'idle')
  const topicBlocked = checkNewDiscussionTopic(discussion) !== null
  const review = discussion.format === 'review'
  const research = discussion.format === 'research'
  const steps = stepwise(discussion.format)
  // In a review names wait until nothing is out, so no reviewer sees another's review.
  const mentionBlocked = mentions.length > 0 && checkDiscussionMention(discussion) !== null
  const canSend = !busy && text.trim() !== '' && busyNamed.length === 0 && !mentionBlocked && !(asTopic && topicBlocked)
  const chairId = discussion.chairId

  const act = async (action: DiscussionAction) => {
    setBusy(true)
    await controlDiscussion(id, action)
    setBusy(false)
  }
  // The input empties as the words go, as a chat app's does; refused, they come back, unless
  // something new was typed meanwhile.
  const send = async () => {
    if (!canSend) return
    const said = text.trim()
    setBusy(true)
    setText('')
    pinned.current = true
    const sent = asTopic ? await newDiscussionTopic(id, said) : await postToDiscussion(id, said, mentions)
    setBusy(false)
    if (sent) setAsTopic(false)
    else setText((current) => current || said)
  }
  const mention = (member: DiscussionMember) => {
    const tag = `@${member.name} `
    setText((current) => (current.includes(`@${member.name}`) ? current : `${tag}${current}`))
    input.current?.focus()
  }

  return (
    <section className="detail terminal-view discussion-view" aria-label={t('DiscussionView.groupChat', { value1: discussion.title })}>
      <header className="detail-header conversation-header">
        <DiscussionDot discussion={discussion} />
        <div className="header-meta">
          {renaming
            ? <TitleEditor title={discussion.title} label={t('DiscussionView.groupChatTitle')} onSave={(title) => void renameDiscussion(id, title)} onDone={() => setRenaming(false)} />
            : <button type="button" className="terminal-view-title conversation-title" title={t('ConversationView.clickToRename', { value1: discussion.title })} onClick={() => setRenaming(true)}>{discussion.title}</button>}
          <span className="muted">（{discussion.members.length}）</span>
          {steps && <span className="discussion-format">{research ? t('discussionFormats.research') : t('discussionFormats.review')}</span>}
          <span className="muted">{discussionProgress(discussion)}</span>
          {!projectsEditable && discussion.projectPaths.length > 0 && <span className="muted" title={discussion.projectPaths.join('\n')}>{projectNames(discussion.projectPaths)}</span>}
          {discussion.anonymous && <span className="muted">{t('DiscussionView.anonymousPeerReview')}</span>}
          {archived && <span className="archived-tag">{t('ConversationList.archived')}</span>}
        </div>
        <div className="toolbar">
          {ACTIONS.filter(({ action }) => !archived && checkDiscussionAction(discussion, action) === null).map((each) => ({ ...each, ...(review ? REVIEW_ACTIONS[each.action] : research ? RESEARCH_ACTIONS[each.action] : {}) })).map(({ action, label, hint }) => (
            <button key={action} type="button" className="button discussion-action" data-tooltip={hint} disabled={busy} onClick={() => void act(action)}>
              {action === 'resume' && <PlayIcon />}
              {action === 'stop' && <StopIcon />}
              {label}
            </button>
          ))}
          <button type="button" className="button discussion-action" data-tooltip={t('DiscussionView.startAnotherGroupChatWithTheseMembersProjects')} onClick={() => openDiscussionDraft(discussion)}>{t('DiscussionView.newGroupWithSameMembers')}</button>
          <span className="toolbar-separator" aria-hidden="true" />
          <button type="button" className="tool-button" aria-label={t('BackdropPicker.close')} data-tooltip={t('BackdropPicker.close')} onClick={openOverview}><CloseIcon /></button>
        </div>
      </header>
      <div className="terminal-body">
        <div ref={view} className="chat-view discussion-body" data-width={width} {...typeface}>
          <ChatFind key={id} state={find} scope={view} container={list} onOpen={findOpened} />
          <ul className="discussion-members" aria-label={t('DiscussionDraft.members')}>
            {discussion.members.map((member) => {
              const blocked = checkRemoveDiscussionMember(discussion, member.id)
              return (
                <MemberChip
                  key={member.id}
                  member={member}
                  chair={member.id === chairId}
                  seat={review ? (member.id === chairId ? t('DiscussionView.author') : t('DiscussionView.reviewer')) : research ? (member.id === chairId ? t('DiscussionView.chair') : t('DiscussionView.researcher')) : null}
                  onMention={archived ? null : () => mention(member)}
                  leaveBlocker={blocked === null || blocked === 'full' ? null : LEAVE_BLOCKER[blocked]}
                  onLeave={membersEditable ? () => void leave(discussion, member) : null}
                />
              )
            })}
            {membersEditable && <AddMemberButton discussion={discussion} />}
            {projectsEditable && (
              <li className="discussion-projects" data-tooltip={projectsBlocked ? t('DiscussionView.waitUntilThisRoundEndsToChangeProjects') : t('DiscussionView.theFirstProjectIsFixedOtherProjectsCan')} data-tooltip-align="start">
                <ProjectPicker
                  projects={discussion.projectPaths.map((path) => ({ path, worktreePath: null }))}
                  primaryLocked
                  locked={projectsBlocked}
                  onChange={(paths) => void setDiscussionProjects(id, paths)}
                />
              </li>
            )}
          </ul>
          {review && posts && <ReviewProgress discussion={discussion} posts={posts} />}
          {research && posts && <ResearchProgress discussion={discussion} posts={posts} />}
          <div
            ref={list}
            className="chat-list discussion-list"
            onScroll={(event) => {
              const element = event.currentTarget
              pinned.current = !find.open && element.scrollHeight - element.scrollTop - element.clientHeight < 48
              if (paged) setDiscussionFollowing(id, pinned.current)
            }}
          >
            {paged ? <PagedDiscussionHistory key={id} discussion={discussion} list={list} query={find.query.trim().slice(0, 256)} follow={follow} /> : <DiscussionHistory key={id} discussion={discussion} posts={posts} list={list} finding={find.open} follow={follow} />}
          </div>
          <div className="chat-dock">
            {!archived && <DiscussionRequests discussion={discussion} />}
            {archived && <ArchivedBar what={t('DiscussionView.groupChat_910')} onRestore={() => archiveDiscussion(id, false)} />}
            <div className="chat-input-card" data-working={busy || undefined} hidden={archived}>
              {mentionMenu.menu}
              <textarea
                ref={input}
                className="chat-input"
                rows={2}
                value={text}
                aria-label={t('DiscussionView.posts')}
                placeholder={review
                  ? discussion.state === 'done' || discussion.state === 'paused' ? t('DiscussionView.reviewComposerStopped') : t('DiscussionView.reviewComposerRunning')
                  : research
                  ? discussion.state === 'done' || discussion.state === 'paused' ? t('DiscussionView.researchComposerStopped') : t('DiscussionView.researchComposerRunning')
                  : asTopic
                  ? t('DiscussionView.writeANewTopicIndependentAnswersUpTo', { value1: discussion.maxRounds })
                  : discussion.state === 'done' || discussion.state === 'paused'
                  ? t('DiscussionView.addThoughtsOrQuestionsForAnotherRoundMember')
                  : t('DiscussionView.addANoteForEveryoneToSeeNext')}
                {...mentionMenu.inputProps}
                onChange={(event) => {
                  setText(event.target.value)
                  mentionMenu.track(event.target)
                }}
                onKeyDown={(event) => {
                  if (mentionMenu.onKeyDown(event)) return
                  if (!sendsMessage(event)) return
                  event.preventDefault()
                  void send()
                }}
              />
              <div className="chat-options">
                {topicsSupported && !steps && (
                  <div className="segmented discussion-send-mode" role="radiogroup" aria-label={t('DiscussionView.sentMessages')}>
                    {SEND_MODES.map(({ topic, label, hint }) => {
                      const blocked = topic && topicBlocked && !asTopic
                      return (
                        <button
                          key={label}
                          type="button"
                          role="radio"
                          aria-checked={asTopic === topic}
                          aria-disabled={blocked || undefined}
                          disabled={busy}
                          data-tooltip={blocked ? t('DiscussionView.membersAreStillSpeakingPauseOrWaitUntil') : hint}
                          onClick={() => {
                            if (blocked) return
                            setAsTopic(topic)
                            input.current?.focus()
                          }}
                        >
                          {label}
                        </button>
                      )
                    })}
                  </div>
                )}
                {asTopic && topicBlocked && <span className="chat-options-note muted">{t('DiscussionView.membersAreStillSpeakingPauseOrWaitUntil_917')}</span>}
                {mentionBlocked && <span className="chat-options-note muted">{t('DiscussionView.namesWaitForTheReview')}</span>}
                {busyNamed.length > 0 && <span className="chat-options-note muted">{tr('DiscussionView.isStillSpeakingWaitBeforeAskingAgain', { value1: busyNamed.map((member) => member.name).join('、') })}</span>}
                <span className="chat-dock-spacer" />
                <button type="button" className="chat-input-button" aria-label={sendLabel} data-tooltip={sendLabel} data-tooltip-side="top-end" disabled={!canSend} onClick={() => void send()}>
                  <EnterIcon />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
