// @vitest-environment jsdom
import { createApp, defineComponent, h, nextTick, ref } from 'vue'

import { createJoystick, mountJoystickArea } from '@manapotion/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type * as Core from '@manapotion/core'
import type { App } from 'vue'

import { JoystickArea } from './JoystickArea.vue'

vi.mock('@manapotion/core', async importOriginal => {
  const actual = await importOriginal<typeof Core>()
  return { ...actual, mountJoystickArea: vi.fn() }
})

const mountMock = vi.mocked(mountJoystickArea)

describe('JoystickArea (vue)', () => {
  let container: HTMLDivElement
  let app: App | null

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    app = null
  })

  afterEach(() => {
    app?.unmount()
    container.remove()
    vi.clearAllMocks()
  })

  it('calls the core cleanup function on unmount', () => {
    const cleanup = vi.fn()
    mountMock.mockReturnValue(cleanup)

    const joystick = createJoystick()
    app = createApp(defineComponent(() => () => h(JoystickArea, { joystick })))
    app.mount(container)

    expect(mountMock).toHaveBeenCalledTimes(1)
    expect(mountMock.mock.calls[0]?.[0]?.element).toBeInstanceOf(HTMLElement)

    app.unmount()
    expect(cleanup).toHaveBeenCalledTimes(1)
    app = null
  })

  it('cleans up the previous mount and mounts again when mode changes', async () => {
    const firstCleanup = vi.fn()
    const secondCleanup = vi.fn()
    mountMock.mockReturnValueOnce(firstCleanup).mockReturnValueOnce(secondCleanup)

    const mode = ref<'follow' | 'origin'>('follow')
    const joystick = createJoystick()
    const Host = defineComponent(() => () => h(JoystickArea, { joystick, mode: mode.value }))

    app = createApp(Host)
    app.mount(container)
    expect(mountMock).toHaveBeenCalledTimes(1)

    mode.value = 'origin'
    await nextTick()

    expect(mountMock).toHaveBeenCalledTimes(2)
    expect(firstCleanup).toHaveBeenCalledTimes(1)

    app.unmount()
    expect(secondCleanup).toHaveBeenCalledTimes(1)
    app = null
  })
})
