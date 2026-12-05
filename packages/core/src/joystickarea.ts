import { type Joystick } from './stores/joysticksStore'

const { sin, cos, sqrt, pow, atan2 } = Math
const pi = Math.PI

export type JoystickAreaProps = {
  joystick: Joystick
  mode?: 'origin' | 'follow'
  element: HTMLElement
  maxFollowDistance?: number
  maxOriginDistance?: number
  onStart?: (joystick: Joystick) => void
  onMove?: (joystick: Joystick) => void
  onEnd?: (joystick: Joystick) => void
}

export const mountJoystickArea = ({
  joystick,
  mode = 'follow',
  maxFollowDistance = 50,
  maxOriginDistance = 50,
  element,
  onStart,
  onEnd,
  onMove,
}: JoystickAreaProps) => {
  if (!joystick) {
    console.error('JoystickArea: an joystick object is required')
  }

  let disposed = false
  // Identifies the gesture currently handled by this area. Timers capture the
  // value they were scheduled under and become no-ops once a new gesture starts.
  let gestureId = 0
  // True between touchend and the delayed reset, when the joystick still holds
  // the finished touch's data but a new touch is allowed to take over.
  let isEnding = false
  // Whether this area is the one that started the gesture currently reflected
  // in the joystick object (used so unmount only clears state it owns).
  let ownsTouch = false
  let startedIdentifier: number | null = null

  const pendingTimers = new Set<ReturnType<typeof setTimeout>>()
  let resetMovementTimeout: ReturnType<typeof setTimeout> | null = null
  let endResetTimeout: ReturnType<typeof setTimeout> | null = null

  const clearTimer = (timer: ReturnType<typeof setTimeout> | null) => {
    if (timer) {
      clearTimeout(timer)
      pendingTimers.delete(timer)
    }
  }

  const clearPendingTimers = () => {
    pendingTimers.forEach(timer => clearTimeout(timer))
    pendingTimers.clear()
    resetMovementTimeout = null
    endResetTimeout = null
  }

  const schedule = (callback: () => void, delay: number) => {
    const timer = setTimeout(() => {
      pendingTimers.delete(timer)
      if (disposed) {
        return
      }
      callback()
    }, delay)
    pendingTimers.add(timer)
    return timer
  }

  const resetJoystick = () => {
    if (!joystick) {
      return
    }
    joystick.identifier = null
    joystick.isActive = false
    joystick.origin.x = null
    joystick.origin.y = null
    joystick.origin.angle = null
    joystick.origin.distance = null
    joystick.origin.distanceRatio = null
    joystick.follow.x = null
    joystick.follow.y = null
    joystick.follow.angle = null
    joystick.follow.distance = null
    joystick.follow.distanceRatio = null
    joystick.current.x = null
    joystick.current.y = null
    joystick.movement.x = 0
    joystick.movement.y = 0
  }

  const handleTouchStart = (e: TouchEvent) => {
    e.preventDefault()

    const touch = e.changedTouches.item(0)

    if (!touch || !joystick || disposed) {
      return
    }

    // A joystick still marked with an identifier is either mid-gesture or
    // waiting for its post-touchend reset; in both cases a fresh touch takes
    // over the joystick, so pending resets from the previous touch are dropped.
    if (joystick.identifier != undefined && !isEnding) {
      return
    }

    clearTimer(endResetTimeout)
    endResetTimeout = null
    clearTimer(resetMovementTimeout)
    resetMovementTimeout = null

    isEnding = false
    ownsTouch = true
    startedIdentifier = touch.identifier
    gestureId += 1

    const target = e.target as HTMLElement
    const rect = target.getBoundingClientRect()
    const currentX = touch.clientX - rect.left
    const currentY = rect.height - (touch.clientY - rect.top)

    joystick.identifier = touch.identifier
    joystick.isActive = true
    joystick.origin.x = currentX
    joystick.origin.y = currentY
    joystick.origin.angle = 0
    joystick.origin.distance = 0
    joystick.origin.distanceRatio = 0

    if (mode === 'follow') {
      joystick.follow.x = currentX
      joystick.follow.y = currentY
      joystick.follow.angle = 0
      joystick.follow.distance = 0
      joystick.follow.distanceRatio = 0
    }

    joystick.current.x = currentX
    joystick.current.y = currentY
    joystick.movement.x = 0
    joystick.movement.y = 0

    onStart?.(joystick)
  }

  const handleTouchMove = (e: TouchEvent) => {
    e.preventDefault()

    if (!joystick || disposed) {
      return
    }

    for (let i = 0; i < e.changedTouches.length; i++) {
      const touch = e.changedTouches.item(i)

      if (!touch || joystick.identifier !== touch.identifier) {
        continue
      }

      if (
        joystick.origin.x === null ||
        joystick.origin.y === null ||
        joystick.current.x === null ||
        joystick.current.y === null
      ) {
        continue
      }

      const target = e.target as HTMLElement
      const rect = target.getBoundingClientRect()

      const fingerPositionX = touch.clientX - rect.left
      const fingerPositionY = rect.height - (touch.clientY - rect.top)

      const fingerOriginDistance = sqrt(
        pow(fingerPositionX - joystick.origin.x, 2) + pow(fingerPositionY - joystick.origin.y, 2),
      )

      joystick.origin.angle =
        (atan2(fingerPositionY - joystick.origin.y, fingerPositionX - joystick.origin.x) + 2 * pi) %
        (2 * pi)

      const currentX =
        mode === 'origin'
          ? joystick.origin.x +
            Math.min(fingerOriginDistance, maxOriginDistance) * cos(joystick.origin.angle)
          : touch.clientX - rect.left
      const currentY =
        mode === 'origin'
          ? joystick.origin.y +
            Math.min(fingerOriginDistance, maxOriginDistance) * sin(joystick.origin.angle)
          : rect.height - (touch.clientY - rect.top)

      joystick.movement.x = currentX - joystick.current.x
      joystick.movement.y = currentY - joystick.current.y
      joystick.current.x = currentX
      joystick.current.y = currentY

      joystick.origin.distance = sqrt(
        pow(currentX - joystick.origin.x, 2) + pow(currentY - joystick.origin.y, 2),
      )

      if (mode === 'origin') {
        if (joystick.origin.distance > maxOriginDistance - 0.01) {
          joystick.origin.distance = maxOriginDistance
        }
      }

      joystick.origin.distanceRatio = maxOriginDistance
        ? joystick.origin.distance / maxOriginDistance
        : 1
      if (joystick.origin.distanceRatio > 0.99) {
        joystick.origin.distanceRatio = 1
      }

      if (mode === 'follow') {
        if (joystick.follow.x !== null && joystick.follow.y !== null) {
          joystick.follow.angle =
            (atan2(fingerPositionY - joystick.follow.y, fingerPositionX - joystick.follow.x) +
              2 * pi) %
            (2 * pi)

          joystick.follow.distance = sqrt(
            pow(currentX - joystick.follow.x, 2) + pow(currentY - joystick.follow.y, 2),
          )
          if (joystick.follow.distance > maxFollowDistance - 0.01) {
            joystick.follow.distance = maxFollowDistance
          }

          joystick.follow.distanceRatio = maxFollowDistance
            ? joystick.follow.distance / maxFollowDistance
            : 1

          joystick.follow.angle =
            (atan2(currentY - joystick.follow.y, currentX - joystick.follow.x) + 2 * pi) % (2 * pi)

          if (joystick.follow.distance >= maxFollowDistance) {
            const oppositeFollowAngle = Math.atan2(
              joystick.follow.y - currentY,
              joystick.follow.x - currentX,
            )
            joystick.follow.x = currentX + maxFollowDistance * cos(oppositeFollowAngle)
            joystick.follow.y = currentY + maxFollowDistance * sin(oppositeFollowAngle)
          }
        }
      }

      joystick.origin.angle =
        (atan2(currentY - joystick.origin.y, currentX - joystick.origin.x) + 2 * pi) % (2 * pi)

      onMove?.(joystick)

      const scheduledGestureId = gestureId
      clearTimer(resetMovementTimeout)
      resetMovementTimeout = schedule(() => {
        resetMovementTimeout = null
        // Only zero movement if this timer still belongs to the active gesture;
        // a newer touch (or an end/reset) must not have its movement wiped out.
        if (
          joystick &&
          scheduledGestureId === gestureId &&
          isEnding === false &&
          joystick.isActive
        ) {
          joystick.movement.x = 0
          joystick.movement.y = 0

          onMove?.(joystick)
        }
      }, 70)
    }
  }

  const handleTouchEnd = (e: TouchEvent) => {
    e.preventDefault()

    if (!joystick || disposed) {
      return
    }

    for (let i = 0; i < e.changedTouches.length; i++) {
      const touch = e.changedTouches.item(i)

      if (!touch || joystick.identifier !== touch.identifier) {
        continue
      }

      const endedGestureId = gestureId
      const endedIdentifier = touch.identifier

      clearTimer(resetMovementTimeout)
      resetMovementTimeout = null
      clearTimer(endResetTimeout)
      endResetTimeout = null

      isEnding = true
      joystick.movement.x = 0
      joystick.movement.y = 0

      onEnd?.(joystick)

      endResetTimeout = schedule(() => {
        endResetTimeout = null
        // A new touch that started during the delay already advanced gestureId
        // (or reset the joystick), so this stale reset must be ignored.
        if (endedGestureId !== gestureId) {
          return
        }
        if (!joystick || joystick.identifier !== endedIdentifier) {
          return
        }
        isEnding = false
        resetJoystick()
        onEnd?.(joystick)
      }, 50)
    }
  }

  // Binding events by ref instead of JSX attributes to make them active instead of passive
  // and have access to e.preventDefault(). Without e.preventDefault(), the UI is no longer
  // interactable while joysticks are moving due to touchmove.
  element.addEventListener('touchstart', handleTouchStart /*, { passive: false } */)
  element.addEventListener('touchmove', handleTouchMove /*, { passive: false } */)
  element.addEventListener('touchend', handleTouchEnd /*, { passive: false } */)

  return () => {
    disposed = true
    clearPendingTimers()
    element.removeEventListener('touchstart', handleTouchStart)
    element.removeEventListener('touchmove', handleTouchMove)
    element.removeEventListener('touchend', handleTouchEnd)

    // If this area owns the gesture reflected in the joystick, release it
    // synchronously. Otherwise a remounted area would see a stale identifier
    // and reject every new touch. No callbacks fire during disposal.
    if (
      joystick &&
      ownsTouch &&
      startedIdentifier !== null &&
      joystick.identifier === startedIdentifier
    ) {
      resetJoystick()
    }
    ownsTouch = false
    startedIdentifier = null
    isEnding = false
    gestureId += 1
  }
}
