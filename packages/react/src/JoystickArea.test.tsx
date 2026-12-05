// @vitest-environment jsdom
import { act } from 'react'

import { createJoystick, mountJoystickArea } from '@manapotion/core'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type * as Core from '@manapotion/core'
import type { Root } from 'react-dom/client'

import { JoystickArea } from './JoystickArea'

vi.mock('@manapotion/core', async importOriginal => {
  const actual = await importOriginal<typeof Core>()
  return { ...actual, mountJoystickArea: vi.fn() }
})

const mountMock = vi.mocked(mountJoystickArea)

describe('JoystickArea (react)', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.useFakeTimers()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.useRealTimers()
    vi.clearAllMocks()
  })

  it('calls the core cleanup function on unmount', () => {
    const cleanup = vi.fn()
    mountMock.mockReturnValue(cleanup)

    act(() => {
      root.render(
        <JoystickArea joystick={createJoystick()} containerProps={{}}>
          <span />
        </JoystickArea>,
      )
    })

    expect(mountMock).toHaveBeenCalledTimes(1)
    expect(mountMock.mock.calls[0]?.[0]?.element).toBeInstanceOf(HTMLElement)

    act(() => root.render(null))
    expect(cleanup).toHaveBeenCalledTimes(1)
    // The test harness unmounts the (empty) root in afterEach; no extra cleanup.
    expect(cleanup).toHaveBeenCalledTimes(1)
  })

  it('re-mounts and cleans up when joystick inputs change', () => {
    const firstCleanup = vi.fn()
    const secondCleanup = vi.fn()
    mountMock.mockReturnValueOnce(firstCleanup).mockReturnValueOnce(secondCleanup)

    const first = createJoystick()
    const second = createJoystick()

    act(() => {
      root.render(
        <JoystickArea joystick={first} containerProps={{}}>
          <span />
        </JoystickArea>,
      )
    })
    act(() => {
      root.render(
        <JoystickArea joystick={second} containerProps={{}}>
          <span />
        </JoystickArea>,
      )
    })

    expect(mountMock).toHaveBeenCalledTimes(2)
    expect(firstCleanup).toHaveBeenCalledTimes(1)
    expect(secondCleanup).not.toHaveBeenCalled()
  })
})
