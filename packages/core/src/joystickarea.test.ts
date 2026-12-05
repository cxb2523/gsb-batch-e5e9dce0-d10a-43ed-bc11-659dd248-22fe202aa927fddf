// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Joystick } from './stores/joysticksStore'

import { mountJoystickArea } from './joystickarea'
import { createJoystick } from './stores/joysticksStore'

type TouchPoint = {
  identifier: number
  clientX: number
  clientY: number
}

const makeTouchList = (points: TouchPoint[]) => {
  const list = {
    length: points.length,
    item: (index: number) => points[index] ?? null,
  } as unknown as TouchList

  points.forEach((point, index) => {
    ;(list as unknown as Record<number, TouchPoint>)[index] = point
  })

  return list
}

const dispatchTouch = (element: HTMLElement, type: string, points: TouchPoint[]) => {
  const event = new Event(type, { bubbles: true, cancelable: true })
  // jsdom has no Touch constructor, so provide the properties the handlers read.
  Object.defineProperty(event, 'changedTouches', { value: makeTouchList(points) })
  Object.defineProperty(event, 'touches', { value: makeTouchList(points) })
  element.dispatchEvent(event)
  return event
}

const setup = () => {
  vi.useFakeTimers()

  const element = document.createElement('div')
  element.getBoundingClientRect = () =>
    ({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 100,
      bottom: 100,
      width: 100,
      height: 100,
      toJSON: () => ({}) as DOMRect,
    }) as DOMRect
  document.body.appendChild(element)

  const joystick: Joystick = createJoystick()
  const onStart = vi.fn()
  const onMove = vi.fn()
  const onEnd = vi.fn()

  const mount = (target: HTMLElement = element) =>
    mountJoystickArea({ element: target, joystick, onStart, onMove, onEnd })

  return { element, joystick, onStart, onMove, onEnd, mount }
}

describe('mountJoystickArea', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('activates the joystick on touchstart and zeroes movement after 70ms', () => {
    const { element, joystick, onStart, onMove, mount } = setup()
    mount()

    dispatchTouch(element, 'touchstart', [{ identifier: 1, clientX: 10, clientY: 60 }])
    expect(joystick.isActive).toBe(true)
    expect(joystick.identifier).toBe(1)
    expect(onStart).toHaveBeenCalledTimes(1)

    dispatchTouch(element, 'touchmove', [{ identifier: 1, clientX: 30, clientY: 60 }])
    expect(joystick.movement.x).toBe(20)
    expect(joystick.current.x).toBe(30)
    expect(onMove).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(70)
    expect(joystick.movement.x).toBe(0)
    expect(joystick.movement.y).toBe(0)
    expect(joystick.isActive).toBe(true)
    expect(onMove).toHaveBeenCalledTimes(2)
  })

  it('resets the joystick 50ms after touchend and reports onEnd twice', () => {
    const { element, joystick, onEnd, mount } = setup()
    mount()

    dispatchTouch(element, 'touchstart', [{ identifier: 1, clientX: 10, clientY: 60 }])
    dispatchTouch(element, 'touchmove', [{ identifier: 1, clientX: 30, clientY: 60 }])

    dispatchTouch(element, 'touchend', [{ identifier: 1, clientX: 30, clientY: 60 }])
    expect(joystick.movement.x).toBe(0)
    expect(onEnd).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(50)
    expect(joystick.isActive).toBe(false)
    expect(joystick.identifier).toBeNull()
    expect(joystick.origin.x).toBeNull()
    expect(joystick.current.x).toBeNull()
    expect(onEnd).toHaveBeenCalledTimes(2)
  })

  it('clears pending timers on unmount and never calls back afterwards', () => {
    const { element, joystick, onMove, onEnd, mount } = setup()
    const unmount = mount()

    dispatchTouch(element, 'touchstart', [{ identifier: 1, clientX: 10, clientY: 60 }])
    dispatchTouch(element, 'touchmove', [{ identifier: 1, clientX: 30, clientY: 60 }])
    expect(joystick.movement.x).toBe(20)

    const moveCallsBefore = onMove.mock.calls.length
    const endCallsBefore = onEnd.mock.calls.length

    unmount()
    vi.advanceTimersByTime(200)

    expect(onMove).toHaveBeenCalledTimes(moveCallsBefore)
    expect(onEnd).toHaveBeenCalledTimes(endCallsBefore)
    expect(joystick.isActive).toBe(false)
    expect(joystick.identifier).toBeNull()
  })

  it('does not let an unmounted area wipe state written after remount', () => {
    const { element, joystick, mount } = setup()
    const firstUnmount = mount()

    dispatchTouch(element, 'touchstart', [{ identifier: 1, clientX: 10, clientY: 60 }])
    dispatchTouch(element, 'touchmove', [{ identifier: 1, clientX: 30, clientY: 60 }])
    expect(joystick.movement.x).toBe(20)
    expect(joystick.identifier).toBe(1)

    vi.advanceTimersByTime(20)
    firstUnmount()

    const secondUnmount = mount()
    dispatchTouch(element, 'touchstart', [{ identifier: 2, clientX: 40, clientY: 60 }])
    dispatchTouch(element, 'touchmove', [{ identifier: 2, clientX: 55, clientY: 60 }])

    expect(joystick.identifier).toBe(2)
    expect(joystick.isActive).toBe(true)
    expect(joystick.movement.x).toBe(15)

    // t=80ms: the first mount's 70ms timer would have fired here.
    vi.advanceTimersByTime(60)
    expect(joystick.movement.x).toBe(15)
    expect(joystick.identifier).toBe(2)
    expect(joystick.isActive).toBe(true)

    // t=100ms: only the current touch's own 70ms timer fires.
    vi.advanceTimersByTime(20)
    expect(joystick.movement.x).toBe(0)
    expect(joystick.identifier).toBe(2)
    expect(joystick.isActive).toBe(true)

    secondUnmount()
  })

  it('lets a new touchstart cancel a pending end reset', () => {
    const { element, joystick, onEnd, mount } = setup()
    const unmount = mount()

    dispatchTouch(element, 'touchstart', [{ identifier: 1, clientX: 10, clientY: 60 }])
    dispatchTouch(element, 'touchmove', [{ identifier: 1, clientX: 30, clientY: 60 }])
    dispatchTouch(element, 'touchend', [{ identifier: 1, clientX: 30, clientY: 60 }])
    expect(onEnd).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(20)
    dispatchTouch(element, 'touchstart', [{ identifier: 2, clientX: 40, clientY: 40 }])

    expect(joystick.isActive).toBe(true)
    expect(joystick.identifier).toBe(2)
    expect(joystick.origin.x).toBe(40)
    expect(joystick.current.x).toBe(40)
    expect(joystick.movement.x).toBe(0)

    // Past the old 50ms deadline: the previous gesture must not reset this one.
    vi.advanceTimersByTime(200)
    expect(joystick.isActive).toBe(true)
    expect(joystick.identifier).toBe(2)
    expect(joystick.origin.x).toBe(40)
    expect(joystick.current.x).toBe(40)
    expect(onEnd).toHaveBeenCalledTimes(1)

    dispatchTouch(element, 'touchend', [{ identifier: 2, clientX: 40, clientY: 40 }])
    vi.advanceTimersByTime(50)
    expect(joystick.isActive).toBe(false)
    expect(joystick.identifier).toBeNull()
    expect(onEnd).toHaveBeenCalledTimes(3)

    unmount()
  })

  it('keeps track of the newest touch when touches overlap quickly', () => {
    const { element, joystick, onStart, mount } = setup()
    const unmount = mount()

    dispatchTouch(element, 'touchstart', [{ identifier: 7, clientX: 10, clientY: 10 }])
    dispatchTouch(element, 'touchend', [{ identifier: 7, clientX: 10, clientY: 10 }])
    vi.advanceTimersByTime(10)
    dispatchTouch(element, 'touchstart', [{ identifier: 9, clientX: 20, clientY: 20 }])
    dispatchTouch(element, 'touchend', [{ identifier: 9, clientX: 20, clientY: 20 }])
    vi.advanceTimersByTime(10)
    dispatchTouch(element, 'touchstart', [{ identifier: 11, clientX: 30, clientY: 30 }])

    expect(joystick.identifier).toBe(11)
    expect(joystick.isActive).toBe(true)
    expect(onStart).toHaveBeenCalledTimes(3)

    vi.advanceTimersByTime(200)
    expect(joystick.identifier).toBe(11)
    expect(joystick.isActive).toBe(true)

    unmount()
  })

  it('ignores touchmove and touchend from a different finger', () => {
    const { element, joystick, onMove, mount } = setup()
    mount()

    dispatchTouch(element, 'touchstart', [{ identifier: 1, clientX: 10, clientY: 10 }])
    dispatchTouch(element, 'touchmove', [{ identifier: 2, clientX: 90, clientY: 90 }])
    dispatchTouch(element, 'touchend', [{ identifier: 2, clientX: 90, clientY: 90 }])

    expect(joystick.identifier).toBe(1)
    expect(onMove).not.toHaveBeenCalled()
    expect(joystick.movement).toEqual({ x: 0, y: 0 })
  })

  it('is safe to unmount twice', () => {
    const { element, mount } = setup()
    const unmount = mount()
    unmount()
    expect(() => unmount()).not.toThrow()
    expect(() =>
      dispatchTouch(element, 'touchstart', [{ identifier: 1, clientX: 10, clientY: 10 }]),
    ).not.toThrow()
  })
})
