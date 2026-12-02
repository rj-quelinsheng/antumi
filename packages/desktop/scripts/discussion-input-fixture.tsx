import { createRoot } from 'react-dom/client'
import { createRpcClient, type RpcConnection } from '@antumi/protocol'
import { DiscussionView } from '../src/renderer/src/components/DiscussionView'
import { useCore } from '../src/renderer/src/core-store'
import { receiveDiscussionPosts, useDiscussionPages } from '../src/renderer/src/discussions'
import '../src/renderer/src/styles.css'

const fixture = await fetch('/fixture').then((response) => response.json())
const client = createRpcClient(frame => {
  void fetch('/rpc', { method: 'POST', body: frame }).then(response => response.text()).then(text => client.receive(text))
})
const rpc: RpcConnection = { ...client, features: ['discussion-post-pages'], close() {}, closed: new Promise(() => {}) }
useCore.setState({ rpc, discussions: { [fixture.discussion.id]: fixture.discussion } })
Reflect.set(globalThis, '__setGroupState', (patch: Partial<typeof fixture.discussion>) => useCore.setState(state => ({ discussions: { ...state.discussions, [fixture.discussion.id]: { ...state.discussions[fixture.discussion.id], ...patch } } })))
Reflect.set(globalThis, '__receiveGroupPosts', (posts: Parameters<typeof receiveDiscussionPosts>[1]) => receiveDiscussionPosts(fixture.discussion.id, posts))
Reflect.set(globalThis, '__historyState', () => useDiscussionPages.getState()[fixture.discussion.id])
createRoot(document.getElementById('root')!).render(<DiscussionView id={fixture.discussion.id} />)
