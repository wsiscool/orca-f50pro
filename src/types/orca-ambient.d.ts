declare module 'orca' {
  export interface PluginRequests {}
  export interface PluginPanelEvents {}

  export type PluginRequestInput<K extends keyof PluginRequests> =
    PluginRequests[K] extends { input: infer I }
      ? I
      : PluginRequests[K] extends { input?: infer I }
        ? I | undefined
        : undefined

  export type PluginRequestOutput<K extends keyof PluginRequests> =
    PluginRequests[K] extends { output: infer O } ? O : void

  export type PluginRequestArgs<K extends keyof PluginRequests> =
    PluginRequests[K] extends { input: infer I }
      ? [input: I, options?: { timeoutMs?: number }]
      : PluginRequests[K] extends { input?: infer I }
        ? [input?: I, options?: { timeoutMs?: number }]
        : [input?: undefined, options?: { timeoutMs?: number }]
}

declare module 'orca/worker' {
  import type {
    PluginPanelEvents,
    PluginRequestInput,
    PluginRequestOutput,
    PluginRequests
  } from 'orca'

  export type Disposable = { dispose(): void }

  export interface OrcaStatusBarUpdate {
    id: string
    text?: string
    tooltip?: string
    icon?: 'activity' | 'warning' | 'error' | 'pause' | 'globe' | string
    tone?: 'neutral' | 'accent' | 'success' | 'warning' | 'danger'
    visible?: boolean
  }

  export interface OrcaNotificationInput {
    title: string
    body?: string
  }

  export interface OrcaHostApi {
    call(method: 'statusBar.update', params: OrcaStatusBarUpdate): Promise<{ ok: true }>
    call(method: 'notifications.show', params: OrcaNotificationInput): Promise<{ delivered: boolean }>
    call(method: string, params?: unknown): Promise<unknown>
  }

  export interface OrcaWorkerApi {
    readonly host: OrcaHostApi
    log(message: string): void
    settings: {
      get(): Promise<Record<string, unknown>>
      get<T = unknown>(key: string): Promise<T | undefined>
      set(key: string, value: unknown): Promise<void>
      onDidChange(listener: (change: { key: string }) => void): Disposable
    }
    commands: {
      register(id: string, handler: (args: unknown) => unknown | Promise<unknown>): Disposable
    }
    panels: {
      handle<K extends keyof PluginRequests>(
        name: K,
        handler: (
          input: PluginRequestInput<K>,
          context?: { panel?: { id: string; surface: 'panel' | 'editor'; contributionId: string } }
        ) => Promise<PluginRequestOutput<K>> | PluginRequestOutput<K>
      ): Disposable
      post<K extends keyof PluginPanelEvents>(
        event: K,
        payload: PluginPanelEvents[K],
        options?: { panel?: string }
      ): void
    }
  }
}

interface OrcaPanelGlobal {
  plugin: {
    request<K extends keyof import('orca').PluginRequests>(
      name: K,
      ...args: import('orca').PluginRequestArgs<K>
    ): Promise<import('orca').PluginRequestOutput<K>>
    on<K extends keyof import('orca').PluginPanelEvents>(
      event: K,
      handler: (payload: import('orca').PluginPanelEvents[K]) => void
    ): { dispose(): void }
  }
}

declare const orca: OrcaPanelGlobal
