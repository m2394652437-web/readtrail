import QtQuick

Rectangle {
    id: indicator
    required property Flickable view
    property bool horizontal: false
    property bool held: false
    readonly property real position: horizontal ? view.contentX : view.contentY
    readonly property real origin: horizontal ? view.originX : view.originY
    readonly property real extent: horizontal ? view.width : view.height
    readonly property real contentExtent: horizontal ? view.contentWidth : view.contentHeight
    readonly property real overflow: Math.max(0, contentExtent - extent)
    readonly property real track: Math.max(0, extent - 6)
    readonly property real length: Math.min(track, Math.max(20, track * extent / Math.max(1, contentExtent)))
    readonly property real travel: Math.max(0, track - length)
    readonly property real offset: 3 + travel * Math.max(0, Math.min(1, (position - origin) / Math.max(1, overflow)))

    x: horizontal ? offset : view.width - 5
    y: horizontal ? view.height - 5 : offset
    width: horizontal ? length : 3
    height: horizontal ? 3 : length
    radius: 1
    color: "#808080"
    opacity: overflow > 1 && (idle.running || held) ? 0.43 : 0
    visible: opacity > 0

    onPositionChanged: if (overflow > 1 && view.visible) idle.restart()
    Behavior on opacity { NumberAnimation { duration: 120 } }
    Timer { id: idle; interval: 500 }
}
