import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { SettingsLauncherOwnerProps } from '@deepseek-ai/dsh-client-ui-settings/client'
import { createElement, useEffect } from 'react'

export const inject = ['uiWorkspace', 'slots']

/** The desktop consumes only this App-owned, versioned navigation contract. */
export function apply(ctx: Context): void {
  try {
  let settings: (() => void) | undefined
  const api = {
    protocol: 1,
    openSession(sessionId: string) {
      if (!/^session-[0-9a-f-]{36}$/iu.test(sessionId)) throw new Error('Invalid session identity')
      ctx.uiWorkspace.openSession(sessionId as Parameters<typeof ctx.uiWorkspace.openSession>[0])
      return true
    },
    openSettings() {
      if (!settings) return false
      settings()
      return true
    },
  }
  ctx.effect(() => {
    Object.defineProperty(window, 'thermalDsh', { value: api, configurable: true })
    return () => { if (Reflect.get(window, 'thermalDsh') === api) Reflect.deleteProperty(window, 'thermalDsh') }
  }, 'thermal:desktop-navigation')
  // The official slot owns settings visibility. No DOM selectors or private React state.
  ctx.slots.inject('settings.launcher', () => ctx.slots.register({ name: 'settings.launcher', priority: -10 },
    function ThermalSettingsLauncher(props: SettingsLauncherOwnerProps) {
      useEffect(() => {
        settings = props.openSettings
        return () => { if (settings === props.openSettings) settings = undefined }
      }, [props.openSettings])
      return createElement('button', { type: 'button', onClick: props.openSettings, title: 'DSH 设置',
        'aria-label': 'DSH 设置', style: {
          margin: 8, padding: 6, width: 32, height: 32, display: 'inline-flex',
          alignItems: 'center', justifyContent: 'center', cursor: 'pointer',
          border: 0, background: 'transparent', boxShadow: 'none', color: 'inherit', borderRadius: 6,
        } }, createElement('svg', { width: 20, height: 20, viewBox: '0 0 24 24',
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round',
          'aria-hidden': true, focusable: false,
        }, createElement('path', { d: 'M19.26 11.28 L21.45 12.93 L21.09 14.76 L18.44 15.44 L17.64 16.63 L18.03 19.34 L16.48 20.38 L14.12 18.99 L12.72 19.26 L11.07 21.45 L9.24 21.09 L8.56 18.44 L7.37 17.64 L4.66 18.03 L3.62 16.48 L5.01 14.12 L4.74 12.72 L2.55 11.07 L2.91 9.24 L5.56 8.56 L6.36 7.37 L5.97 4.66 L7.52 3.62 L9.88 5.01 L11.28 4.74 L12.93 2.55 L14.76 2.91 L15.44 5.56 L16.63 6.36 L19.34 5.97 L20.38 7.52 L18.99 9.88 Z' }),
        createElement('circle', { cx: 12, cy: 12, r: 3 })))
    }))
  } catch (error) { console.error('Thermal client initialization:', error); throw error }
}
