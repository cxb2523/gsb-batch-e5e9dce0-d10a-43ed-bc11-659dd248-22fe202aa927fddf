// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Joystick } from '@manapotion/core'

import * as vanilla from './index'

describe('vanilla re-exports', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('exposes mountJoystickArea from core and forwards its cleanup', () => {
    expect(vanilla.mountJoystickArea).toBeTypeOf('function')

    const element = document.createElement('div')
    element.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100 }) as DOMRect
    document.body.appendChild(element)

    const joystick: Joystick = {
      isActive: false,
      identifier: null,
      origin: { x: null, y: null, angle: null, distance: null, distanceRatio: null },
      follow: { x: null, y: null, angle: null, distance: null, distanceRatio: null },
      current: { x: null, y: null },
      movement: { x: 0, y: 0 },
    }

    const addSpy = vi.spyOn(element, 'addEventListener')
    const removeSpy = vi.spyOn(element, 'removeEventListener')

    const cleanup = vanilla.mountJoystickArea({ element, joystick })
    expect(addSpy).toHaveBeenCalledWith('touchstart', expect.any(Function))
    expect(addSpy).toHaveBeenCalledWith('touchend', expect.any(Function))

    cleanup()
    expect(removeSpy).toHaveBeenCalledWith('touchstart', expect.any(Function))
    expect(removeSpy).toHaveBeenCalledWith('touchend', expect.any(Function))
  })

  it('does not mutate joystick state when cleanup runs after unmount', async () => {
    const element = document.createElement('div')
    const joystick: Joystick = {
      isActive: true,
      identifier: 3,
      origin: { x: 10, y: 10, angle: 0, distance: 0, distanceRatio: 0 },
      follow: { x: 10, y: 10, angle: 0, distance: 0, distanceRatio: 0 },
      current: { x: 10, y: 10 },
      movement: { x: 5, y: 0 },
    }

    const cleanup = vanilla.mountJoystickArea({ element, joystick })
    cleanup()

    await new Promise(resolve => setTimeout(resolve, 100))
    // The vanilla package must not keep timers alive after cleanup.
    expect(joystick.movement).toEqual({ x: 5, y: 0 })
  })
})
