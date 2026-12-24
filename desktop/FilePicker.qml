import QtQuick

Item {
    id: overlay
    objectName: "filePickerOverlay"

    property var bridge: null
    property var picker: null

    readonly property bool isOpen: picker ? picker.open : false
    readonly property bool isDark: bridge ? bridge.isDark : false
    readonly property color cBg: bridge ? bridge.bg : "#f8f6ef"
    readonly property color cPaper: bridge ? bridge.paper : "#efede4"
    readonly property color cSurface: bridge ? bridge.surface : "#fffefb"
    readonly property color cSurface2: bridge ? bridge.surface2 : "#efebe2"
    readonly property color cLine: bridge ? bridge.line : "#e4dfd3"
    readonly property color cLineStrong: bridge ? bridge.lineStrong : "#d3ccbd"
    readonly property color cInk: bridge ? bridge.ink : "#242a26"
    readonly property color cInk2: bridge ? bridge.ink2 : "#6f6a5e"
    readonly property color cInk3: bridge ? bridge.ink3 : "#9a9486"
    readonly property color cAccent: bridge ? bridge.accent : "#215940"
    readonly property color cAccentInk: bridge ? bridge.accentInk : "#2b4733"
    readonly property color cOnAccent: bridge ? bridge.onAccent : "#ffffff"

    readonly property color cAccentSoft: Qt.rgba(cAccent.r, cAccent.g, cAccent.b, isDark ? 0.18 : 0.10)
    readonly property color cAccentBorder: Qt.rgba(cAccent.r, cAccent.g, cAccent.b, isDark ? 0.45 : 0.28)
    readonly property color cHoverTint: Qt.rgba(cInk.r, cInk.g, cInk.b, isDark ? 0.06 : 0.04)

    property bool editingPath: false
    property bool showSelectedTray: false
    property string lastClickPath: ""
    property bool lastClickWasSelected: false

    readonly property var formatOptions: [
        { key: "all", label: "全部" },
        { key: "pdf", label: "PDF" },
        { key: "epub", label: "EPUB" },
        { key: "md", label: "MD" },
        { key: "txt", label: "TXT" }
    ]

    // Semantic palette for file format badges
    function badgeBg(ext) {
        var e = (ext || "").toUpperCase()
        if (e === "PDF") return isDark ? "#3f2a24" : "#f7e7e2"
        if (e === "EPUB") return isDark ? "#23362c" : "#e4f0e8"
        if (e === "MD" || e === "MARKDOWN") return isDark ? "#25313e" : "#e5edf6"
        return cSurface2
    }

    function badgeInk(ext) {
        var e = (ext || "").toUpperCase()
        if (e === "PDF") return isDark ? "#efb09e" : "#a9442c"
        if (e === "EPUB") return isDark ? "#97cfb2" : "#215940"
        if (e === "MD" || e === "MARKDOWN") return isDark ? "#9bc0e8" : "#355d87"
        return cInk2
    }

    function badgeBorder(ext) {
        var e = (ext || "").toUpperCase()
        if (e === "PDF") return isDark ? "#5d3b32" : "#e8c8be"
        if (e === "EPUB") return isDark ? "#375545" : "#c5ddcd"
        if (e === "MD" || e === "MARKDOWN") return isDark ? "#394d62" : "#c8d7e8"
        return cLineStrong
    }

    function shortExt(ext) {
        var e = (ext || "").toUpperCase()
        return e === "MARKDOWN" ? "MD" : e
    }

    visible: isOpen
    focus: isOpen
    z: 900

    onIsOpenChanged: {
        if (isOpen) {
            editingPath = false
            showSelectedTray = false
            searchInput.text = ""
            overlay.forceActiveFocus()
        }
    }

    Connections {
        target: overlay.picker
        function onDirectoryChanged() {
            if (!overlay.editingPath) {
                pathInput.text = overlay.picker.currentPath
            }
        }
        function onSelectionChanged() {
            if (overlay.picker.selectedCount === 0) {
                overlay.showSelectedTray = false
            }
        }
    }

    Keys.onPressed: function(event) {
        if (!isOpen || !picker) return
        if (event.key === Qt.Key_Escape) {
            if (editingPath) {
                editingPath = false
                overlay.forceActiveFocus()
            } else if (showSelectedTray) {
                showSelectedTray = false
            } else {
                picker.closePicker()
            }
            event.accepted = true
        } else if ((event.modifiers & Qt.AltModifier) && event.key === Qt.Key_Left) {
            picker.goBack()
            event.accepted = true
        } else if ((event.modifiers & Qt.AltModifier) && event.key === Qt.Key_Right) {
            picker.goForward()
            event.accepted = true
        } else if ((event.modifiers & Qt.AltModifier) && event.key === Qt.Key_Up) {
            picker.goUp()
            event.accepted = true
        } else if ((event.modifiers & Qt.ControlModifier) && event.key === Qt.Key_A && !searchInput.activeFocus && !pathInput.activeFocus) {
            picker.selectAllInCurrentDir()
            event.accepted = true
        } else if (event.key === Qt.Key_Backspace && !searchInput.activeFocus && !pathInput.activeFocus) {
            picker.goUp()
            event.accepted = true
        }
    }

    // Crisp vector icon component (no Unicode glyphs or emojis)
    component VectorIcon: Canvas {
        property string kind: ""
        property color strokeColor: overlay.cInk2
        property real strokeWidth: 1.6
        width: 16
        height: 16
        antialiasing: true
        onKindChanged: requestPaint()
        onStrokeColorChanged: requestPaint()
        onPaint: {
            var ctx = getContext("2d")
            ctx.reset()
            ctx.strokeStyle = strokeColor.toString()
            ctx.fillStyle = strokeColor.toString()
            ctx.lineWidth = strokeWidth
            ctx.lineCap = "round"
            ctx.lineJoin = "round"

            if (kind === "back") {
                ctx.beginPath()
                ctx.moveTo(10.0, 3.5)
                ctx.lineTo(5.5, 8.0)
                ctx.lineTo(10.0, 12.5)
                ctx.stroke()
            } else if (kind === "forward") {
                ctx.beginPath()
                ctx.moveTo(6.0, 3.5)
                ctx.lineTo(10.5, 8.0)
                ctx.lineTo(6.0, 12.5)
                ctx.stroke()
            } else if (kind === "up") {
                ctx.beginPath()
                ctx.moveTo(8.0, 12.5)
                ctx.lineTo(8.0, 3.8)
                ctx.moveTo(4.2, 7.2)
                ctx.lineTo(8.0, 3.4)
                ctx.lineTo(11.8, 7.2)
                ctx.stroke()
            } else if (kind === "close") {
                ctx.beginPath()
                ctx.moveTo(4.2, 4.2)
                ctx.lineTo(11.8, 11.8)
                ctx.moveTo(11.8, 4.2)
                ctx.lineTo(4.2, 11.8)
                ctx.stroke()
            } else if (kind === "edit") {
                ctx.beginPath()
                ctx.moveTo(3.2, 12.8)
                ctx.lineTo(5.8, 12.2)
                ctx.lineTo(12.2, 5.8)
                ctx.lineTo(10.2, 3.8)
                ctx.lineTo(3.8, 10.2)
                ctx.closePath()
                ctx.stroke()
            } else if (kind === "search") {
                ctx.beginPath()
                ctx.arc(7.1, 7.1, 4.1, 0, Math.PI * 2)
                ctx.stroke()
                ctx.beginPath()
                ctx.moveTo(10.2, 10.2)
                ctx.lineTo(13.0, 13.0)
                ctx.stroke()
            } else if (kind === "home") {
                ctx.beginPath()
                ctx.moveTo(2.6, 7.4)
                ctx.lineTo(8.0, 2.8)
                ctx.lineTo(13.4, 7.4)
                ctx.stroke()
                ctx.beginPath()
                ctx.moveTo(4.2, 6.8)
                ctx.lineTo(4.2, 12.8)
                ctx.lineTo(11.8, 12.8)
                ctx.lineTo(11.8, 6.8)
                ctx.stroke()
            } else if (kind === "desktop") {
                ctx.beginPath()
                ctx.roundedRect(2.2, 3.0, 11.6, 7.8, 0, 0)
                ctx.stroke()
                ctx.beginPath()
                ctx.moveTo(5.5, 13.0)
                ctx.lineTo(10.5, 13.0)
                ctx.moveTo(8.0, 10.8)
                ctx.lineTo(8.0, 13.0)
                ctx.stroke()
            } else if (kind === "download") {
                ctx.beginPath()
                ctx.moveTo(8.0, 2.8)
                ctx.lineTo(8.0, 9.8)
                ctx.moveTo(4.8, 7.0)
                ctx.lineTo(8.0, 10.2)
                ctx.lineTo(11.2, 7.0)
                ctx.stroke()
                ctx.beginPath()
                ctx.moveTo(3.0, 12.6)
                ctx.lineTo(13.0, 12.6)
                ctx.stroke()
            } else if (kind === "docs") {
                ctx.beginPath()
                ctx.roundedRect(3.2, 2.2, 9.6, 11.6, 0, 0)
                ctx.stroke()
                ctx.beginPath()
                ctx.moveTo(5.6, 5.8)
                ctx.lineTo(10.4, 5.8)
                ctx.moveTo(5.6, 8.4)
                ctx.lineTo(10.4, 8.4)
                ctx.moveTo(5.6, 11.0)
                ctx.lineTo(8.8, 11.0)
                ctx.stroke()
            } else if (kind === "recent") {
                ctx.beginPath()
                ctx.arc(8.0, 8.0, 5.4, 0, Math.PI * 2)
                ctx.stroke()
                ctx.beginPath()
                ctx.moveTo(8.0, 4.9)
                ctx.lineTo(8.0, 8.2)
                ctx.lineTo(10.4, 9.6)
                ctx.stroke()
            } else if (kind === "check") {
                ctx.beginPath()
                ctx.moveTo(3.3, 8.2)
                ctx.lineTo(6.5, 11.3)
                ctx.lineTo(12.7, 4.9)
                ctx.stroke()
            } else if (kind === "chevronDown") {
                ctx.beginPath()
                ctx.moveTo(4.2, 6.2)
                ctx.lineTo(8.0, 10.0)
                ctx.lineTo(11.8, 6.2)
                ctx.stroke()
            } else if (kind === "chevronUp") {
                ctx.beginPath()
                ctx.moveTo(4.2, 9.8)
                ctx.lineTo(8.0, 6.0)
                ctx.lineTo(11.8, 9.8)
                ctx.stroke()
            }
        }
    }

    // Layered warm folder icon
    component FolderGlyph: Item {
        width: 28
        height: 20
        // Back tab
        Rectangle {
            x: 2; y: 2; width: 11; height: 6; radius: 0
            color: overlay.isDark ? "#9b7e48" : "#c7a362"
        }
        // Back body
        Rectangle {
            x: 2; y: 4; width: 24; height: 14; radius: 0
            color: overlay.isDark ? "#9b7e48" : "#c7a362"
        }
        // Front flap highlight
        Rectangle {
            x: 2; y: 6.5; width: 24; height: 11.5; radius: 0
            color: overlay.isDark ? "#b89658" : "#e1c183"
            Rectangle {
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.top: parent.top
                height: 1
                radius: 0
                color: Qt.rgba(1, 1, 1, overlay.isDark ? 0.16 : 0.45)
            }
        }
    }

    // Dimmed backdrop
    Rectangle {
        anchors.fill: parent
        color: overlay.isDark ? Qt.rgba(0, 0, 0, 0.56) : Qt.rgba(27 / 255, 20 / 255, 15 / 255, 0.34)

        MouseArea {
            anchors.fill: parent
            hoverEnabled: true
            onWheel: function(wheel) { wheel.accepted = true }
            onClicked: {
                if (overlay.showSelectedTray) {
                    overlay.showSelectedTray = false
                } else if (overlay.picker) {
                    overlay.picker.closePicker()
                }
            }
        }
    }

    // Multi-layer soft ambient drop shadow
    Rectangle {
        width: modal.width + 20
        height: modal.height + 24
        x: modal.x - 10
        y: modal.y - 4
        radius: 0
        color: overlay.isDark ? Qt.rgba(0, 0, 0, 0.24) : Qt.rgba(27 / 255, 20 / 255, 15 / 255, 0.08)
    }
    Rectangle {
        width: modal.width + 6
        height: modal.height + 10
        x: modal.x - 3
        y: modal.y + 3
        radius: 0
        color: overlay.isDark ? Qt.rgba(0, 0, 0, 0.36) : Qt.rgba(27 / 255, 20 / 255, 15 / 255, 0.12)
    }

    // Main modal card
    Rectangle {
        id: modal
        objectName: "filePickerModal"
        width: Math.min(Math.max(580, overlay.width * 0.86), 1100)
        height: Math.min(Math.max(420, overlay.height * 0.84), 740)
        anchors.centerIn: parent
        radius: 0
        color: overlay.cSurface
        border.width: 1
        border.color: overlay.cLineStrong
        clip: true

        // Absorb clicks and wheel events so they don't hit the shelf behind.
        MouseArea {
            anchors.fill: parent
            onWheel: function(wheel) { wheel.accepted = true }
            onClicked: {
                if (overlay.showSelectedTray) overlay.showSelectedTray = false
            }
        }

        // --- Header / Navigation bar ---
        Rectangle {
            id: headerBar
            anchors.top: parent.top
            anchors.left: parent.left
            anchors.right: parent.right
            height: 60
            color: overlay.cSurface

            // Left title + nav group
            Row {
                id: headerLeft
                anchors.left: parent.left
                anchors.leftMargin: 18
                anchors.verticalCenter: parent.verticalCenter
                spacing: 12

                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    text: "导入文档"
                    font.pixelSize: 16
                    font.weight: Font.Bold
                    color: overlay.cInk
                }

                // Segmented navigation button cluster
                Rectangle {
                    anchors.verticalCenter: parent.verticalCenter
                    height: 32
                    width: 96
                    radius: 0
                    color: overlay.cBg
                    border.width: 1
                    border.color: overlay.cLine

                    Row {
                        anchors.centerIn: parent
                        spacing: 1

                        // Back button
                        Rectangle {
                            width: 30; height: 28; radius: 0
                            color: backArea.containsMouse && overlay.picker && overlay.picker.canGoBack ? overlay.cSurface2 : "transparent"
                            opacity: overlay.picker && overlay.picker.canGoBack ? 1.0 : 0.30
                            VectorIcon {
                                anchors.centerIn: parent
                                width: 15; height: 15
                                kind: "back"
                                strokeColor: overlay.cInk
                            }
                            MouseArea {
                                id: backArea
                                anchors.fill: parent
                                hoverEnabled: true
                                enabled: overlay.picker ? overlay.picker.canGoBack : false
                                cursorShape: Qt.PointingHandCursor
                                onClicked: overlay.picker.goBack()
                            }
                        }

                        // Forward button
                        Rectangle {
                            width: 30; height: 28; radius: 0
                            color: fwdArea.containsMouse && overlay.picker && overlay.picker.canGoForward ? overlay.cSurface2 : "transparent"
                            opacity: overlay.picker && overlay.picker.canGoForward ? 1.0 : 0.30
                            VectorIcon {
                                anchors.centerIn: parent
                                width: 15; height: 15
                                kind: "forward"
                                strokeColor: overlay.cInk
                            }
                            MouseArea {
                                id: fwdArea
                                anchors.fill: parent
                                hoverEnabled: true
                                enabled: overlay.picker ? overlay.picker.canGoForward : false
                                cursorShape: Qt.PointingHandCursor
                                onClicked: overlay.picker.goForward()
                            }
                        }

                        // Up button
                        Rectangle {
                            width: 30; height: 28; radius: 0
                            color: upArea.containsMouse && overlay.picker && overlay.picker.canGoUp ? overlay.cSurface2 : "transparent"
                            opacity: overlay.picker && overlay.picker.canGoUp ? 1.0 : 0.30
                            VectorIcon {
                                anchors.centerIn: parent
                                width: 15; height: 15
                                kind: "up"
                                strokeColor: overlay.cInk
                            }
                            MouseArea {
                                id: upArea
                                anchors.fill: parent
                                hoverEnabled: true
                                enabled: overlay.picker ? overlay.picker.canGoUp : false
                                cursorShape: Qt.PointingHandCursor
                                onClicked: overlay.picker.goUp()
                            }
                        }
                    }
                }
            }

            // Close button
            Rectangle {
                id: closeBtn
                objectName: "filePickerCloseBtn"
                width: 32; height: 32; radius: 0
                anchors.right: parent.right
                anchors.rightMargin: 14
                anchors.verticalCenter: parent.verticalCenter
                color: closeArea.containsMouse ? overlay.cSurface2 : "transparent"
                VectorIcon {
                    anchors.centerIn: parent
                    width: 15; height: 15
                    kind: "close"
                    strokeColor: closeArea.containsMouse ? overlay.cInk : overlay.cInk2
                }
                MouseArea {
                    id: closeArea
                    anchors.fill: parent
                    hoverEnabled: true
                    cursorShape: Qt.PointingHandCursor
                    onClicked: if (overlay.picker) overlay.picker.closePicker()
                }
            }

            // Dynamic width path bar (breadcrumbs or editable text input)
            Rectangle {
                id: pathBar
                anchors.left: headerLeft.right
                anchors.leftMargin: 10
                anchors.right: closeBtn.left
                anchors.rightMargin: 10
                anchors.verticalCenter: parent.verticalCenter
                height: 34
                radius: 0
                color: overlay.editingPath ? overlay.cSurface : overlay.cBg
                border.width: 1
                border.color: overlay.editingPath ? overlay.cAccent : overlay.cLine
                clip: true

                Behavior on border.color { ColorAnimation { duration: 120 } }

                // Editable mode
                TextInput {
                    id: pathInput
                    objectName: "filePickerPathInput"
                    visible: overlay.editingPath
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.leftMargin: 12
                    anchors.rightMargin: 12
                    anchors.verticalCenter: parent.verticalCenter
                    font.pixelSize: 13
                    color: overlay.cInk
                    selectionColor: overlay.cAccent
                    selectedTextColor: overlay.cOnAccent
                    selectByMouse: true
                    clip: true
                    onAccepted: {
                        if (overlay.picker) overlay.picker.navigateTo(text)
                        overlay.editingPath = false
                        overlay.forceActiveFocus()
                    }
                    Keys.onEscapePressed: {
                        overlay.editingPath = false
                        overlay.forceActiveFocus()
                    }
                }

                // Breadcrumb mode
                Flickable {
                    id: crumbFlick
                    visible: !overlay.editingPath
                    anchors.left: parent.left
                    anchors.right: editPathBtn.left
                    anchors.top: parent.top
                    anchors.bottom: parent.bottom
                    anchors.leftMargin: 8
                    anchors.rightMargin: 4
                    contentWidth: Math.max(width, crumbRow.implicitWidth)
                    clip: true
                    flickableDirection: Flickable.HorizontalFlick

                    onContentWidthChanged: {
                        if (contentWidth > width) contentX = contentWidth - width
                    }

                    MouseArea {
                        anchors.fill: parent
                        cursorShape: Qt.IBeamCursor
                        onClicked: {
                            pathInput.text = overlay.picker ? overlay.picker.currentPath : ""
                            overlay.editingPath = true
                            pathInput.forceActiveFocus()
                            pathInput.selectAll()
                        }
                    }

                    Row {
                        id: crumbRow
                        anchors.verticalCenter: parent.verticalCenter
                        spacing: 2

                        Repeater {
                            model: overlay.picker ? overlay.picker.breadcrumbs : []
                            delegate: Row {
                                spacing: 2
                                anchors.verticalCenter: parent.verticalCenter

                                Text {
                                    visible: index > 0 && modelData.name !== "/"
                                    anchors.verticalCenter: parent.verticalCenter
                                    text: "›"
                                    font.pixelSize: 14
                                    color: overlay.cInk3
                                }

                                Rectangle {
                                    readonly property bool isCurrent: overlay.picker && index === overlay.picker.breadcrumbs.length - 1
                                    height: 24
                                    width: crumbText.implicitWidth + 12
                                    radius: 0
                                    color: crumbArea.containsMouse ? overlay.cSurface2 : (isCurrent ? overlay.cSurface : "transparent")
                                    border.width: isCurrent ? 1 : 0
                                    border.color: overlay.cLine
                                    anchors.verticalCenter: parent.verticalCenter

                                    Text {
                                        id: crumbText
                                        anchors.centerIn: parent
                                        text: modelData.name
                                        font.pixelSize: 12
                                        font.weight: parent.isCurrent ? Font.DemiBold : Font.Normal
                                        color: parent.isCurrent ? overlay.cInk : overlay.cInk2
                                    }

                                    MouseArea {
                                        id: crumbArea
                                        anchors.fill: parent
                                        hoverEnabled: true
                                        cursorShape: Qt.PointingHandCursor
                                        onClicked: {
                                            if (overlay.picker) overlay.picker.navigateTo(modelData.path)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                // Switch to manual path editing button
                Rectangle {
                    id: editPathBtn
                    visible: !overlay.editingPath
                    width: 26; height: 26; radius: 0
                    anchors.right: parent.right
                    anchors.rightMargin: 4
                    anchors.verticalCenter: parent.verticalCenter
                    color: editPathArea.containsMouse ? overlay.cSurface2 : "transparent"
                    VectorIcon {
                        anchors.centerIn: parent
                        width: 14; height: 14
                        kind: "edit"
                        strokeColor: editPathArea.containsMouse ? overlay.cInk : overlay.cInk3
                        strokeWidth: 1.4
                    }
                    MouseArea {
                        id: editPathArea
                        anchors.fill: parent
                        hoverEnabled: true
                        cursorShape: Qt.PointingHandCursor
                        onClicked: {
                            pathInput.text = overlay.picker ? overlay.picker.currentPath : ""
                            overlay.editingPath = true
                            pathInput.forceActiveFocus()
                            pathInput.selectAll()
                        }
                    }
                }
            }

            Rectangle {
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.bottom: parent.bottom
                height: 1
                color: overlay.cLine
            }
        }

        // --- Footer bar ---
        Rectangle {
            id: footerBar
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.bottom: parent.bottom
            height: 60
            color: overlay.cSurface

            Rectangle {
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.top: parent.top
                height: 1
                color: overlay.cLine
            }

            // Left: selection pill / subtle tip + quick actions
            Row {
                anchors.left: parent.left
                anchors.leftMargin: 18
                anchors.verticalCenter: parent.verticalCenter
                spacing: 10

                // Interactive selected count pill (only pill-styled when count > 0)
                Rectangle {
                    id: selectedPill
                    objectName: "filePickerSelectedPill"
                    readonly property bool hasSelection: overlay.picker && overlay.picker.selectedCount > 0
                    height: 32
                    width: hasSelection ? (selPillRow.implicitWidth + 24) : 0
                    visible: hasSelection
                    radius: 0
                    color: overlay.showSelectedTray ? overlay.cAccentSoft : overlay.cBg
                    border.width: 1
                    border.color: overlay.showSelectedTray ? overlay.cAccentBorder : overlay.cLineStrong

                    Row {
                        id: selPillRow
                        anchors.centerIn: parent
                        spacing: 6

                        Rectangle {
                            width: 7; height: 7; radius: 0
                            anchors.verticalCenter: parent.verticalCenter
                            color: overlay.cAccent
                        }

                        Text {
                            anchors.verticalCenter: parent.verticalCenter
                            text: "已选 " + (overlay.picker ? overlay.picker.selectedCount : 0) + " 项"
                            font.pixelSize: 12
                            font.weight: Font.DemiBold
                            color: overlay.cAccentInk
                        }

                        VectorIcon {
                            anchors.verticalCenter: parent.verticalCenter
                            width: 13; height: 13
                            kind: overlay.showSelectedTray ? "chevronDown" : "chevronUp"
                            strokeColor: overlay.cAccentInk
                            strokeWidth: 1.8
                        }
                    }

                    MouseArea {
                        anchors.fill: parent
                        enabled: selectedPill.hasSelection
                        cursorShape: Qt.PointingHandCursor
                        onClicked: overlay.showSelectedTray = !overlay.showSelectedTray
                    }
                }

                // Subtle inline guidance when nothing is selected
                Text {
                    visible: !(overlay.picker && overlay.picker.selectedCount > 0)
                    anchors.verticalCenter: parent.verticalCenter
                    text: "单击多选 · Shift 连选 · 双击进入文件夹"
                    font.pixelSize: 12
                    color: overlay.cInk3
                }

                Rectangle {
                    visible: entriesList.count > 0
                    anchors.verticalCenter: parent.verticalCenter
                    height: 26
                    width: selectAllLabel.implicitWidth + 14
                    radius: 0
                    color: selectAllArea.containsMouse ? overlay.cSurface2 : "transparent"

                    Text {
                        id: selectAllLabel
                        anchors.centerIn: parent
                        text: "全选当前"
                        font.pixelSize: 12
                        font.weight: Font.Medium
                        color: selectAllArea.containsMouse ? overlay.cInk : overlay.cInk2
                    }
                    MouseArea {
                        id: selectAllArea
                        anchors.fill: parent
                        hoverEnabled: true
                        cursorShape: Qt.PointingHandCursor
                        onClicked: if (overlay.picker) overlay.picker.selectAllInCurrentDir()
                    }
                }

                Rectangle {
                    visible: overlay.picker && overlay.picker.selectedCount > 0
                    anchors.verticalCenter: parent.verticalCenter
                    height: 26
                    width: clearAllLabel.implicitWidth + 14
                    radius: 0
                    color: clearAllArea.containsMouse ? overlay.cSurface2 : "transparent"

                    Text {
                        id: clearAllLabel
                        anchors.centerIn: parent
                        text: "清空"
                        font.pixelSize: 12
                        font.weight: Font.Medium
                        color: clearAllArea.containsMouse ? overlay.cInk : overlay.cInk2
                    }
                    MouseArea {
                        id: clearAllArea
                        anchors.fill: parent
                        hoverEnabled: true
                        cursorShape: Qt.PointingHandCursor
                        onClicked: if (overlay.picker) overlay.picker.clearSelection()
                    }
                }
            }

            // Right: Cancel + Confirm buttons
            Row {
                anchors.right: parent.right
                anchors.rightMargin: 18
                anchors.verticalCenter: parent.verticalCenter
                spacing: 10

                Rectangle {
                    objectName: "filePickerCancelBtn"
                    height: 36
                    width: 82
                    radius: 0
                    color: cancelArea.containsMouse ? overlay.cSurface2 : overlay.cSurface
                    border.width: 1
                    border.color: overlay.cLineStrong

                    Text {
                        anchors.centerIn: parent
                        text: "取消"
                        font.pixelSize: 13
                        font.weight: Font.Medium
                        color: overlay.cInk
                    }

                    MouseArea {
                        id: cancelArea
                        anchors.fill: parent
                        hoverEnabled: true
                        cursorShape: Qt.PointingHandCursor
                        onClicked: if (overlay.picker) overlay.picker.closePicker()
                    }
                }

                Rectangle {
                    id: confirmBtn
                    objectName: "filePickerConfirmBtn"
                    readonly property bool canConfirm: overlay.picker && overlay.picker.selectedCount > 0
                    height: 36
                    width: Math.max(104, confirmText.implicitWidth + 32)
                    radius: 0
                    color: canConfirm
                        ? (confirmArea.pressed ? overlay.cAccentInk : overlay.cAccent)
                        : overlay.cSurface2
                    border.width: canConfirm ? 0 : 1
                    border.color: overlay.cLine

                    Behavior on color { ColorAnimation { duration: 120 } }

                    Text {
                        id: confirmText
                        anchors.centerIn: parent
                        text: confirmBtn.canConfirm ? ("导入所选 (" + overlay.picker.selectedCount + ")") : "导入所选"
                        font.pixelSize: 13
                        font.weight: Font.DemiBold
                        color: confirmBtn.canConfirm ? overlay.cOnAccent : overlay.cInk3
                    }

                    MouseArea {
                        id: confirmArea
                        anchors.fill: parent
                        enabled: parent.canConfirm
                        hoverEnabled: true
                        cursorShape: Qt.PointingHandCursor
                        onClicked: if (overlay.picker) overlay.picker.confirmSelection()
                    }
                }
            }
        }

        // --- Middle Split Area (Sidebar + File list) ---
        Item {
            anchors.top: headerBar.bottom
            anchors.bottom: footerBar.top
            anchors.left: parent.left
            anchors.right: parent.right

            // Left shortcut sidebar
            Rectangle {
                id: sidebar
                anchors.top: parent.top
                anchors.bottom: parent.bottom
                anchors.left: parent.left
                width: 188
                color: overlay.cBg

                ListView {
                    id: placesList
                    anchors.fill: parent
                    anchors.topMargin: 12
                    anchors.bottomMargin: 12
                    clip: true
                    model: overlay.picker ? overlay.picker.places : []
                    spacing: 2

                    delegate: Item {
                        width: placesList.width
                        height: sectionHeader.visible ? 60 : 36

                        readonly property bool isFirstRecent: {
                            if (!modelData.recent) return false
                            if (index === 0) return true
                            var arr = overlay.picker ? overlay.picker.places : []
                            return index > 0 && !arr[index - 1].recent
                        }
                        readonly property bool isActive: overlay.picker && overlay.picker.currentPath === modelData.path

                        Text {
                            id: sectionHeader
                            visible: index === 0 || isFirstRecent
                            x: 16
                            y: index === 0 ? 2 : 10
                            text: isFirstRecent ? "最近访问" : "常用位置"
                            font.pixelSize: 11
                            font.weight: Font.DemiBold
                            color: overlay.cInk3
                        }

                        Rectangle {
                            x: 10
                            y: sectionHeader.visible ? 24 : 0
                            width: parent.width - 20
                            height: 34
                            radius: 0
                            color: isActive
                                ? overlay.cAccentSoft
                                : (placeArea.containsMouse ? overlay.cHoverTint : "transparent")

                            // Subtle active left accent pip
                            Rectangle {
                                visible: isActive
                                x: 0
                                anchors.verticalCenter: parent.verticalCenter
                                width: 3
                                height: 16
                                radius: 0
                                color: overlay.cAccent
                            }

                            Row {
                                anchors.fill: parent
                                anchors.leftMargin: 11
                                anchors.rightMargin: 10
                                spacing: 9

                                VectorIcon {
                                    anchors.verticalCenter: parent.verticalCenter
                                    width: 15; height: 15
                                    kind: modelData.icon === "home" ? "home"
                                        : modelData.icon === "desktop" ? "desktop"
                                        : modelData.icon === "download" ? "download"
                                        : modelData.icon === "docs" ? "docs"
                                        : "recent"
                                    strokeColor: isActive ? overlay.cAccentInk : overlay.cInk3
                                    strokeWidth: isActive ? 1.8 : 1.5
                                }

                                Text {
                                    anchors.verticalCenter: parent.verticalCenter
                                    width: parent.width - 30
                                    text: modelData.name
                                    elide: Text.ElideRight
                                    font.pixelSize: 13
                                    font.weight: isActive ? Font.DemiBold : Font.Normal
                                    color: isActive ? overlay.cAccentInk : overlay.cInk
                                }
                            }

                            MouseArea {
                                id: placeArea
                                anchors.fill: parent
                                hoverEnabled: true
                                cursorShape: Qt.PointingHandCursor
                                onClicked: {
                                    if (overlay.picker) overlay.picker.navigateTo(modelData.path)
                                }
                            }
                        }
                    }
                }

                Rectangle {
                    anchors.top: parent.top
                    anchors.bottom: parent.bottom
                    anchors.right: parent.right
                    width: 1
                    color: overlay.cLine
                }
            }

            // Right content area
            Item {
                anchors.top: parent.top
                anchors.bottom: parent.bottom
                anchors.left: sidebar.right
                anchors.right: parent.right

                // Filter & search toolbar
                Rectangle {
                    id: filterToolbar
                    anchors.top: parent.top
                    anchors.left: parent.left
                    anchors.right: parent.right
                    height: 52
                    color: overlay.cSurface

                    // Segmented format filter control
                    Rectangle {
                        anchors.left: parent.left
                        anchors.leftMargin: 16
                        anchors.verticalCenter: parent.verticalCenter
                        height: 32
                        width: fmtRow.implicitWidth + 6
                        radius: 0
                        color: overlay.cBg
                        border.width: 1
                        border.color: overlay.cLine

                        Row {
                            id: fmtRow
                            anchors.centerIn: parent
                            spacing: 2

                            Repeater {
                                model: overlay.formatOptions
                                delegate: Rectangle {
                                    readonly property bool active: overlay.picker && overlay.picker.formatFilter === modelData.key
                                    height: 26
                                    width: fmtLabel.implicitWidth + 18
                                    radius: 0
                                    color: active
                                        ? overlay.cSurface
                                        : (fmtArea.containsMouse ? overlay.cHoverTint : "transparent")
                                    border.width: active ? 1 : 0
                                    border.color: overlay.cLineStrong

                                    Text {
                                        id: fmtLabel
                                        anchors.centerIn: parent
                                        text: modelData.label
                                        font.pixelSize: 12
                                        font.weight: active ? Font.DemiBold : Font.Normal
                                        color: active ? overlay.cAccentInk : overlay.cInk2
                                    }

                                    MouseArea {
                                        id: fmtArea
                                        anchors.fill: parent
                                        hoverEnabled: true
                                        cursorShape: Qt.PointingHandCursor
                                        onClicked: {
                                            if (overlay.picker) overlay.picker.setFormatFilter(modelData.key)
                                        }
                                    }
                                }
                            }
                        }
                    }

                    // Search box with crisp icon
                    Rectangle {
                        anchors.right: parent.right
                        anchors.rightMargin: 16
                        anchors.verticalCenter: parent.verticalCenter
                        width: Math.min(240, Math.max(130, parent.width * 0.34))
                        height: 32
                        radius: 0
                        color: searchInput.activeFocus ? overlay.cSurface : overlay.cBg
                        border.width: 1
                        border.color: searchInput.activeFocus ? overlay.cAccent : overlay.cLine

                        VectorIcon {
                            id: searchIcon
                            anchors.left: parent.left
                            anchors.leftMargin: 10
                            anchors.verticalCenter: parent.verticalCenter
                            width: 14; height: 14
                            kind: "search"
                            strokeColor: searchInput.activeFocus ? overlay.cAccent : overlay.cInk3
                            strokeWidth: 1.5
                        }

                        Text {
                            anchors.left: searchIcon.right
                            anchors.leftMargin: 7
                            anchors.verticalCenter: parent.verticalCenter
                            visible: searchInput.text.length === 0
                            text: "搜索当前目录…"
                            font.pixelSize: 12
                            color: overlay.cInk3
                        }

                        TextInput {
                            id: searchInput
                            objectName: "filePickerSearchInput"
                            anchors.left: searchIcon.right
                            anchors.right: searchClearBtn.left
                            anchors.leftMargin: 7
                            anchors.rightMargin: 4
                            anchors.verticalCenter: parent.verticalCenter
                            font.pixelSize: 12
                            color: overlay.cInk
                            selectionColor: overlay.cAccent
                            selectedTextColor: overlay.cOnAccent
                            selectByMouse: true
                            clip: true
                            onTextChanged: {
                                if (overlay.picker) overlay.picker.setSearchText(text)
                            }
                        }

                        Rectangle {
                            id: searchClearBtn
                            visible: searchInput.text.length > 0
                            anchors.right: parent.right
                            anchors.rightMargin: 5
                            anchors.verticalCenter: parent.verticalCenter
                            width: 20; height: 20; radius: 0
                            color: searchClearArea.containsMouse ? overlay.cSurface2 : "transparent"

                            VectorIcon {
                                anchors.centerIn: parent
                                width: 11; height: 11
                                kind: "close"
                                strokeColor: overlay.cInk3
                                strokeWidth: 1.8
                            }

                            MouseArea {
                                id: searchClearArea
                                anchors.fill: parent
                                hoverEnabled: true
                                cursorShape: Qt.PointingHandCursor
                                onClicked: {
                                    searchInput.text = ""
                                    searchInput.forceActiveFocus()
                                }
                            }
                        }
                    }

                    Rectangle {
                        anchors.left: parent.left
                        anchors.right: parent.right
                        anchors.bottom: parent.bottom
                        height: 1
                        color: overlay.cLine
                    }
                }

                // Error bar
                Rectangle {
                    id: errorBar
                    anchors.top: filterToolbar.bottom
                    anchors.left: parent.left
                    anchors.right: parent.right
                    visible: overlay.picker && overlay.picker.errorText.length > 0
                    height: visible ? 34 : 0
                    color: overlay.isDark
                        ? Qt.rgba(180 / 255, 65 / 255, 60 / 255, 0.22)
                        : Qt.rgba(180 / 255, 65 / 255, 60 / 255, 0.10)

                    Text {
                        anchors.left: parent.left
                        anchors.right: parent.right
                        anchors.leftMargin: 16
                        anchors.rightMargin: 16
                        anchors.verticalCenter: parent.verticalCenter
                        text: overlay.picker ? overlay.picker.errorText : ""
                        elide: Text.ElideRight
                        font.pixelSize: 12
                        font.weight: Font.Medium
                        color: overlay.isDark ? "#f0a29e" : "#9c2f2a"
                    }
                }

                // Column headers (sortable)
                Rectangle {
                    id: tableHeader
                    anchors.top: errorBar.bottom
                    anchors.left: parent.left
                    anchors.right: parent.right
                    height: 32
                    color: overlay.cBg

                    Row {
                        anchors.fill: parent
                        anchors.leftMargin: 22
                        anchors.rightMargin: 22
                        spacing: 10

                        // Spacer matching checkbox + icon alignment
                        Item {
                            width: Math.max(120, parent.width - 70 - 82 - 128 - 30)
                            height: parent.height
                            Text {
                                anchors.left: parent.left
                                anchors.leftMargin: 28
                                anchors.verticalCenter: parent.verticalCenter
                                text: "名称" + (overlay.picker && overlay.picker.sortField === "name" ? (overlay.picker.sortAscending ? " ↑" : " ↓") : "")
                                font.pixelSize: 11
                                font.weight: Font.DemiBold
                                color: overlay.picker && overlay.picker.sortField === "name" ? overlay.cInk : overlay.cInk3
                            }
                            MouseArea {
                                anchors.fill: parent
                                cursorShape: Qt.PointingHandCursor
                                onClicked: if (overlay.picker) overlay.picker.setSort("name")
                            }
                        }

                        Item {
                            width: 70; height: parent.height
                            Text {
                                anchors.verticalCenter: parent.verticalCenter
                                text: "类型" + (overlay.picker && overlay.picker.sortField === "type" ? (overlay.picker.sortAscending ? " ↑" : " ↓") : "")
                                font.pixelSize: 11
                                font.weight: Font.DemiBold
                                color: overlay.picker && overlay.picker.sortField === "type" ? overlay.cInk : overlay.cInk3
                            }
                            MouseArea {
                                anchors.fill: parent
                                cursorShape: Qt.PointingHandCursor
                                onClicked: if (overlay.picker) overlay.picker.setSort("type")
                            }
                        }

                        Item {
                            width: 82; height: parent.height
                            Text {
                                anchors.verticalCenter: parent.verticalCenter
                                anchors.right: parent.right
                                text: "大小" + (overlay.picker && overlay.picker.sortField === "size" ? (overlay.picker.sortAscending ? " ↑" : " ↓") : "")
                                font.pixelSize: 11
                                font.weight: Font.DemiBold
                                color: overlay.picker && overlay.picker.sortField === "size" ? overlay.cInk : overlay.cInk3
                            }
                            MouseArea {
                                anchors.fill: parent
                                cursorShape: Qt.PointingHandCursor
                                onClicked: if (overlay.picker) overlay.picker.setSort("size")
                            }
                        }

                        Item {
                            width: 128; height: parent.height
                            Text {
                                anchors.verticalCenter: parent.verticalCenter
                                anchors.right: parent.right
                                text: "修改时间" + (overlay.picker && overlay.picker.sortField === "mtime" ? (overlay.picker.sortAscending ? " ↑" : " ↓") : "")
                                font.pixelSize: 11
                                font.weight: Font.DemiBold
                                color: overlay.picker && overlay.picker.sortField === "mtime" ? overlay.cInk : overlay.cInk3
                            }
                            MouseArea {
                                anchors.fill: parent
                                cursorShape: Qt.PointingHandCursor
                                onClicked: if (overlay.picker) overlay.picker.setSort("mtime")
                            }
                        }
                    }

                    Rectangle {
                        anchors.left: parent.left
                        anchors.right: parent.right
                        anchors.bottom: parent.bottom
                        height: 1
                        color: overlay.cLine
                    }
                }

                // Entries list area
                Item {
                    anchors.top: tableHeader.bottom
                    anchors.bottom: parent.bottom
                    anchors.left: parent.left
                    anchors.right: parent.right

                    ListView {
                        id: entriesList
                        objectName: "filePickerEntriesList"
                        anchors.fill: parent
                        anchors.topMargin: 6
                        anchors.bottomMargin: 6
                        clip: true
                        spacing: 1
                        model: overlay.picker ? overlay.picker.entries : []

                        delegate: Item {
                            width: entriesList.width
                            height: 44
                            readonly property bool isSel: Boolean(modelData.selected)
                            readonly property bool isHov: rowMouse.containsMouse

                            // Rounded inset row card
                            Rectangle {
                                anchors.fill: parent
                                anchors.leftMargin: 10
                                anchors.rightMargin: 10
                                anchors.topMargin: 1
                                anchors.bottomMargin: 1
                                radius: 0
                                color: isSel
                                    ? overlay.cAccentSoft
                                    : (isHov ? overlay.cHoverTint : "transparent")
                                border.width: isSel ? 1 : 0
                                border.color: overlay.cAccentBorder

                                MouseArea {
                                    id: rowMouse
                                    anchors.fill: parent
                                    hoverEnabled: true
                                    cursorShape: Qt.PointingHandCursor
                                    onClicked: function(mouse) {
                                        if (!overlay.picker) return
                                        overlay.forceActiveFocus()
                                        if (mouse.modifiers & Qt.ShiftModifier) {
                                            overlay.picker.selectRange(modelData.path)
                                        } else {
                                            overlay.lastClickPath = modelData.path
                                            overlay.lastClickWasSelected = Boolean(modelData.selected)
                                            overlay.picker.toggleSelect(modelData.path)
                                        }
                                    }
                                    onDoubleClicked: {
                                        if (!overlay.picker) return
                                        if (modelData.isDir) {
                                            // Entering a folder should not leave it accidentally queued from click #1.
                                            if (overlay.lastClickPath === modelData.path && !overlay.lastClickWasSelected) {
                                                overlay.picker.removeSelected(modelData.path)
                                            }
                                            overlay.picker.navigateTo(modelData.path)
                                        }
                                    }
                                }

                                Row {
                                    anchors.fill: parent
                                    anchors.leftMargin: 12
                                    anchors.rightMargin: 12
                                    spacing: 10

                                    // Checkbox + Icon + Name
                                    Row {
                                        width: Math.max(120, parent.width - 70 - 82 - 128 - 30)
                                        height: parent.height
                                        spacing: 10

                                        // Multi-select checkbox
                                        Rectangle {
                                            width: 18; height: 18; radius: 0
                                            anchors.verticalCenter: parent.verticalCenter
                                            color: isSel ? overlay.cAccent : overlay.cSurface
                                            border.width: isSel ? 0 : 1.5
                                            border.color: isHov ? overlay.cInk3 : overlay.cLineStrong
                                            opacity: (isSel || isHov) ? 1.0 : 0.45

                                            Behavior on opacity { NumberAnimation { duration: 100 } }

                                            VectorIcon {
                                                visible: isSel
                                                anchors.centerIn: parent
                                                width: 12; height: 12
                                                kind: "check"
                                                strokeColor: overlay.cOnAccent
                                                strokeWidth: 2.2
                                            }
                                        }

                                        // Folder glyph or semantic format badge
                                        Item {
                                            width: 34
                                            height: 22
                                            anchors.verticalCenter: parent.verticalCenter

                                            FolderGlyph {
                                                visible: modelData.isDir
                                                anchors.centerIn: parent
                                            }

                                            Rectangle {
                                                visible: !modelData.isDir
                                                anchors.fill: parent
                                                radius: 0
                                                color: overlay.badgeBg(modelData.ext)
                                                border.width: 1
                                                border.color: overlay.badgeBorder(modelData.ext)
                                                Text {
                                                    anchors.centerIn: parent
                                                    text: overlay.shortExt(modelData.ext)
                                                    font.pixelSize: 9
                                                    font.weight: Font.Bold
                                                    color: overlay.badgeInk(modelData.ext)
                                                }
                                            }
                                        }

                                        Text {
                                            anchors.verticalCenter: parent.verticalCenter
                                            width: Math.max(40, parent.width - 72)
                                            text: modelData.name
                                            elide: Text.ElideRight
                                            font.pixelSize: 13
                                            font.weight: (isSel || modelData.isDir) ? Font.DemiBold : Font.Normal
                                            color: isSel ? overlay.cAccentInk : overlay.cInk
                                        }
                                    }

                                    // Type
                                    Text {
                                        width: 70
                                        anchors.verticalCenter: parent.verticalCenter
                                        text: modelData.isDir ? "文件夹" : overlay.shortExt(modelData.ext)
                                        font.pixelSize: 12
                                        color: overlay.cInk3
                                        elide: Text.ElideRight
                                    }

                                    // Size
                                    Text {
                                        width: 82
                                        anchors.verticalCenter: parent.verticalCenter
                                        horizontalAlignment: Text.AlignRight
                                        text: modelData.sizeText
                                        font.pixelSize: 12
                                        color: overlay.cInk3
                                    }

                                    // Mtime
                                    Text {
                                        width: 128
                                        anchors.verticalCenter: parent.verticalCenter
                                        horizontalAlignment: Text.AlignRight
                                        text: modelData.mtimeText
                                        font.pixelSize: 12
                                        color: overlay.cInk3
                                    }
                                }
                            }
                        }
                    }

                    // Thin scrollbar indicator
                    Rectangle {
                        readonly property bool scrollable: entriesList.contentHeight > entriesList.height + 1
                        visible: scrollable
                        anchors.right: parent.right
                        anchors.rightMargin: 4
                        width: 5
                        radius: 0
                        y: 6 + (entriesList.height - 12) * Math.max(0, Math.min(1, entriesList.contentY / Math.max(1, entriesList.contentHeight)))
                        height: Math.max(28, (entriesList.height - 12) * (entriesList.height / Math.max(1, entriesList.contentHeight)))
                        color: overlay.isDark ? Qt.rgba(1, 1, 1, 0.18) : Qt.rgba(0, 0, 0, 0.16)
                    }

                    // Empty state
                    Column {
                        visible: entriesList.count === 0
                        anchors.centerIn: parent
                        spacing: 10

                        Rectangle {
                            anchors.horizontalCenter: parent.horizontalCenter
                            width: 56; height: 56; radius: 0
                            color: overlay.cBg
                            border.width: 1
                            border.color: overlay.cLine

                            FolderGlyph {
                                visible: !(overlay.picker && overlay.picker.searchText.length > 0)
                                anchors.centerIn: parent
                                opacity: 0.72
                            }
                            VectorIcon {
                                visible: overlay.picker && overlay.picker.searchText.length > 0
                                anchors.centerIn: parent
                                width: 24; height: 24
                                kind: "search"
                                strokeColor: overlay.cInk3
                                strokeWidth: 1.6
                            }
                        }

                        Text {
                            anchors.horizontalCenter: parent.horizontalCenter
                            text: (overlay.picker && overlay.picker.searchText.length > 0)
                                ? "没有找到匹配的文档或文件夹"
                                : "此目录暂无可导入的文档"
                            font.pixelSize: 14
                            font.weight: Font.DemiBold
                            color: overlay.cInk2
                        }

                        Text {
                            anchors.horizontalCenter: parent.horizontalCenter
                            text: (overlay.picker && overlay.picker.searchText.length > 0)
                                ? "试试更换关键词或切换上方的格式筛选"
                                : "支持导入文件夹以及 PDF / EPUB / MD / TXT 文件"
                            font.pixelSize: 12
                            color: overlay.cInk3
                        }
                    }
                }
            }
        }

        // --- Cross-directory selected items tray popover ---
        Rectangle {
            id: selectedTrayShadow
            visible: selectedTray.visible
            x: selectedTray.x - 2
            y: selectedTray.y + 4
            width: selectedTray.width + 4
            height: selectedTray.height + 2
            radius: 0
            color: overlay.isDark ? Qt.rgba(0, 0, 0, 0.34) : Qt.rgba(27 / 255, 20 / 255, 15 / 255, 0.12)
            z: 19
        }

        Rectangle {
            id: selectedTray
            visible: overlay.showSelectedTray && overlay.picker && overlay.picker.selectedCount > 0
            x: 18
            y: modal.height - footerBar.height - height - 10
            width: Math.min(480, modal.width - 36)
            height: Math.min(280, 44 + trayList.count * 44)
            radius: 0
            color: overlay.cSurface
            border.width: 1
            border.color: overlay.cLineStrong
            clip: true
            z: 20

            MouseArea {
                anchors.fill: parent
                onWheel: function(wheel) { wheel.accepted = true }
            }

            // Header (flat bottom edge cleanly matching popover interior)
            Rectangle {
                id: trayHeader
                anchors.top: parent.top
                anchors.left: parent.left
                anchors.right: parent.right
                height: 40
                color: overlay.cBg

                Text {
                    anchors.left: parent.left
                    anchors.leftMargin: 14
                    anchors.verticalCenter: parent.verticalCenter
                    text: "已选清单（支持跨目录勾选）"
                    font.pixelSize: 12
                    font.weight: Font.DemiBold
                    color: overlay.cInk
                }

                Rectangle {
                    anchors.right: parent.right
                    anchors.rightMargin: 10
                    anchors.verticalCenter: parent.verticalCenter
                    height: 24
                    width: trayClearText.implicitWidth + 14
                    radius: 0
                    color: trayClearArea.containsMouse ? overlay.cSurface2 : "transparent"

                    Text {
                        id: trayClearText
                        anchors.centerIn: parent
                        text: "清空全部"
                        font.pixelSize: 12
                        color: trayClearArea.containsMouse ? overlay.cInk : overlay.cInk3
                    }
                    MouseArea {
                        id: trayClearArea
                        anchors.fill: parent
                        hoverEnabled: true
                        cursorShape: Qt.PointingHandCursor
                        onClicked: if (overlay.picker) overlay.picker.clearSelection()
                    }
                }

                Rectangle {
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.bottom: parent.bottom
                    height: 1
                    color: overlay.cLine
                }
            }

            ListView {
                id: trayList
                anchors.top: trayHeader.bottom
                anchors.bottom: parent.bottom
                anchors.left: parent.left
                anchors.right: parent.right
                clip: true
                model: overlay.picker ? overlay.picker.selectedItems : []

                delegate: Rectangle {
                    width: trayList.width
                    height: 44
                    color: trayRowMouse.containsMouse ? overlay.cHoverTint : "transparent"

                    MouseArea {
                        id: trayRowMouse
                        anchors.fill: parent
                        hoverEnabled: true
                    }

                    Row {
                        anchors.fill: parent
                        anchors.leftMargin: 14
                        anchors.rightMargin: 10
                        spacing: 10

                        // Crisp vector folder / format badge instead of emoji
                        Item {
                            width: 32
                            height: 20
                            anchors.verticalCenter: parent.verticalCenter

                            FolderGlyph {
                                visible: modelData.isDir
                                anchors.centerIn: parent
                                scale: 0.9
                            }

                            Rectangle {
                                visible: !modelData.isDir
                                anchors.fill: parent
                                radius: 0
                                color: overlay.badgeBg(modelData.ext)
                                border.width: 1
                                border.color: overlay.badgeBorder(modelData.ext)
                                Text {
                                    anchors.centerIn: parent
                                    text: overlay.shortExt(modelData.ext)
                                    font.pixelSize: 9
                                    font.weight: Font.Bold
                                    color: overlay.badgeInk(modelData.ext)
                                }
                            }
                        }

                        Column {
                            width: parent.width - 76
                            anchors.verticalCenter: parent.verticalCenter
                            spacing: 1

                            Text {
                                width: parent.width
                                text: modelData.name
                                elide: Text.ElideRight
                                font.pixelSize: 12
                                font.weight: Font.Medium
                                color: overlay.cInk
                            }

                            Text {
                                width: parent.width
                                text: modelData.path
                                elide: Text.ElideMiddle
                                font.pixelSize: 11
                                color: overlay.cInk3
                            }
                        }

                        Rectangle {
                            width: 24; height: 24; radius: 0
                            anchors.verticalCenter: parent.verticalCenter
                            color: rmArea.containsMouse ? overlay.cSurface2 : "transparent"
                            VectorIcon {
                                anchors.centerIn: parent
                                width: 12; height: 12
                                kind: "close"
                                strokeColor: rmArea.containsMouse ? overlay.cInk : overlay.cInk3
                                strokeWidth: 1.8
                            }
                            MouseArea {
                                id: rmArea
                                anchors.fill: parent
                                hoverEnabled: true
                                cursorShape: Qt.PointingHandCursor
                                onClicked: if (overlay.picker) overlay.picker.removeSelected(modelData.path)
                            }
                        }
                    }

                    Rectangle {
                        visible: index < trayList.count - 1
                        anchors.left: parent.left
                        anchors.right: parent.right
                        anchors.bottom: parent.bottom
                        anchors.leftMargin: 56
                        anchors.rightMargin: 12
                        height: 1
                        color: overlay.cLine
                        opacity: 0.55
                    }
                }
            }
        }
    }
}
