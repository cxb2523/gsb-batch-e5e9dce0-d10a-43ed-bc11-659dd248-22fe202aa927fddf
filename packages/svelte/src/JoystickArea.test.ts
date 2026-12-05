// @vitest-environment jsdom
import { tick } from 'svelte'

import { createJoystick, mountJoystickArea } from '@manapotion/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type * as Core from '@manapotion/core'

import JoystickArea from './JoystickArea.svelte'

vi.mock('@manapotion/core', async importOriginal => {
  const actual = await importOriginal<typeof Core>()
  return { ...actual, mountJoystickArea: vi.fn() }
})

const mountMock = vi.mocked(mountJoystickArea)

describe('JoystickArea (svelte)', () => {
  let container: HTMLDivElement
  let component: ReturnType<typeof createComponent> | null

  // Svelte's client-side component API is not exposed by the public types, so
  // use the runtime helpers the compiler emits.
  const createComponent = (target: Element, props: Record<string, unknown>) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const Ctor = JoystickArea as any
    return new Ctor({ target, props })
  }

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    component = null
  })

  afterEach(() => {
    component?.$destroy()
    component = null
    container.remove()
    vi.clearAllMocks()
  })

  it('calls the core cleanup function on destroy', async () => {
    const cleanup = vi.fn()
    mountMock.mockReturnValue(cleanup)

    component = createComponent(container, { joystick: createJoystick() })
    await tick()

    expect(mountMock).toHaveBeenCalledTimes(1)
    expect(mountMock.mock.calls[0]?.[0]?.element).toBeInstanceOf(HTMLElement)

    component.$destroy()
    expect(cleanup).toHaveBeenCalledTimes(1)
    component = null
  })
})
