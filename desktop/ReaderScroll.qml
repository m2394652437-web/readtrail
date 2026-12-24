import QtQuick

FrameAnimation {
    required property Flickable view
    property bool horizontal: false
    property real minimum: 0
    required property real maximum

    function scrollByAngle(angle) {
        scrollBy(angle * 1.6, 0.16)
    }

    property var motions: []
    property int direction: 0
    running: direction !== 0

    function cancel() {
        motions.length = 0
        direction = 0
    }

    function scrollBy(delta, duration) {
        if (delta === 0) return
        if (direction * delta < 0) motions.length = 0
        const previous = motions[motions.length - 1]
        if (previous && previous.progress === 0 && previous.duration === duration) {
            previous.distance += delta
        } else {
            motions.push({ distance: delta, duration: duration, progress: 0 })
        }
        direction = Math.sign(delta)
    }

    function ease(progress) {
        return progress * progress * (3 - 2 * progress)
    }

    onTriggered: {
        const seconds = frameTime > 0 ? frameTime : 1 / 60
        let distance = 0
        let remaining = 0
        // Ease each input over its own interval so repeats build and release velocity smoothly.
        for (const motion of motions) {
            const progress = Math.min(1, motion.progress + seconds / motion.duration)
            distance += motion.distance * (ease(progress) - ease(motion.progress))
            motion.progress = progress
            if (progress < 1) motions[remaining++] = motion
        }
        motions.length = remaining

        const position = (horizontal ? view.contentX : view.contentY) + distance
        const bounded = Math.max(minimum, Math.min(maximum, position))
        if (horizontal) view.contentX = bounded
        else view.contentY = bounded
        if (remaining === 0 || (direction < 0 ? position <= minimum : position >= maximum))
            cancel()
    }
}
