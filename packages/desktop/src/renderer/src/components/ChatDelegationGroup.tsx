import { useMemo } from 'react'
import type { AgentCall } from '@antumi/protocol'
import { lineState } from '../delegation-particles'
import { t } from '../i18n'
import { ChatDelegationCard } from './ChatDelegationCard'
import { DelegationFanout } from './DelegationFanout'

export function ChatDelegationGroup({ calls, fresh = false }: { calls: readonly AgentCall[]; fresh?: boolean }) {
  const ordered = useMemo(() => [...calls].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)), [calls])
  const items = useMemo(() => ordered.map(call => ({ id: call.id, createdAt: call.createdAt, state: lineState(call) })), [ordered])
  return <DelegationFanout items={items} fresh={fresh} callerName={t('AgentProfiles.mainConversation')} label={t('AgentProfiles.groupLabel', { count: ordered.length })}>
    {ordered.map(call => <ChatDelegationCard key={call.id} call={call} fresh={fresh} />)}
  </DelegationFanout>
}
