import { contextBridge, ipcRenderer } from 'electron'
import type { Bridge } from '../shared/api.ts'

const EVENTS = ['files', 'sync', 'settings', 'backup', 'update', 'flush', 'progress']

const bridge: Bridge = {
  call: (name, args) => ipcRenderer.invoke('api', name, args),
  on(name, cb) {
    if (!EVENTS.includes(name)) throw new Error('Unknown event')
    const listener = (_: unknown, value: unknown) => cb(value)
    ipcRenderer.on('event:' + name, listener)
    return () => ipcRenderer.off('event:' + name, listener)
  },
}
contextBridge.exposeInMainWorld('bridge', bridge)
