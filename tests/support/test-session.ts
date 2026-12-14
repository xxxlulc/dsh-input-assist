import { Service, type Context } from '@deepseek-ai/cordis'
import { SessionId, type Session, type SessionEvent, type SessionEventType } from '@deepseek-ai/dsh-session'

interface ProjectionDef {
  key: string
  init: (...args: unknown[]) => unknown
  apply: (state: unknown, event: SessionEvent) => unknown
}

/** Minimal session-data fold cells: enough for SessionProjectionRegistry drives. */
export class TestSessionData extends Service {
  readonly defs = new Map<string, ProjectionDef>()
  constructor(ctx: Context) { super(ctx, 'sessionData') }
  register(definition: ProjectionDef) {
    this.defs.set(definition.key, definition)
    const handle = {
      stateOf: (session: TestSession) => session.readonlyView().getState(definition.key)?.value,
      readerFor: (session: TestSession) => (key: string) => session.readonlyView().getState(key)?.value,
    }
    // Must be a function: the projection registry's effect collects it as a disposer.
    const disposer = (() => { this.defs.delete(definition.key) }) as typeof handle & (() => void)
    return Object.assign(disposer, handle)
  }
  getStatesFromCache() { return undefined }
}

export class TestSession {
  private readonly events: SessionEvent[] = []
  private header: unknown
  constructor(readonly id: SessionId, private readonly ctx: Context, private readonly data: TestSessionData) {}
  get seq() { return this.events.length }
  append(type: SessionEventType, data: unknown, opts?: Record<string, unknown>): SessionEvent {
    const event = { type, seq: this.events.length as never, time: Date.now(), data, ...opts } as SessionEvent
    this.events.push(event)
    if (type === 'request/header') this.header = (data as { header: unknown }).header
    this.ctx.emit('session/event', this as unknown as Session, event)
    return event
  }
  requestHeader() { return this.header as { config: { provider?: string; model?: string; reasoningEffort?: string } } | undefined }
  readonlyView() {
    return {
      getState: (key: string) => {
        const def = this.data.defs.get(key)
        if (!def) return undefined
        let state = def.init(this.header, 0)
        let error = false
        for (const event of this.events) {
          try { state = def.apply(state, event) } catch { error = true; break }
        }
        return { value: state, meta: { error } }
      },
    }
  }
}

/** Replaces the removed `SessionStore.create`; sessions fold projections through TestSessionData. */
export class TestSessionStore extends Service {
  private readonly live = new Map<string, TestSession>()
  constructor(ctx: Context, private readonly data: TestSessionData) { super(ctx, 'sessions') }
  create(id: string): Session {
    const session = new TestSession(SessionId(id), this.ctx, this.data)
    this.live.set(id, session)
    return session as unknown as Session
  }
  get(id: string) { return this.live.get(id) as Session | undefined }
  list() { return [...this.live.values()] as unknown as Session[] }
  enter() { return () => {} }
  announce() {}
  flush() { return Promise.resolve(false) }
  registerMessageProjection() { return () => Promise.resolve() }
  messageProjections = []
}
