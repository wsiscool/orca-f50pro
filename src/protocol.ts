import type { LanguageSetting, MonitorStatePayload } from './shared/types.ts'

declare module 'orca' {
  export interface PluginRequests {
    'panel.getState': {
      input?: Record<string, never>
      output: MonitorStatePayload
    }
    'panel.refresh': {
      input?: Record<string, never>
      output: {
        throttled: boolean
        retryAfterSec: number
        state: MonitorStatePayload
      }
    }
    'panel.togglePause': {
      input?: Record<string, never>
      output: MonitorStatePayload
    }
    'panel.setLanguage': {
      input: { language: LanguageSetting }
      output: MonitorStatePayload
    }
  }

  export interface PluginPanelEvents {
    'state.updated': MonitorStatePayload
  }
}

export {}
