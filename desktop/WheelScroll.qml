import QtQuick

NumberAnimation {
    id: motion
    duration: 200
    easing.type: Easing.OutCubic

    function scrollByAngle(angleDelta, minimum, maximum) {
        const delta = angleDelta * 1.6
        if (delta === 0) return

        const position = target[property]
        const pending = to - position
        // Carry a same-direction tail forward and discard it on reversal.
        const base = running && pending * delta > 0 ? to : position
        stop()
        from = position
        to = Math.max(minimum, Math.min(maximum, base + delta))
        if (from !== to) start()
    }
}
