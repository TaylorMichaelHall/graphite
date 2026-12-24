import type { AsyncApi, Bridge, Events } from '../shared/api.ts'

declare global {
  interface Window {
    bridge: Bridge
  }
}

export const api = new Proxy({} as AsyncApi, {
  get:
    (_, name: string) =>
    async (...args: unknown[]) => {
      const r = await window.bridge.call(name, args)
      if (!r.ok) throw new Error(r.error)
      return r.value
    },
})

export const on = <K extends keyof Events>(name: K, cb: (v: Events[K]) => void) =>
  window.bridge.on(name, cb as (v: unknown) => void)
